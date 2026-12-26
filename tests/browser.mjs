import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { DEFAULTS, schedule } from "../core.js";

const browserPath = process.argv[2];
const screenshots = process.argv.includes("--screenshots");
if (!browserPath) throw new Error("Pass the Brave or Chrome for Testing executable path.");
const temp = await mkdtemp(path.join(tmpdir(), "wifi-auto-login-test-"));
const extension = path.join(temp, "extension");
const source = fileURLToPath(new URL("../", import.meta.url));
await cp(source, extension, { recursive: true, filter: file => ![".git", ".github", "dist", "tests", "docs", "node_modules"].includes(path.basename(file)) });

let state = "online";
let formMode = "normal";
let submitted = 0;
let reachedPortal = 0;
let external = 0;
let rejected = false;
let releaseVerification = true;
let requestsInFlight = 0;
let peakRequests = 0;
const submissions = [];
const html = (response, body) => {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end("<!doctype html><html lang=en><body>" + body + "</body></html>");
};
const listen = async handler => {
  const server = http.createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
};

const portal = await listen(async (request, response) => {
  if (request.url === "/portal") {
    if (request.headers["sec-fetch-mode"] === "navigate") reachedPortal++;
    const action = formMode === "external" ? probeOrigin + "/exfil" : "/login";
    const challenge = formMode === "challenge" ? '<input autocomplete="one-time-code" name="otp">' : "";
    const form = '<form method="post" action="' + action + '">' + challenge +
      '<input name="auth_user"><input name="auth_pass" type="password">' +
      '<input name="accept" type="submit" value="Login"></form>';
    html(response, '<main></main><script>setTimeout(() => document.querySelector("main").innerHTML = ' +
      JSON.stringify(form) + ', 250)</script>');
  } else if (request.url === "/login" && request.method === "POST") {
    submitted++;
    let body = "";
    for await (const part of request) body += part;
    submissions.push(Object.fromEntries(new URLSearchParams(body)));
    if (rejected) {
      html(response, "<p>Invalid credentials</p>");
    } else {
      if (releaseVerification) state = "online";
      response.writeHead(302, { location: probeOrigin + "/outside" }).end();
    }
  } else {
    response.writeHead(404).end();
  }
});
const portalOrigin = "http://localhost:" + portal.address().port;

const canary = await listen(async (request, response) => {
  requestsInFlight++;
  peakRequests = Math.max(peakRequests, requestsInFlight);
  response.once("finish", () => requestsInFlight--);
  await sleep(25);
  if (request.url === "/primary") response.writeHead(state === "online" ? 204 : 503).end();
  else if (request.url === "/secondary") response.writeHead(503).end();
  else if (request.url === "/canary") {
    if (state === "captive") response.writeHead(302, { location: portalOrigin + "/portal" }).end();
    else response.writeHead(state === "online" ? 204 : 503).end();
  } else if (request.url === "/outside" || request.url === "/exfil") {
    external++;
    response.end();
  } else html(response, "<h1>Existing active tab</h1>");
});
const probeOrigin = "http://127.0.0.1:" + canary.address().port;

const manifestPath = path.join(extension, "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath));
manifest.host_permissions = ["http://127.0.0.1/*", "http://localhost/*"];
await writeFile(manifestPath, JSON.stringify(manifest));
const corePath = path.join(extension, "core.js");
const core = (await readFile(corePath, "utf8"))
  .replace("https://www.gstatic.com/generate_204", probeOrigin + "/primary")
  .replace("https://detectportal.firefox.com/success.txt", probeOrigin + "/secondary")
  .replace("http://detectportal.brave-http-only.com/", probeOrigin + "/canary");
await writeFile(corePath, core);

// Only the temporary demo profile has fixture route data. The tests never
// contact a native host or a real portal.
if (screenshots) {
  const lan = path.join(extension, "lan.js");
  const src = await readFile(lan, "utf8");
  await writeFile(lan, src.replace("async function nativeInternetRoute(timeout = 7_000) {",
    'async function nativeInternetRoute(timeout = 7_000) { return "ethernet";'));
}

const browser = spawn(browserPath, [
  "--headless=new", "--disable-crashpad-for-testing", "--disable-breakpad",
  "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
  "--password-store=basic", "--use-mock-keychain",
  "--user-data-dir=" + path.join(temp, "profile"),
  "--disable-extensions-except=" + extension, "--load-extension=" + extension,
  "--remote-debugging-port=0", probeOrigin + "/home"
], { stdio: ["ignore", "ignore", "pipe"] });
let errors = "";
browser.on("error", error => { errors += error.message; });
browser.stderr.on("data", chunk => { errors += chunk; });

async function eventually(fn, timeout = 12_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const answer = await fn();
    if (answer) return answer;
    await sleep(125);
  }
  throw new Error("Condition not reached before timeout.");
}

