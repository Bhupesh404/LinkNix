import { readFile as readReleaseFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate as nextTurn, setTimeout as sleep } from "node:timers/promises";
import vm from "node:vm";
import { DEFAULTS as blankSettings, DEFAULT_ENDPOINTS, probe, schedule, validateSettings } from "../core.js";
const DEFAULTS = { ...blankSettings, url: "http://192.168.50.1:8002/portal" };

const evening = Date.parse("2026-11-30T18:59:59.999Z");
const night = evening + 1;
const cutoff = Date.parse("2026-11-30T19:30:00Z");
assert.equal(schedule(DEFAULTS, evening).active, false);
assert.equal(schedule(DEFAULTS, evening).next, night);
assert.equal(schedule(DEFAULTS, night).active, true);
assert.equal(schedule(DEFAULTS, cutoff - 1).active, true);
assert.equal(schedule(DEFAULTS, cutoff).active, false);
assert.equal(schedule({ start: "23:45", end: "01:00" }, night).night, Date.parse("2026-11-30T18:15:00Z"));
assert.throws(() => validateSettings({ ...DEFAULTS, enabled: true }));
assert.throws(() => validateSettings({ ...DEFAULTS, url: "https://user:pass@example.test/" }));

const portalOrigin = new URL(DEFAULTS.url).origin;
const monitoringProbe = { mode: "monitor", url: DEFAULTS.url };
let network = "online";
let portalReachable = true;
let calls = [];
let inFlight = 0;
let peak = 0;
let tamperReleaseFile = false;
globalThis.fetch = async (url, options) => {
  const ext = "chrome-extension://wifi-auto-login/";
  if (String(url).startsWith(ext)) {
    const file = String(url).slice(ext.length);
    if (file==="portal.js" && tamperReleaseFile) return new Response("changed release file");
    return new Response(await readReleaseFile(new URL("../"+file,import.meta.url)));
  }
  assert.equal(options.cache, "no-store");
  assert.equal(options.credentials, "omit");
  assert.equal(options.referrerPolicy, "no-referrer");
  assert.ok(options.signal);
  calls.push(url);
  peak = Math.max(peak, ++inFlight);
  await nextTurn();
  inFlight--;
  if (url === DEFAULT_ENDPOINTS.primary) return new Response(null, { status: network === "online" ? 204 : 503 });
  if (url === DEFAULT_ENDPOINTS.secondary) {
    return new Response(network === "secondary" ? "success\n" : "<html>not online</html>", { status: 200 });
  }
  if (url === DEFAULTS.url) {
    assert.equal(options.redirect, "error");
    if (!portalReachable) throw new TypeError("Simulated missing LAN route");
    const response = new Response("<form></form>", {
      status: network === "explicit-auth" ? 511 : 200,
      headers: { "Content-Type": "text/html; charset=UTF-8" }
    });
    Object.defineProperty(response, "url", { value: url });
    return response;
  }
  const response = new Response(null, { status: 200 });
  Object.defineProperties(response, {
    url: { value: network === "captive" ? portalOrigin + "/index.php" : "http://unapproved.test/" },
    redirected: { value: network !== "outage" }
  });
  return response;
};
assert.equal(await probe(monitoringProbe), "online");
assert.equal(calls.length, 1);
network = "secondary";
assert.equal(await probe(monitoringProbe), "online");
network = "captive";
assert.equal(await probe({ mode: "verify", origin: portalOrigin }), "offline");
assert.equal(await probe(monitoringProbe), "portal");
portalReachable = false;
assert.equal(await probe(monitoringProbe), "portal-unreachable");
portalReachable = true;
network = "explicit-auth";
assert.equal(await probe(monitoringProbe), "portal");
for (const mode of ["outage", "unapproved"]) {
  network = mode;
  assert.equal(await probe(monitoringProbe), "offline");
}
network = "outage";
assert.equal(await probe({ ...monitoringProbe, directPortal: true }), "portal-direct");
network = "unapproved";
assert.equal(await probe({ ...monitoringProbe, directPortal: true }), "offline");
portalReachable = false;
assert.equal(await probe({ ...monitoringProbe, directPortal: true }), "portal-unreachable");
portalReachable = true;
network = "online";
assert.equal(await probe({ ...monitoringProbe, directPortal: true }), "online");
assert.ok(peak <= 2,"Only the two read-only checks within a cycle may overlap");

