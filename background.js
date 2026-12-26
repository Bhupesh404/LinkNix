import { integrityMessage, verifyIntegrity } from "./integrity.js";
import { checkPortal, DEFAULTS, hostPattern, portalUrl, probe, ready, schedule, validateSettings } from "./core.js";

import { lanLabels, nativeLAN } from "./lan.js";

const START_ALARM = "night-start";
const END_ALARM = "night-end";
const POLL_ALARM = "check";
const SCRIPT_ID = "managed-portal";
const RULE_IDS = [1, 2, 3, 4];
const launchPage = chrome.runtime.getURL("launch.html");
const monitorPage = chrome.runtime.getURL("offscreen.html");
const fromPage = (sender, page) => sender.url === chrome.runtime.getURL(page);
const missingPermission = "Portal access is unavailable. Open Settings and save to grant access.";

let settings;
let lastSuccessful;
let lastWiredSuccessful;
let spentNight;
let continuousHold;
let credentialBlock;
let attempt;
let detail = "";
let connection = "";
let monitoring = false;
let lanStatus = "";
let lanHold = "";
let lanLink = "";
let lanBusy = false;
let wiredFallback = false;
let wiredChecked = false;
let lastWiredCheck = 0;
let queue = Promise.resolve();

function serialize(run) {
  const result = queue.then(run);
  queue = result.catch(() => {});
  return result;
}

async function initialize() {
  if (settings) return false;
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  const local = await chrome.storage.local.get(["settings", "lastSuccessful", "lastWiredSuccessful", "spentNight", "continuousHold", "credentialBlock"]);
  const session = await chrome.storage.session.get(["attempt", "detail", "connection", "lanStatus", "lanHold", "lanLink"]);
  settings = { ...DEFAULTS, ...local.settings };
  lastSuccessful = local.lastSuccessful;
  lastWiredSuccessful = local.lastWiredSuccessful;
  spentNight = local.spentNight;
  continuousHold = local.continuousHold;
  credentialBlock = local.credentialBlock;
  attempt = session.attempt;
  detail = session.detail || "";
  connection = session.connection || "";
  lanStatus = session.lanStatus || "";
  lanHold = session.lanHold || "";
  lanLink = session.lanLink || "";
  await signInIntegrityOK();
  return true;
}

async function syncAlarm(name, when, periodInMinutes) {
  const existing = await chrome.alarms.get(name);
  if (!when) {
    if (existing) await chrome.alarms.clear(name);
  } else if (!existing || (!periodInMinutes && existing.scheduledTime !== when)) {
    await chrome.alarms.create(name, { when, ...(periodInMinutes ? { periodInMinutes } : {}) });
  }
}

function windowState() {
  return settings.anytime ? { active: true, end: null, next: null } : schedule(settings);
}

async function hasPortalAccess() {
  return chrome.permissions.contains({ origins: [hostPattern(portalUrl(settings.url))] });
}

async function storeAttempt(value) {
  attempt = value;
  if (value) await chrome.storage.session.set({ attempt: value });
  else await chrome.storage.session.remove("attempt");
}

async function updateStatus(nextDetail, nextConnection = connection) {
  detail = nextDetail;
  connection = nextConnection;
  await chrome.storage.session.set({ detail, connection });
}

async function monitorExists() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [monitorPage]
  });
  return contexts.length > 0;
}

async function closeMonitor() {
  if (await monitorExists()) await chrome.offscreen.closeDocument();
}

async function configureMonitor(job) {
  if (!job || !settings.fast) {
    await closeMonitor();
    return false;
  }
  try {
    if (!await monitorExists()) {
      await chrome.offscreen.createDocument({
        url: "offscreen.html", reasons: ["WORKERS"],
        justification: "Run a dedicated worker for bounded WiFi connectivity checks and login verification."
      });
    }
    const reply = await chrome.runtime.sendMessage({ target: "monitor", job });
    if (reply?.ok && Date.now() - reply.lastProgress < 40_000) return true;
    await closeMonitor();
    return false;
  } catch {
    await closeMonitor();
    return false;
  }
}

