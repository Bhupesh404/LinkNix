import { probe, TIME_ZONE } from "./core.js";
import { availableRoutes, nativeInternetRoute, routeReasons } from "./lan.js";
import { byId } from "./ui.js";
import { applyTheme, readTheme, watchTheme } from "./theme.js";

const routeTitle = "System route; individual apps and VPNs may differ";
const formatter = new Intl.DateTimeFormat("en-IN", { timeZone: TIME_ZONE,
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
const status = byId("connection"), via = byId("internet-route"), timestamp = byId("last");
let checking = false;
const reason = byId("route-reason"), integrityWarning = byId("integrity-warning");

function renderRoute(route) {
  const explanation = route ? routeReasons[route] || (!availableRoutes[route] && routeReasons.unknown) : "";
  via.textContent = route ? availableRoutes[route] || "Not detected" : "—";
  via.dataset.alert = String(Boolean(explanation));
  via.title = explanation ? "" : routeTitle;
  // Make the same one-line explanation available on keyboard focus as well as hover.
  via.tabIndex = explanation ? 0 : -1;
  if (explanation) via.setAttribute?.("aria-describedby", "route-reason");
  else via.removeAttribute?.("aria-describedby");
  reason.textContent = explanation || "";
  reason.hidden = !explanation;
}

async function updateTime() {
  const { lastSuccessful, lastWiredSuccessful, integrityBlocked } = await chrome.storage.local.get(["lastSuccessful", "lastWiredSuccessful", "integrityBlocked"]);
  integrityWarning.hidden = !integrityBlocked;
  const valid = value => Number.isFinite(value) && value > 0 && value <= 8.64e15;
  const wired = valid(lastWiredSuccessful);
  const browser = !wired && valid(lastSuccessful);
  const latest = wired ? lastWiredSuccessful : browser ? lastSuccessful : 0;
  byId("last-label").textContent = browser ? "Last sign-in" : "Last LAN sign-in";
  timestamp.title = browser ? "Last verified browser sign-in; network type not verified" :
    "Last verified Ethernet sign-in performed by this extension";
  if (latest) timestamp.dateTime = new Date(latest).toISOString();
  else timestamp.removeAttribute("datetime");
  timestamp.dataset.alert = String(!latest);
  timestamp.textContent = latest ? formatter.format(latest) + " IST" : "Never recorded";
}

async function refresh() {
  if (document.hidden || checking) return;
  checking = true;
  try {
    const result = await probe({ mode: "verify" });
    const label = result === "online" ? "Online" : "Offline";
    if (status.textContent !== label) status.textContent = label;
    status.dataset.tone = result === "online" ? "good" : "warn";
    const route = result === "online" ? await nativeInternetRoute() : null;
    renderRoute(route);
  } catch {
    status.textContent = "Not checked";
    status.dataset.tone = "";
    renderRoute(null);
  } finally {
    checking = false;
  }
}

byId("settings").addEventListener("click", () => {
  void (async () => {
    try { await chrome.runtime.sendMessage?.({ target:"linknix-settings", type:"collapse-advanced" }); } catch {}
    await chrome.runtime.openOptionsPage();
  })();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.lastSuccessful || changes.lastWiredSuccessful || changes.integrityBlocked)) void updateTime().catch(() => {});
});
document.addEventListener("visibilitychange", () => void refresh());
void readTheme().then(applyTheme).catch(() => {});
watchTheme();
void updateTime().catch(() => {});
void refresh();
setInterval(refresh, 10_000);