const extension = "chrome-extension://wifi-auto-login/";
const source = id => ({ id: "wifi-auto-login", url: extension + id });
const options = source("options.html");
const popup = source("popup.html");
const makeEvent = () => {
  const listeners = [];
  return {
    addListener: fn => listeners.push(fn),
    fire: (...args) => listeners.map(listener => listener(...args))
  };
};
function storage(initial = {}) {
  const data = structuredClone(initial);
  return {
    data,
    get: async keys => Object.fromEntries(keys.map(key => [key, structuredClone(data[key])])),
    set: async value => Object.assign(data, structuredClone(value)),
    remove: async key => { delete data[key]; },
    setAccessLevel: async value => assert.equal(value.accessLevel, "TRUSTED_CONTEXTS")
  };
}

const helperMissing = process.argv.includes("--helper-missing");
const saved = { ...DEFAULTS, wiredMode:helperMissing, anytime: false, enabled: true, fast: false, username: "fixture-user", password: "fixture-password", httpApproved: true };
const local = storage();
let session = storage();
let now = evening;
const actualNow = Date.now;
Date.now = () => now;
const alarms = new Map();
const tabs = new Map([[1, { id: 1, active: true, url: "https://example.test/" }]]);
let nextId = 2;
let scripts = [];
let rules = [];
let offscreen = false;

function makeChrome() {
  return {
    storage: { local, session },
    permissions: { contains: async () => true, remove: async () => true, onRemoved: makeEvent() },
    runtime: {
      id: "wifi-auto-login", getURL: path => extension + path,
      getContexts: async () => offscreen ? [{}] : [],
      sendMessage: async () => ({ ok: true, lastProgress: now }),
      onStartup: makeEvent(), onInstalled: makeEvent(), onMessage: makeEvent()
    },
    alarms: {
      get: async name => alarms.get(name),
      create: async (name, alarm) => alarms.set(name, { ...alarm, scheduledTime: alarm.when }),
      clear: async name => alarms.delete(name),
      onAlarm: makeEvent()
    },
    tabs: {
      create: async tab => {
        assert.equal(tab.active, false);
        const item = { id: nextId++, ...tab };
        tabs.set(item.id, item);
        return item;
      },
      update: async (id, changes) => Object.assign(tabs.get(id), changes),
      remove: async id => tabs.delete(id),
      onRemoved: makeEvent()
    },
    scripting: {
      getRegisteredContentScripts: async () => scripts,
      unregisterContentScripts: async () => { scripts = []; },
      registerContentScripts: async list => { scripts = list; }
    },
    declarativeNetRequest: {
      updateSessionRules: async ({ addRules }) => { rules = addRules || []; }
    },
    offscreen: {
      createDocument: async ({ reasons }) => { assert.deepEqual(reasons, ["WORKERS"]); offscreen = true; },
      closeDocument: async () => { offscreen = false; }
    }
  };
}
let api;
async function loadBackground(nonce) {
  api = globalThis.chrome = makeChrome();
  await import("../background.js?" + nonce);
}
function send(type, sender = options, fields = {}) {
  return new Promise(resolve => {
    const [listens] = api.runtime.onMessage.fire({ type, ...fields }, sender, resolve);
    assert.equal(listens, true);
  });
}
async function status() {
  const reply = await send("dashboard");
  assert.equal(reply.ok, true);
  return reply.value;
}
async function alarm(name) {
  api.alarms.onAlarm.fire({ name });
  return status();
}
async function intake() {
  const found = [...tabs.values()].find(tab => !tab.active);
  assert.ok(found);
  const launcherUrl = found.url;
  assert.equal(launcherUrl.startsWith(extension + "launch.html#"), true);
  await send("launch-ready", { ...source("launch.html"), url: launcherUrl, frameId: 0, tab: found }, {
    token: launcherUrl.split("#")[1]
  });
  assert.equal(found.url, DEFAULTS.url);
  assert.equal(scripts[0].runAt, "document_start");
  assert.equal(scripts[0].persistAcrossSessions, false);
  assert.deepEqual(rules[0].condition.tabIds, [found.id]);
  assert.equal(new RegExp(rules[2].condition.regexFilter).test(found.url), true);
  assert.equal(new RegExp(rules[2].condition.regexFilter).test(portalOrigin.replace("8002", "9002") + "/"), false);
  return { tab: found, frameId: 0, id: api.runtime.id, documentId: "original", origin: portalOrigin, url: found.url };
}