function currentJob() {
  if (attempt?.phase === "submitted") {
    return { key: attempt.token, until: attempt.until, mode: "verify" };
  }
  if (!monitoring || attempt) return null;
  const times = windowState();
  if (settings.wiredMode && !wiredFallback) {
    return { key: "wired-browser-internet:" + String(times.night ?? "anytime"), until: times.end,
      mode: "wired-browser-internet" };
  }
  const key = (settings.anytime ? "anytime" : "night-" + times.night) + ":" + settings.url + ":" + Number(settings.directPortal);
  return { key, until: times.end, mode: "monitor", url: settings.url, directPortal: settings.directPortal };
}

async function setContinuousHold(message) {
  continuousHold = message;
  if (message) await chrome.storage.local.set({ continuousHold });
  else await chrome.storage.local.remove("continuousHold");
}

async function removePortalTools() {
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
  if (registered.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: RULE_IDS });
}

async function finish(message, outcome) {
  const active = attempt;
  if (!active) return;
  if (active.kind === "auto" && active.continuous && outcome !== "success") {
    await setContinuousHold(message);
  }
  if (active.kind === "auto" && !active.continuous) {
    spentNight = active.night;
    await chrome.storage.local.set({ spentNight });
  }
  if (outcome === "success") {
    lastSuccessful = Date.now();
    const times = windowState();
    if (settings.anytime && continuousHold) await setContinuousHold(null);
    if (!settings.anytime && times.active) spentNight = times.night;
    await chrome.storage.local.set({ lastSuccessful, ...(spentNight === undefined ? {} : { spentNight }) });
  }
  if (outcome === "rejected") {
    credentialBlock = message;
    await chrome.storage.local.set({ credentialBlock });
  }
  if (active.tabId !== undefined) await chrome.tabs.remove(active.tabId).catch(() => {});
  await removePortalTools();
  await storeAttempt(null);
  await updateStatus(message, outcome === "success" ? "Online" : connection);
}

async function handleResult(job, result) {
  if (currentJob()?.key !== job.key || (job.until !== null && Date.now() >= job.until)) return;
  if (job.mode === "wired-browser-internet") {
    const justLostInternet = result !== "online" && connection === "Online";
    await updateStatus("", result === "online" ? "Online" : "Offline");
    if (justLostInternet && settings.wiredMode) {
      await checkWired({ allowLogin: true, quick: true });
      if (wiredFallback) await reconcile({ checkNow: false });
    }
    return;
  }
  if (job.mode === "verify") {
    if (result === "online") {
      await finish("Internet access restored.", "success");
      await reconcile();
    }
    return;
  }
  if (result === "portal" || result === "portal-direct") {
    if (settings.anytime && continuousHold) {
      await updateStatus(continuousHold, "Sign-in required");
      return;
    }
    await updateStatus(result === "portal-direct" ? "Internet is offline. Checking the approved portal form." : "Approved captive portal detected.", "Sign-in required");
    await startAttempt("auto");
    return;
  }
  if (result === "online") {
    if (settings.anytime && continuousHold) await setContinuousHold(null);
    await updateStatus("", "Online");
  }
  if (result === "offline") await updateStatus("No approved captive-portal redirect detected.", "Offline");
  if (result === "portal-unreachable") {
    await updateStatus("Offline. The saved portal page is unreachable on this connection.", "Offline");
  }
}

async function setWired(state, hold = lanHold, link = lanLink) {
  lanStatus = state;
  lanHold = hold;
  lanLink = link;
  await chrome.storage.session.set({ lanStatus, lanHold, lanLink });
}

async function wiredSuccess() {
  lastSuccessful = lastWiredSuccessful = Date.now();
  const times = windowState();
  if (!settings.anytime && times.active) spentNight = times.night;
  await chrome.storage.local.set({ lastSuccessful, lastWiredSuccessful, ...(spentNight === undefined ? {} : { spentNight }) });
  await setWired("success", "", "Connected");
}

function linkFor(state) {
  if (state === "disconnected") return "Disconnected";
  if (["helper-setup", "helper-error", "unapproved", "unverified"].includes(state)) return "Unknown";
  return "Connected";
}

async function signInIntegrityOK() {
  const ok = await verifyIntegrity();
  // Don't write storage on every normal retry; do clear a persistent warning
  // when a trusted copy is used again.
  const { integrityBlocked } = await chrome.storage.local.get(["integrityBlocked"]);
  if (ok && integrityBlocked) await chrome.storage.local.remove("integrityBlocked");
  if (!ok) {
    await chrome.storage.local.set({ integrityBlocked:true });
    await updateStatus(integrityMessage);
  }
  return ok;
}

