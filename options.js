import { DEFAULTS, hostPattern, portalUrl, ready, validateSettings } from "./core.js";
import { byId, request } from "./ui.js";
import { applyTheme, readTheme, storeTheme } from "./theme.js";
import { nativeInternetRoute, routeDiagnostic } from "./lan.js";

const form = byId("settings");
const notice = byId("httpNotice");
const message = byId("message");
const save = byId("save");
let approvedOrigin = "";
let approvedWiredUrl = "";
let credentialUrl = "";
let savedCredentials = {};
const password = byId("password"), reveal = byId("showPassword");
const username = byId("username"), passwordSaved = byId("password-saved");
let usernamePrefilled = false;
username.addEventListener("input", () => { usernamePrefilled = false; });
const cancel = byId("cancel");
const themeSelect = byId("theme");
let themeWrite = Promise.resolve();
themeSelect.addEventListener("change", () => {
  const chosen = applyTheme(themeSelect.value);
  themeWrite = themeWrite.then(() => storeTheme(chosen)).catch(() => {
    message.textContent = "Could not save the theme. Try selecting it again.";
  });
  return themeWrite;
});
async function leave() {
  await themeWrite;
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id !== undefined) await chrome.tabs.remove(tab.id);
  else window.close();
}
reveal.addEventListener("click", () => {
  const visible = password.type === "password";
  password.type = visible ? "text" : "password";
  const label = visible ? "Hide password" : "Show password";
  reveal.setAttribute("aria-label", label);
  reveal.title = label;
  const icon = reveal.querySelector?.("img");
  if (icon) icon.src = visible ? "assets/eye-off.svg" : "assets/eye.svg";
  reveal.setAttribute("aria-pressed", String(visible));
});
cancel.addEventListener("click", () => void leave().catch(showError));

function refreshWarning() {
  let url;
  try { url = portalUrl(byId("url").value.trim()); } catch { /* the form validates the URL when saved */ }
  const http = url?.protocol === "http:";
  const samePortal = url?.href === credentialUrl;
  if (!samePortal && usernamePrefilled) {
    username.value = "";
    usernamePrefilled = false;
  }
  passwordSaved.hidden = !samePortal || !savedCredentials.hasSavedPassword;
  if (url?.origin !== approvedOrigin) {
    byId("directPortal").checked = false;
    byId("httpApproved").checked = false;
  }
  if (url?.href !== approvedWiredUrl) byId("wiredMode").checked = false;
  if (!http) byId("httpApproved").checked = false;
  notice.hidden = !http || byId("httpApproved").checked;
  approvedOrigin = url?.origin;
}

byId("url").addEventListener("input", refreshWarning);
const advanced = byId("advanced");
function collapseAdvanced() { advanced.open = false; }
collapseAdvanced();
window.addEventListener?.("pageshow", collapseAdvanced);
chrome.runtime?.onMessage?.addListener((msg, sender) => {
  if (sender.id === chrome.runtime.id && msg?.target === "linknix-settings" && msg.type === "collapse-advanced") collapseAdvanced();
});
let diagnosticRun = 0;
async function refreshDiagnostics() {
  const run = ++diagnosticRun;
  byId("diag-reason").textContent = "Checking connection…";
  const info = routeDiagnostic(await nativeInternetRoute());
  if (run !== diagnosticRun || !advanced.open) return;
  byId("diag-permission").textContent = info.permission;
  byId("diag-helper").textContent = info.helper;
  byId("diag-route").textContent = info.route;
  byId("diag-reason").textContent = info.reason;
}
advanced.addEventListener("toggle", () => {
  if (advanced.open) {
    if (byId("url").value.startsWith("http:")) notice.hidden = false;
    void refreshDiagnostics();
  } else {
    diagnosticRun++;
    refreshWarning();
  }
});

function refreshSchedule() {
  byId("scheduleFields").hidden = byId("anytime").checked;
}

byId("anytime").addEventListener("change", refreshSchedule);

form.addEventListener("submit", async event => {
  event.preventDefault();
  save.disabled = true;
  cancel.disabled = true;
  try {
    const input = Object.fromEntries(Object.keys(DEFAULTS).map(key => {
      const field = byId(key);
      return [key, field.type === "checkbox" ? field.checked : field.value];
    }));
    const samePortal = portalUrl(input.url.trim()).href === credentialUrl;
    if (samePortal && input.username === "") input.username = savedCredentials.username || "";
    else if (!samePortal && usernamePrefilled) input.username = "";
    const reusePassword = samePortal && savedCredentials.hasSavedPassword;
    for (const key of ["userSelector", "passSelector", "submitSelector"]) {
      if (input[key].trim()) document.querySelector(input[key]);
    }
    const settings = validateSettings(input, reusePassword);
    if (ready(settings, reusePassword) || settings.wiredMode) {
      const grants = {};
      if (ready(settings, reusePassword)) grants.origins = [hostPattern(portalUrl(settings.url))];
      if (settings.wiredMode) grants.permissions = ["nativeMessaging"];
      const granted = await chrome.permissions.request(grants);
      if (!granted) throw new Error("Brave needs permission to access the portal before you can save these credentials.");
    }
    await request("save", { settings });
    approvedWiredUrl = settings.url;
    message.textContent = "Settings saved.";
    await leave().catch(() => { message.textContent = "Settings saved. You can close this tab."; });
  } catch (error) {
    message.textContent = error.name === "SyntaxError" ? "Enter a valid portal URL and valid CSS selectors." : error.message;
  } finally {
    save.disabled = false;
    cancel.disabled = false;
  }
});

function showError(error) {
  message.textContent = error.message;
}

const loginButton = byId("login");
loginButton.addEventListener("click", async () => {
  loginButton.disabled = true;
  message.textContent = "Checking if sign-in is needed…";
  try {
    const status = await request("login");
    message.textContent = (status.browserFallback ? status.detail : status.lanDetail || status.detail) || status.status;
  } catch (error) {
    showError(error);
  } finally {
    loginButton.disabled = false;
  }
});

try {
  const settings = await request("settings");
  themeSelect.value = applyTheme(await readTheme().catch(() => "linknix"));
  const savedPortal = settings.url ? portalUrl(settings.url) : null;
  credentialUrl = savedPortal?.href || "";
  savedCredentials = { username: settings.username, hasSavedPassword: settings.hasSavedPassword };
  username.value = settings.username || "";
  usernamePrefilled = Boolean(username.value);
  for (const [key, value] of Object.entries(settings)) {
    if (key === "username" || key === "password") continue;
    const field = byId(key);
    if (field?.type === "checkbox") field.checked = value;
    else if (field) field.value = value;
  }
  if (!settings.username && !settings.hasSavedPassword) byId("enabled").checked = true;
  approvedOrigin = savedPortal?.origin;
  approvedWiredUrl = credentialUrl;
  refreshWarning();
  refreshSchedule();
  save.disabled = false;
  loginButton.disabled = !ready(settings, settings.hasSavedPassword);
  if (loginButton.disabled) loginButton.title = "Save your portal and login details first.";
} catch (error) {
  message.textContent = error.message;
}