try {
  // Resume from a browser start that happens before the monitoring window.
  const initialProbeCount = calls.length;
  await loadBackground("initial");
  const empty = (await send("settings", options)).value;
  assert.equal(empty.url, "");
  assert.equal(empty.hasSavedPassword, false);
  assert.equal((await status()).status, "Idle");
  assert.equal((await send("login", options)).ok, false);
  assert.equal(calls.length, initialProbeCount);
  assert.equal((await send("save", options, {settings: saved})).ok, true);
  api.runtime.onStartup.fire();
  assert.equal((await status()).status, "Idle");
  const visible = (await send("settings",options)).value;
  assert.equal(visible.hasSavedPassword,true);
  assert.equal(Object.hasOwn(visible,"password"),false);
  assert.equal(alarms.get("night-start").scheduledTime, night);
  assert.equal(alarms.has("check"), false);
  assert.equal(calls.length, initialProbeCount);

  now = night;
  network = "online";
  assert.equal((await alarm("night-start")).status, "Monitoring");
  assert.equal((await status()).connection, "Online");
  if(helperMissing) assert.equal((await status()).browserFallback,true);
  assert.equal(alarms.get("night-end").scheduledTime, cutoff);
  assert.equal(alarms.get("check").periodInMinutes, 0.5);

  network = "outage";
  assert.equal((await alarm("check")).connection, "Offline");
  assert.equal(tabs.size, 1);
  network = "captive";
  assert.equal((await alarm("check")).status, "Logging In");
  assert.equal((await send("login", popup)).ok, false);
  assert.equal((await send("test")).ok, false);
  const managed = await intake();
  assert.equal((await send("portal-hello", { ...managed, tab: { id: 1 } })).value, undefined);
  assert.equal((await send("portal-hello", { ...managed, frameId: 2 })).value, undefined);
  assert.equal((await send("portal-hello", { ...managed, origin: "http://unapproved.test" })).value, undefined);
  assert.equal((await send("portal-hello", managed)).value.phase, "form");
  assert.equal((await send("portal-commit", managed, { destination: "http://unapproved.test/" })).value, undefined);
  if (process.argv.includes("--tampered")) {
    tamperReleaseFile=true;
    assert.equal((await send("portal-commit", managed, { destination: portalOrigin + "/login" })).value,undefined);
    assert.equal((await api.storage.local.get(["integrityBlocked"])).integrityBlocked,true);
    assert.equal(tabs.size,1);
    console.log("A changed release file blocked browser credential release and closed the sign-in tab.");
    process.exit(0);
  }
  assert.deepEqual((await send("portal-commit", managed, { destination: portalOrigin + "/login" })).value,
    { username: saved.username, password: saved.password });
  assert.equal((await send("portal-commit", managed, { destination: portalOrigin + "/login" })).value, undefined);
  await send("portal-clicked", managed);
  assert.equal((await status()).status, "Logging In");

  if(helperMissing){
    network="online";
    assert.equal((await alarm("check")).status,"Success");
    assert.ok((await status()).lastSuccessful);
    assert.equal(local.data.lastWiredSuccessful,undefined);
    console.log("Unavailable helper: browser mode monitored and submitted only the approved portal.");
    process.exit(0);
  }

  // Restart the extension service worker without clearing session storage, while the intranet remains online.
  await loadBackground("worker-restart");
  assert.equal((await status()).status, "Logging In");
  assert.equal(tabs.size, 2);
  network = "online";
  assert.equal((await alarm("check")).status, "Success");
  assert.equal((await status()).lastSuccessful, now);
  assert.equal(tabs.size, 1);
  assert.equal(tabs.get(1).active, true);
  assert.equal(alarms.has("check"), false);
  assert.equal(alarms.get("night-start").scheduledTime, night + 86_400_000);
  network = "captive";
  assert.equal((await alarm("check")).status, "Success");
  assert.equal(tabs.size, 1);

  // Browser startup during the following night's window, with a newly started extension worker.
  now += 86_400_000 + 60_000;
  session = storage();
  alarms.clear();
  await loadBackground("night-two");
  api.runtime.onStartup.fire();
  assert.equal((await status()).status, "Logging In");
  const second = await intake();
  await send("portal-commit", second, { destination: portalOrigin + "/login" });
  await send("portal-rejected", { ...second, documentId: "rejection" });
  assert.equal((await status()).blocked, true);
  assert.equal(tabs.size, 1);
  assert.equal(alarms.has("night-start"), false);
  assert.equal((await send("test")).ok, false);

  now = cutoff + 86_400_000;
  const before = calls.length;
  const changed = { ...saved, password: "fixture-replacement", fast: true };
  assert.equal((await send("save", options, { settings: changed })).ok, true);
  assert.equal((await status()).status, "Idle");
  assert.equal((await status()).blocked, false);
  assert.equal(calls.length, before);
  assert.equal(alarms.has("check"), false);
  assert.equal(offscreen, false);
  now = night + 2 * 86_400_000;
  assert.equal((await alarm("night-start")).status, "Monitoring");
  assert.equal(offscreen, true);
  now = cutoff + 2 * 86_400_000;
  assert.equal((await alarm("night-end")).status, "Idle");
  assert.equal(offscreen, false);
  assert.equal(alarms.has("check"), false);

  // Existing enabled settings pick up anytime mode, including when Brave starts in the morning.
  now = Date.parse("2026-12-03T03:30:00Z");
  const { anytime, ...oldSettings } = saved;
  local.data.settings = oldSettings;
  session = storage();
  alarms.clear();
  await loadBackground("morning");
  network = "online";
  api.runtime.onStartup.fire();
  assert.equal((await status()).anytime, true);
  assert.equal((await status()).connection, "Online");
  assert.equal(alarms.has("night-start"), false);
  assert.equal(alarms.has("night-end"), false);
  assert.equal(alarms.has("check"), true);
  assert.equal(tabs.size, 1);
  network = "outage";
  assert.equal((await alarm("check")).connection, "Offline");
  assert.equal(tabs.size, 1);

  // Plugging into a captive LAN wakes the login flow, and successful login leaves monitoring active.
  network = "captive";
  portalReachable = false;
  assert.match((await alarm("check")).detail, /saved portal page is unreachable/);
  assert.equal(tabs.size, 1);
  const manual = await send("login", popup);
  assert.match(manual.value.detail, /saved portal page is unreachable/);
  assert.equal(tabs.size, 1);
  portalReachable = true;
  assert.equal((await alarm("check")).status, "Logging In");
  const morningPortal = await intake();
  await send("portal-commit", morningPortal, { destination: portalOrigin + "/login" });
  await send("portal-clicked", morningPortal);
  network = "online";
  assert.equal((await alarm("check")).status, "Monitoring");
  assert.equal((await status()).lastSuccessful, now);
  assert.equal(tabs.size, 1);
  assert.equal(alarms.has("check"), true);
  assert.equal(alarms.has("night-end"), false);

  network = "online";
  assert.equal((await send("save", options, { settings: { ...oldSettings, directPortal: true } })).ok, true);
  assert.equal(tabs.size, 1);
  network = "outage";
  assert.equal((await alarm("check")).status, "Logging In");
  const directPortal = await intake();
  await send("portal-commit", directPortal, { destination: portalOrigin + "/login" });
  await send("portal-clicked", directPortal);
  network = "online";
  assert.equal((await alarm("check")).connection, "Online");
  assert.equal(tabs.size, 1);

  network = "captive";
  assert.equal((await alarm("check")).status, "Logging In");
  await intake();
  now += 76_000;
  assert.equal((await alarm("night-end")).status, "Monitoring");
  assert.equal((await alarm("check")).connection, "Sign-in required");
  assert.equal(tabs.size, 1);
  session = storage();
  await loadBackground("ongoing-outage");
  api.runtime.onStartup.fire();
  assert.equal((await status()).connection, "Sign-in required");
  assert.equal(tabs.size, 1);
  network = "online";
  assert.equal((await alarm("check")).connection, "Online");
  network = "captive";
  assert.equal((await alarm("check")).status, "Logging In");
  assert.equal((await send("save", options, { settings: { ...oldSettings, enabled: false } })).ok, true);
  assert.equal(tabs.size, 1);
  assert.equal(alarms.has("check"), false);
} finally {
  Date.now = actualNow;
}