async function checkWired({ allowLogin = false, manual = false, quick = false } = {}) {
  if (lanBusy || !settings.wiredMode || attempt || (quick && Date.now()-lastWiredCheck < 1500)) return;
  lanBusy = true;
  wiredChecked = true;
  lastWiredCheck = Date.now();
  try {
    const result = await nativeLAN(settings.url, "status", undefined, settings.directPortal, 9000);
    // Only a failed helper setup before any POST can open the separate browser path.
    // Keep a failed/unverified Ethernet POST or a changed LAN approval fail-closed.
    wiredFallback = result === "helper-setup" && !lanHold;
    if (wiredFallback) {
      await setWired("browser-fallback", "", "Unknown");
      return;
    }
    const link = linkFor(result);
    if (result === "online") {
      if (lanHold === "submitted") await wiredSuccess();
      else await setWired("online", ["rejected","approval-required"].includes(lanHold) ? lanHold : "", link);
      return;
    }
    if (result === "disconnected") {
      // Rejection is sticky across reconnects until credentials are changed or
      // the user explicitly re-tests, so bad credentials are not retried.
      await setWired(result, ["rejected","approval-required"].includes(lanHold) ? lanHold : "", link);
      return;
    }
    if (result === "unapproved" || result === "manual") {
      await setWired(result, lanHold || "approval-required", link);
      return;
    }
    if (!["signin-required", "form-detected"].includes(result)) {
      await setWired(result, lanHold, link);
      return;
    }
    if (lanHold === "approval-required") await setWired(result, "", link);
    if (!allowLogin || !ready(settings) || !await hasPortalAccess()) {
      await setWired(result, lanHold, link);
      return;
    }
    const times = windowState();
    if (!manual && (!monitoring || !times.active || lanHold)) {
      await setWired(lanHold === "rejected" ? "rejected" :
        ["pending", "submitted", "unverified"].includes(lanHold) ? lanHold === "unverified" ? "unverified" : "paused" : result, lanHold, link);
      return;
    }
    if (!await signInIntegrityOK()) { await setWired("integrity-blocked", "", link); return; }
    await setWired("sending", "pending", link);
    const reply = await nativeLAN(settings.url, "login", { username: settings.username, password: settings.password }, settings.directPortal);
    if (reply === "success") await wiredSuccess();
    else if (reply === "online" || reply === "disconnected") await setWired(reply, "", linkFor(reply));
    else await setWired(reply, ["submitted", "rejected", "unverified"].includes(reply) ? reply : "attempted", linkFor(reply));
  } finally {
    lanBusy = false;
  }
}

async function reconcile({ checkNow = false } = {}) {
  const times = windowState();
  const enabled = settings.enabled && ready(settings) && !credentialBlock;
  const access = (enabled && times.active) || attempt ? await hasPortalAccess() : true;
  if (attempt && (Date.now() >= attempt.until || !access)) {
    if (attempt.formReturned && access) {
      await finish("The portal returned to its login form and internet stayed offline. Check the saved credentials.", "rejected");
    } else {
      const message = !access ? missingPermission : ["committed", "submitted"].includes(attempt.phase) ?
        "Internet access could not be verified after the login attempt." : "The portal did not present a supported login form in time.";
      await finish(message);
    }
  }
  if (!access && enabled && times.active) await updateStatus(missingPermission, "");
  const wasMonitoring = monitoring;
  monitoring = Boolean(enabled && !credentialBlock && times.active && (settings.anytime || spentNight !== times.night) && access);
  if (monitoring && !wasMonitoring && !attempt && !connection) await updateStatus("", "Checking");
  if (monitoring && settings.wiredMode && (checkNow || !wiredChecked) && !attempt) {
    await checkWired({ allowLogin: true });
  }
  const job = currentJob();
  const end = monitoring ? times.end : undefined;
  await syncAlarm(START_ALARM, enabled && !credentialBlock ? times.next : undefined);
  const cutoff = attempt?.until && end ? Math.min(attempt.until, end) : (end || attempt?.until);
  await syncAlarm(END_ALARM, cutoff);
  await syncAlarm(POLL_ALARM, monitoring || attempt ? Date.now() + 30_000 : undefined, 0.5);
  const fast = await configureMonitor(job);
  if (job && !fast && checkNow) {
    const remaining = job.until === null ? null : job.until - Date.now();
    if (remaining === null || remaining > 0) {
      await handleResult(job, await probe(job, remaining === null ? undefined : AbortSignal.timeout(remaining)));
    }
  }
}