let socket;
try {
  const portInfo = await eventually(async () => {
    if (browser.exitCode !== null || browser.signalCode !== null) {
      throw new Error("Browser exited early (" + (browser.exitCode ?? browser.signalCode) + "). " + errors);
    }
    return readFile(path.join(temp, "profile", "DevToolsActivePort"), "utf8").catch(() => null);
  });
  const [port, browserEndpoint] = portInfo.trim().split("\n");
  socket = new WebSocket("ws://127.0.0.1:" + port + browserEndpoint);
  await once(socket, "open");
  let commandId = 0;
  const waiters = new Map();
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    const waiter = waiters.get(message.id);
    if (!waiter) return;
    waiters.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message));
    else waiter.resolve(message.result);
  });
  function command(method, params = {}, sessionId) {
    const id = ++commandId;
    return new Promise((resolve, reject) => {
      waiters.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  const targets = async () => (await command("Target.getTargets")).targetInfos;
  const worker = await eventually(async () => (await targets()).find(target =>
    target.type === "service_worker" && target.url.endsWith("/background.js")));
  const origin = worker.url.slice(0, worker.url.indexOf("/background.js"));
  const original = (await targets()).find(target => target.url === probeOrigin + "/home");
  const { targetId } = await command("Target.createTarget", { url: origin + "/options.html", background: true });
  let { sessionId } = await command("Target.attachToTarget", { targetId, flatten: true });
  async function evaluate(expression) {
    const response = await command("Runtime.evaluate", {
      expression, returnByValue: true, awaitPromise: true, userGesture: true
    }, sessionId);
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception.description);
    return response.result.value;
  }
  await eventually(() => evaluate('document.getElementById("save")?.disabled === false'));
  async function capture(name, width, height) {
    await evaluate("document.fonts.ready.then(() => true)");
    const {data} = await command("Page.captureScreenshot", {
      format: "png", captureBeyondViewport: true, clip: {x: 0, y: 0, width, height, scale: 1.5}
    }, sessionId);
    await writeFile(path.join(source, "docs", name + ".png"), Buffer.from(data, "base64"));
  }
  if (screenshots) {
    await command("Emulation.setDeviceMetricsOverride", {
      width: 510, height: 900, deviceScaleFactor: 1, mobile: false
    }, sessionId);
    await capture("settings", 510, await evaluate("Math.ceil(document.querySelector('main').getBoundingClientRect().bottom) + 36"));
  }
  const msg = (type, data) => evaluate("chrome.runtime.sendMessage(" + JSON.stringify({ type, ...data }) + ")");
  const status = async () => (await msg("dashboard")).value;
  const setTime = offset => {
    const time = new Date(Date.now() + (330 + offset) * 60_000);
    return time.toISOString().slice(11, 16);
  };
  const settings = {
    ...DEFAULTS, url: portalOrigin + "/portal", username: "simulated-user", password: "simulated-password",
    httpApproved: true, enabled: true, anytime: false, start: setTime(-2), end: setTime(5)
  };

  // Dispatch the actual settings UI save, including Brave/Chrome's origin authorization path.
  await evaluate(`(() => {
    for (const [key, value] of Object.entries(${JSON.stringify(settings)})) {
      const field = document.getElementById(key);
      if (field.type === "checkbox") field.checked = value;
      else field.value = value;
    }
    document.getElementById("save").click();
  })()`);
  // A successful Save now closes Settings. Reopen it to observe the worker.
  await eventually(async () => !(await targets()).some(t => t.targetId === targetId));
  const reopened = await command("Target.createTarget", { url: origin + "/options.html", background: true });
  ({ sessionId } = await command("Target.attachToTarget", { targetId: reopened.targetId, flatten: true }));
  await eventually(() => evaluate('document.getElementById("save")?.disabled === false'));
  assert.equal(await evaluate('document.getElementById("password").value'), "");
  assert.equal(await evaluate('document.getElementById("username").value'), settings.username);
  assert.equal((await status()).status, "Monitoring");
  await eventually(async () => (await status()).connection === "Online");
  const beforeOutage = reachedPortal;
  state = "outage";
  await eventually(async () => (await status()).connection === "Offline");
  assert.equal(reachedPortal, beforeOutage);
  assert.equal(submitted, 0);

  // Leave the OS/browser link online while the HTTPS probe fails and the canary sees the portal.
  assert.equal(await evaluate("navigator.onLine"), true);
  releaseVerification = false;
  state = "captive";
  await eventually(async () => (await status()).status === "Logging In");
  const duplicate = await msg("test");
  assert.equal(duplicate.ok, false);
  await eventually(() => submitted === 1);
  await sleep(1_100);
  assert.equal((await status()).status, "Logging In");
  assert.equal(submitted, 1);
  assert.deepEqual(submissions[0], { auth_user: settings.username, auth_pass: settings.password, accept: "Login" });
  state = "online";
  await eventually(async () => (await status()).status === "Success");
  assert.ok((await status()).lastSuccessful);
  assert.equal((await targets()).some(target => target.url.startsWith(portalOrigin)), false);
  assert.equal((await targets()).some(target => target.targetId === original.targetId), true);
  assert.ok(peakRequests <= 2);
  assert.equal(external, 0);
  const next = (await status()).next;
  assert.equal(next, schedule(settings).next);
  state = "captive";
  await sleep(1_200);
  assert.equal(submitted, 1);

  // Test the dry run, exact-origin form restriction, and challenge refusal.
  state = "online";
  assert.equal((await msg("test")).ok, true);
  await eventually(async () => (await status()).detail.includes("Login form found"));
  assert.equal(submitted, 1);
  formMode = "external";
  state = "outage";
  assert.equal((await msg("test")).ok, true);
  await eventually(async () => (await status()).detail.includes("unsafe submission"));
  assert.equal(submitted, 1);
  assert.equal(external, 0);
  formMode = "challenge";
  assert.equal((await msg("test")).ok, true);
  await eventually(async () => (await status()).detail.includes("manual authentication"));
  assert.equal(submitted, 1);

  formMode = "normal";
  rejected = true;
  assert.equal((await msg("test")).ok, true);
  await eventually(async () => (await status()).blocked);
  assert.equal(submitted, 2);
  assert.equal((await msg("test")).ok, false);

  assert.equal((await msg("save", { settings: {
    ...settings, enabled: true, password: "changed-simulated-password", start: setTime(3), end: setTime(4)
  } })).ok, true);
  assert.equal((await status()).busy, false);
  assert.equal((await status()).connection, "");
  const safety = await evaluate(`chrome.storage.local.get("settings").then(({settings}) =>
    settings.password === "changed-simulated-password")`);
  assert.equal(safety, true);
  assert.equal(external, 0);
  state = "online";
  rejected = false;
  releaseVerification = true;
  assert.equal((await msg("save", { settings: {
    ...settings, enabled: true, anytime: true, directPortal: true, password: "changed-simulated-password"
  } })).ok, true);
  await eventually(async () => (await status()).connection === "Online");
  const beforeDirect = submitted;
  state = "outage";
  await eventually(() => submitted === beforeDirect + 1);
  await eventually(async () => (await status()).connection === "Online" && (await status()).status === "Monitoring");
  assert.deepEqual(submissions.at(-1), { auth_user: settings.username, auth_pass: "changed-simulated-password", accept: "Login" });
  assert.equal((await targets()).some(target => target.url.startsWith(portalOrigin)), false);
  console.log("No-redirect LAN simulation passed: background portal opened, exactly one form POST, verified online.");
  if (screenshots) {
    await evaluate("chrome.storage.local.set({lastWiredSuccessful: Date.UTC(2026,11,22,3,35)})");
    const view = await command("Target.createTarget", {url: origin + "/popup.html"});
    ({sessionId} = await command("Target.attachToTarget", {targetId:view.targetId, flatten:true}));
    await command("Emulation.setDeviceMetricsOverride", {
      width: 365, height: 300, deviceScaleFactor: 1, mobile: false
    }, sessionId);
    await command("Emulation.setEmulatedMedia", {features:[{name:"prefers-reduced-motion",value:"reduce"}]}, sessionId);
    await eventually(() => evaluate('document.getElementById("internet-route")?.textContent === "LAN"'));
    for (const theme of ["linknix","jungle","lava"]) {
      await evaluate('chrome.storage.local.set({linknixTheme:"'+theme+'"})');
      await eventually(() => evaluate('document.documentElement.dataset.theme === "'+theme+'"'));
      await evaluate("Promise.all(Array.from(document.images, i => i.decode())).then(() => true)");
      await sleep(220);
      await capture("popup-"+theme, 365, await evaluate("Math.ceil(document.querySelector('main').getBoundingClientRect().bottom) + 8"));
    }
  }
  console.log("Browser integration passed: settings, scope, ordinary outage, silent expiry, dynamic form, duplicate prevention, verification, tab cleanup, challenge/rejection, and schedule.");
} finally {
  socket?.close();
  if (browser.exitCode === null && browser.signalCode === null && browser.pid) {
    const exited = once(browser, "exit");
    browser.kill();
    await exited;
  }
  canary.closeAllConnections();
  portal.closeAllConnections();
  canary.close();
  portal.close();
  await rm(temp, { recursive: true, force: true });
}
