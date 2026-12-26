import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DEFAULTS as blankSettings, DEFAULT_ENDPOINTS } from "../core.js";
const DEFAULTS = { ...blankSettings, url: "http://192.168.50.1:8002/portal" };

const extension = "chrome-extension://dummy/";
const source = name => ({ id: "dummy", url: extension + name });
const popup = source("popup.html");
const options = source("options.html");
const makeEvent = () => {
  const listeners = [];
  return { addListener: fn => listeners.push(fn), fire: (...args) => listeners.map(f => f(...args)) };
};
function storage(initial = {}) {
  const data = structuredClone(initial);
  return {
    get: async keys => Object.fromEntries(keys.map(key => [key, structuredClone(data[key])])),
    set: async value => Object.assign(data,structuredClone(value)),
    remove: async key => delete data[key],
    setAccessLevel: async () => {}
  };
}
const site = { ...DEFAULTS, directPortal: true, enabled: true, fast: false, wiredMode: true,
  username: "wired-fixture-user", password: "wired-fixture-password", httpApproved: true };
const local = storage({settings: site});
const session = storage();
const alarms = new Map();
const messages = [];
let wiredState = "online";
let loginResult = "success";
let portalTabs = 0;
let browserProbes = 0;

const tamper = process.argv.includes("--tampered");
globalThis.fetch = async url => {
  if (String(url).startsWith(extension)) {
    const path = String(url).slice(extension.length);
    if (tamper && path==="portal.js") return new Response("changed test fixture");
    return new Response(await readFile(new URL("../"+path,import.meta.url)));
  }
  assert.equal(url, DEFAULT_ENDPOINTS.primary, "Wired mode only uses browser for overall connection status");
  browserProbes++;
  return new Response(null, { status: 204 });
};

const c = globalThis.chrome = {
  storage: { local, session },
  permissions: { contains: async () => true, onRemoved: makeEvent() },
  runtime: {
    id: "dummy", getURL: name => extension + name, getContexts: async () => [],
    onStartup: makeEvent(), onInstalled: makeEvent(), onMessage: makeEvent(),
    connectNative: host => {
      assert.equal(host, "com.rio.wired_portal");
      const onMessage = makeEvent();
      const onDisconnect = makeEvent();
      return { onMessage, onDisconnect, disconnect() {},
        postMessage(input) {
          assert.ok(input.url === site.url);
          assert.equal(input.directPortal, true);
          messages.push(input);
          if (input.op === "status") assert.equal(input.username || input.password, undefined);
          else {
            assert.equal(input.username,site.username);
            assert.equal(input.password,site.password);
          }
          if (input.op==="status" && wiredState==="helper-missing") { queueMicrotask(()=>onDisconnect.fire()); return; }
          const result = input.op === "status" ? wiredState : loginResult;
          if (input.op === "login" && loginResult === "success") wiredState = "online";
          queueMicrotask(() => onMessage.fire({ state: result }));
        }
      };
    }
  },
  alarms: {
    get: async name => alarms.get(name), create: async (name,val) => alarms.set(name,{...val,scheduledTime:val.when}),
    clear: async name => alarms.delete(name), onAlarm: makeEvent()
  },
  tabs: { onRemoved: makeEvent(), create: async () => { portalTabs++; throw new Error("no browser tab allowed"); } },
  offscreen: { closeDocument: async () => {} }
};
await import("../background.js?wired-fixture");
function send(type, sender = popup) {
  return new Promise(resolve => c.runtime.onMessage.fire({ type },sender,resolve));
}
async function status() {
  const response = await send("dashboard");
  assert.equal(response.ok,true);
  return response.value;
}
async function tick() {
  c.alarms.onAlarm.fire({name:"check"});
  return status();
}
let result = await tick();
assert.equal(result.connection,"Online");
assert.equal(result.lanState,"Signed in");
assert.equal(messages.filter(m=>m.op==="login").length,0,"already signed in must not login");
assert.equal((await local.get(["lastWiredSuccessful"])).lastWiredSuccessful, undefined);
wiredState="signin-required";
if (tamper) {
  result=await tick();
  assert.equal(result.lanState,"Sign-in paused");
  assert.equal((await local.get(["integrityBlocked"])).integrityBlocked,true);
  assert.equal(messages.filter(m=>m.op==="login").length,0);
  result=(await send("login",options)).value;
  assert.equal(result.lanState,"Sign-in paused");
  assert.equal(messages.filter(m=>m.op==="login").length,0);
  console.log("Modified release file blocked both automatic and manual wired sign-in.");
  process.exit(0);
}
result=await send("check-lan",options);
assert.equal(result.value.lanState,"Sign-in required");
assert.equal(messages.filter(m=>m.op==="login").length,0,"manual check must not login");
result=await tick();
assert.equal(result.connection,"Online");
assert.equal(result.lanState,"Signed in");
assert.ok(result.lastSuccessful);
assert.equal((await local.get(["lastWiredSuccessful"])).lastWiredSuccessful, result.lastSuccessful);
assert.equal(messages.filter(m=>m.op==="login").length,1,"Wi-Fi online does not suppress the wired portal");
assert.equal(portalTabs,0);
await tick();
assert.equal(messages.filter(m=>m.op==="login").length,1,"no retry once signed in");

wiredState="disconnected";
assert.equal((await tick()).lanLink,"Disconnected");
wiredState="form-detected";
loginResult="unverified";
result=await tick();
assert.equal(result.connection,"Online");
assert.equal(result.lanState,"Action needed");
assert.equal(messages.filter(m=>m.op==="login").length,2);
await tick();
assert.equal(messages.filter(m=>m.op==="login").length,2,"unverified login cannot loop");
wiredState="disconnected";
await tick();
wiredState="unknown";
await tick();
assert.equal(messages.filter(m=>m.op==="login").length,2,"wired offline alone does not trigger credentials");
wiredState="manual";
await tick();
assert.equal(messages.filter(m=>m.op==="login").length,2,"unsupported login does not trigger credentials");
wiredState="unapproved";await tick();
wiredState="helper-missing";
assert.equal((await tick()).browserFallback,false,"An unplugged helper cannot erase a changed-network hold");
wiredState="signin-required";
loginResult="rejected";
await tick();
assert.equal(messages.filter(m=>m.op==="login").length,3);
wiredState="online";await tick();
wiredState="helper-missing";
assert.equal((await tick()).browserFallback,false,"Never fall back after a native rejection");
wiredState="unapproved";
assert.equal((await tick()).browserFallback,false,"Never fall back on a changed network approval");
wiredState="signin-required";
await tick();
assert.equal(messages.filter(m=>m.op==="login").length,3,"Reject stays sticky after reconnect");
assert.ok(browserProbes>=7);
console.log("Wired extension simulation passed: healthy Wi-Fi + LAN signed out and signed in, no tabs, no repeated/unknown traffic, and read-only check.");