async function startAttempt(kind, dryRun = false) {
  if (!dryRun && !await signInIntegrityOK()) return;
  if (attempt) throw new Error("A login is already in progress.");
  if (!ready(settings)) throw new Error("Save your credentials and acknowledge the HTTP warning if required.");
  if (credentialBlock) throw new Error("The portal rejected the last login. Update the saved credentials before retrying.");
  if (!await hasPortalAccess()) throw new Error(missingPermission);
  const now = Date.now();
  const times = windowState();
  if (kind === "auto" && (!settings.enabled || !times.active ||
      (settings.anytime ? continuousHold : spentNight === times.night))) return;
  const until = kind === "auto" && times.end !== null ? Math.min(times.end, now + 75_000) : now + 75_000;
  await closeMonitor();
  if (kind === "auto" && settings.anytime) {
    await setContinuousHold("An automatic login was already attempted for this outage.");
  }
  await storeAttempt({
    token: crypto.randomUUID(), phase: "opening", until, dryRun, kind, night: times.night, continuous: settings.anytime,
    origin: portalUrl(settings.url).origin
  });
  await updateStatus(dryRun ? "Checking the portal form." : "Opening the approved portal in a background tab.");
  try {
    await reconcile();
    const tab = await chrome.tabs.create({ active: false, url: launchPage + "#" + attempt.token });
    await storeAttempt({ ...attempt, tabId: tab.id });
  } catch {
    await finish("Brave could not open the background portal tab.");
    await reconcile();
  }
}

async function guardPortal(tabId, url) {
  const escapedOrigin = url.origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const condition = { tabIds: [tabId] };
  const exact = { ...condition, regexFilter: "^" + escapedOrigin + "/" };
  const policy = "sandbox allow-scripts allow-same-origin allow-forms; form-action " + url.origin +
    "; base-uri 'none'; worker-src 'none'; object-src 'none'; connect-src " + url.origin;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: RULE_IDS,
    addRules: [
      { id: 1, priority: 1, action: { type: "block" }, condition },
      { id: 2, priority: 1, action: { type: "block" }, condition: { ...condition, resourceTypes: ["main_frame"] } },
      { id: 3, priority: 2, action: { type: "allow" }, condition: { ...exact, excludedResourceTypes: ["csp_report"] } },
      { id: 4, priority: 3, action: { type: "modifyHeaders", responseHeaders: [
        { header: "content-security-policy", operation: "append", value: policy }
      ] }, condition: { ...exact, resourceTypes: ["main_frame"] } }
    ]
  });
  await chrome.scripting.registerContentScripts([{
    id: SCRIPT_ID, js: ["portal.js"], matches: [hostPattern(url)],
    allFrames: false, runAt: "document_start", persistAcrossSessions: false
  }]);
}

async function handleLaunch(message, sender) {
  if (sender.frameId !== 0 || !sender.tab?.id || sender.url !== launchPage + "#" + message.token) return;
  if (attempt?.token !== message.token || (attempt.tabId !== undefined && attempt.tabId !== sender.tab.id)) {
    await chrome.tabs.remove(sender.tab.id).catch(() => {});
    return;
  }
  if (attempt.phase !== "opening") return;
  const url = portalUrl(settings.url);
  try {
    await removePortalTools();
    await storeAttempt({ ...attempt, tabId: sender.tab.id });
    if (Date.now() >= attempt.until || !await hasPortalAccess()) throw new Error();
    await guardPortal(sender.tab.id, url);
    await storeAttempt({ ...attempt, phase: "form" });
    await chrome.tabs.update(sender.tab.id, { url: url.href });
  } catch {
    await finish("The portal tab could not be secured or opened.");
    await reconcile();
  }
}

function fromPortal(sender) {
  return attempt && sender.frameId === 0 && sender.tab?.id === attempt.tabId &&
    sender.origin === attempt.origin && new URL(sender.url).origin === attempt.origin &&
    Date.now() < attempt.until;
}