const executable = await readFile(new URL("../portal.js", import.meta.url), "utf8");
async function testForm(mode) {
  const config = { phase: "form", until: Date.now() + 1000, dryRun: mode === "dry",
    userSelector: "", passSelector: "", submitSelector: "" };
  const messages = [];
  let clicked = 0;
  let inspect;
  const form = {
    method: "post", action: (mode === "foreign" ? "http://elsewhere.invalid" : portalOrigin) + "/index.php",
    getAttribute: () => null
  };
  class Field {
    constructor(name, type) {
      this.form = form;
      this.name = name;
      this.type = type;
      this.isConnected = true;
    }
    get value() { return this._value || ""; }
    set value(value) { this._value = value; }
    matches(selector) { return selector.includes("[name='" + this.name + "']"); }
    closest() { return null; }
    getClientRects() { return [{}]; }
    dispatchEvent() {}
  }
  class Button extends Field {
    click() {
      assert.equal(form.elements[0].value, saved.username);
      assert.equal(form.elements[1].value, saved.password);
      clicked++;
    }
    hasAttribute() { return false; }
    getAttribute() { return null; }
  }
  form.elements = [new Field("auth_user", "text"), new Field("auth_pass", "password"), new Button("accept", "submit")];
  const listeners = new Set();
  const window = {
    addEventListener(type, fn) { if (type === "submit") listeners.add(fn); },
    removeEventListener(type, fn) { if (type === "submit") listeners.delete(fn); }
  };
  class Form {
    requestSubmit(button) {
      if (mode === "invalid") return;
      const event = { target: this, submitter: button, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; } };
      for (const fn of listeners) fn(event);
      if (!event.defaultPrevented) button.click();
    }
  }
  window.top = window;
  const document = {
    forms: [], querySelector: () => mode === "challenge" ? {} : null,
    addEventListener() {}, removeEventListener() {}
  };
  vm.runInNewContext(executable, {
    window, document, URL, Event, Date,
    location: new URL(DEFAULTS.url), HTMLInputElement: Field, HTMLButtonElement: Button, HTMLFormElement: Form,
    getComputedStyle: () => ({ visibility: "visible" }),
    MutationObserver: class {
      constructor(callback) { inspect = callback; }
      observe() {}
      disconnect() {}
    },
    chrome: { runtime: { sendMessage: async message => {
      messages.push(message.type);
      if (message.type === "portal-hello") return { ok: true, value: config };
      if (message.type === "portal-commit") {
        assert.equal(new URL(message.destination).origin, portalOrigin);
        await nextTurn();
        return { ok: true, value: { username: saved.username, password: saved.password } };
      }
      return { ok: true };
    } } }
  });
  await nextTurn();
  document.forms.push(form);
  inspect();
  inspect();
  await nextTurn();
  await nextTurn();
  assert.equal(clicked, mode === "normal" ? 1 : 0);
  assert.equal(messages.filter(type => type === "portal-commit").length, ["normal", "invalid"].includes(mode) ? 1 : 0);
  if (["foreign", "challenge", "invalid"].includes(mode)) assert.ok(messages.includes("portal-unsupported"));
  if (mode === "dry") assert.ok(messages.includes("portal-ready"));
}
for (const mode of ["normal", "challenge", "foreign", "dry", "invalid"]) await testForm(mode);

// Exercise the actual dedicated worker's one-second timer and cutoff without the Chrome API mock.
const workerMessages = [];
globalThis.self = { postMessage: message => workerMessages.push({ ...message, time: Date.now() }) };
network = "online";
await import("../monitor-worker.js?cadence");
self.onmessage({ data: { ...monitoringProbe, key: "cadence", until: Date.now() + 2100 } });
await sleep(3200);
const samples = workerMessages.filter(message => !message.result);
assert.ok(samples.length >= 2 && samples.length <= 3);
assert.ok(samples[1].time - samples[0].time >= 900);
assert.ok(workerMessages.some(message => message.result === "ended"));
self.onmessage({ data: { ...monitoringProbe, key: "anytime", until: null } });
await sleep(1200);
self.onmessage({ data: null });
assert.ok(workerMessages.filter(message => message.key === "anytime" && !message.result).length >= 2);
assert.equal(workerMessages.some(message => message.key === "anytime" && message.result === "ended"), false);
assert.ok(peak <= 2,"Only the two read-only checks within a cycle may overlap");
console.log("Simulation passed: morning LAN reconnection, anytime monitoring and repeat sign-ins, duplicate prevention, optional IST schedule, HTTPS verification, form safety, and 1-second worker cadence.");