async function handlePortal(message, sender) {
  if (!fromPortal(sender)) return;
  if (message.type === "portal-hello") {
    if (attempt.phase === "committed" && sender.documentId !== attempt.documentId) {
      await storeAttempt({ ...attempt, phase: "submitted" });
      await reconcile();
      if (!attempt) return;
    }
    return {
      phase: attempt.phase, until: attempt.until, dryRun: attempt.dryRun,
      newDocument: sender.documentId !== attempt.documentId,
      userSelector: settings.userSelector, passSelector: settings.passSelector, submitSelector: settings.submitSelector
    };
  }
  if (message.type === "portal-commit" && attempt.phase === "form" && !attempt.dryRun) {
    if (!await signInIntegrityOK()) { await finish(integrityMessage); await reconcile(); return; }

    if (portalUrl(message.destination).origin !== attempt.origin || !await hasPortalAccess()) return;
    const times = windowState();
    if (Date.now() >= attempt.until || (attempt.kind === "auto" && !times.active)) return;
    if (!settings.anytime && times.active) {
      spentNight = times.night;
      await chrome.storage.local.set({ spentNight });
    }
    await storeAttempt({ ...attempt, phase: "committed", documentId: sender.documentId });
    return { username: settings.username, password: settings.password };
  }
  if (message.type === "portal-clicked" && attempt.phase === "committed" && attempt.documentId === sender.documentId) {
    await storeAttempt({ ...attempt, phase: "submitted" });
    await updateStatus("Login sent. Checking for restored internet access.");
    await reconcile({ checkNow: true });
  }
  if (message.type === "portal-rejected" && ["committed", "submitted"].includes(attempt.phase)) {
    await finish("The portal reported rejected credentials. Update them in Settings.", "rejected");
    await reconcile();
  }
  if (message.type === "portal-returned" && attempt.phase === "submitted" && sender.documentId !== attempt.documentId) {
    await storeAttempt({ ...attempt, formReturned: true });
  }
  if (message.type === "portal-ready" && attempt.dryRun && attempt.phase === "form") {
    await finish("Login form found. Internet was already online, so credentials were not submitted.");
    await reconcile();
  }
  if (message.type === "portal-unsupported" && ["form", "committed", "submitted"].includes(attempt.phase)) {
    const messages = {
      challenge: "The portal requires manual authentication, such as CAPTCHA or a one-time code.",
      unsafe: "The portal form has an unsupported or unsafe submission destination.",
      changed: "The form changed before submission. No credentials were submitted.",
      validation: "The portal form did not submit. Check the portal’s required fields."
    };
    await finish(messages[message.reason] || "The portal form is unsupported.");
    await reconcile();
  }
}

async function save(input) {
  const previous = settings.url ? portalUrl(settings.url) : null;
  const next = validateSettings({
    ...input,
    password: input?.password === "" && typeof input.url === "string" &&
      portalUrl(input.url.trim()).href === previous?.href ? settings.password : input?.password
  });
  const oldPattern = previous && hostPattern(previous);
  const newPattern = hostPattern(portalUrl(next.url));
  if ((ready(next) || next.enabled) && !await chrome.permissions.contains({ origins: [newPattern] })) {
    throw new Error(missingPermission);
  }
  if (attempt) await finish("The login was cancelled because settings changed.");
  const changedLogin = next.username !== settings.username || next.password !== settings.password ||
    portalUrl(next.url).origin !== previous?.origin;
  const resetWired = next.url !== settings.url || next.wiredMode !== settings.wiredMode || next.directPortal !== settings.directPortal || changedLogin;
  if (continuousHold && (changedLogin || next.url !== settings.url || next.directPortal !== settings.directPortal ||
      ["userSelector", "passSelector", "submitSelector"].some(key => next[key] !== settings[key]))) {
    await setContinuousHold(null);
  }
  if (changedLogin) {
    credentialBlock = false;
    await chrome.storage.local.remove("credentialBlock");
  }
  await chrome.storage.local.set({ settings: next });
  settings = next;
  if (resetWired) {
    wiredFallback = false;
    wiredChecked = false;
    lastWiredCheck = 0;
    await setWired("", "", "");
  }
  if (oldPattern && oldPattern !== newPattern) await chrome.permissions.remove({ origins: [oldPattern] });
  await updateStatus("", "");
  await reconcile({ checkNow: true });
}

function dashboard() {
  const times = windowState();
  const success = !settings.anytime && lastSuccessful && (
    (times.active && spentNight === times.night && lastSuccessful >= times.night) ||
    (!times.active && lastSuccessful >= times.next - 86_400_000)
  );
  return {
    status: attempt ? "Logging In" : monitoring ? "Monitoring" : success ? "Success" : "Idle",
    connection: monitoring || attempt ? connection : "",
    detail: credentialBlock || detail,
    lastSuccessful, next: settings.enabled && ready(settings) && !credentialBlock ? times.next : null,
    anytime: settings.anytime && settings.enabled && ready(settings) && !credentialBlock,
    blocked: Boolean(credentialBlock), busy: Boolean(attempt || lanBusy),
    lanMode: settings.wiredMode,
    browserFallback: wiredFallback,
    lanState: settings.wiredMode ? (lanLabels[lanStatus]?.[0] || "Not checked") : "",
    lanDetail: settings.wiredMode ? (lanLabels[lanStatus]?.[1] || "") : "",
    lanCanCheck: settings.wiredMode && !lanBusy && !attempt,
    lanLink: settings.wiredMode ? (lanLink || "Unknown") : ""
  };
}

async function dispatch(message, sender) {
  const fresh = await initialize();
  if (fresh) await reconcile();
  if (sender.id !== chrome.runtime.id) return;
  if (message.type === "monitor-result" && sender.url === monitorPage) {
    const job = currentJob();
    if (job?.key === message.key) {
      if (message.result === "ended") await reconcile();
      else await handleResult(job, message.result);
    }
    return;
  }
  if (message.type === "launch-ready") return handleLaunch(message, sender);
  if (message.type?.startsWith("portal-")) return handlePortal(message, sender);
  const options = fromPage(sender, "options.html");
  const popup = fromPage(sender, "popup.html");
  if (message.type === "settings" && options) {
    const { password, ...visible } = settings;
    return { ...visible, hasSavedPassword:Boolean(password) };
  }
  if (message.type === "save" && options) return save(message.settings);
  if (message.type === "dashboard" && (options || popup)) {
    if ((monitoring && !windowState().active) || (attempt && Date.now() >= attempt.until)) await reconcile();
    return dashboard();
  }
  if (attempt && ((message.type === "test" && options) || (message.type === "login" && (options || popup)))) {
    throw new Error("A login is already in progress.");
  }
  if (settings.wiredMode &&
      ((message.type === "test" && options) || (["login", "check-lan"].includes(message.type) && (options || popup)))) {
    await checkWired({ allowLogin: message.type === "login", manual: true });
    if (!wiredFallback || message.type !== "login") return dashboard();
  }
  if ((message.type === "test" && options) || (message.type === "login" && (options || popup))) {
    if (attempt) throw new Error("A login is already in progress.");
    if (!ready(settings) || credentialBlock || !await hasPortalAccess()) {
      throw new Error("Save valid portal settings and credentials before running a login.");
    }
    await closeMonitor();
    const result = await probe({ mode: "verify" });
    if (result === "online" && message.type === "login") {
      await updateStatus("Internet is already online.", "Online");
      await reconcile();
    } else if (!await checkPortal(settings.url)) {
      await updateStatus("The saved portal page is unreachable on this connection.", result === "online" ? "Online" : "Offline");
      await reconcile();
    } else {
      await startAttempt("manual", result === "online");
    }
    return dashboard();
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target || !message?.type) return;
  serialize(() => dispatch(message, sender)).then(
    value => respond({ ok: true, value }),
    error => respond({ ok: false, error: error instanceof Error && /^(Save |Enter |Choose |A login |The portal |Portal access |Invalid )/.test(error.message)
      ? error.message : "Brave could not complete the requested action." })
  );
  return true;
});

function runEvent(run) {
  serialize(async () => {
    await initialize();
    await run();
  }).catch(() => {});
}

chrome.runtime.onStartup.addListener(() => runEvent(() => reconcile({ checkNow: true })));
chrome.runtime.onInstalled.addListener(() => runEvent(() => reconcile({ checkNow: true })));
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (![START_ALARM, END_ALARM, POLL_ALARM].includes(name)) return;
  runEvent(() => reconcile({ checkNow: true }));
});
chrome.permissions.onRemoved.addListener(() => runEvent(() => reconcile()));
chrome.tabs.onRemoved.addListener(tabId => runEvent(async () => {
  if (attempt?.tabId !== tabId) return;
  await finish("The background portal tab was closed before verification.");
  await reconcile();
}));
