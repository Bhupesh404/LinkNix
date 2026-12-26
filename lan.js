const HOST = "com.rio.wired_portal";
const KNOWN = new Set([
  "online", "disconnected", "unknown", "unapproved", "manual", "signin-required", "form-detected",
  "success", "submitted", "rejected", "unverified", "helper-error"
]);

export async function nativeLAN(portal, operation, credentials, directPortal = false, timeout = 42_000) {
  try {
    if (!(await chrome.permissions.contains({ permissions: ["nativeMessaging"] }))) {
      return "helper-setup";
    }
    const port = chrome.runtime.connectNative(HOST);
    return await new Promise(resolve => {
      let completed = false;
      const settle = value => {
        if (completed) return;
        completed = true;
        clearTimeout(timer);
        try { port.disconnect(); } catch {}
        resolve(value);
      };
      const timer = setTimeout(() => settle(operation === "login" ? "unverified" : "helper-error"), timeout);
      port.onMessage.addListener(reply => {
        settle(KNOWN.has(reply?.state) ? reply.state : "helper-error");
      });
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        settle(operation === "login" ? "unverified" : "helper-setup");
      });
      try {
        port.postMessage({ op: operation, url: portal, directPortal, ...(operation === "login" ? credentials : {}) });
      } catch {
        settle(operation === "login" ? "unverified" : "helper-error");
      }
    });
  } catch {
    return "helper-setup";
  }
}

export const lanLabels = Object.freeze({
  "": ["", ""],
  "checking": ["Checking sign-in", "Checking internet access through the wired adapter only."],
  "online": ["Signed in", "Internet access verified over Ethernet. No login was needed."],
  "disconnected": ["Disconnected", "No active IPv4 link on the approved wired adapter."],
  "unknown": ["Checking sign-in", "Wired internet is unavailable, but the approved portal did not confirm it needs login."],
  "unapproved": ["Action needed", "The portal, wired adapter or expected network does not match the native helper approval."],
  "manual": ["Action needed", "The portal requires manual login or does not use the supported static form."],
  "signin-required": ["Sign-in required", "The supported login form was found on the approved wired portal."],
  "form-detected": ["Login form found", "Both wired internet checks failed and the approved portal shows a login form without a redirect."],
  "browser-fallback": ["Browser mode", "Helper unavailable. Normal browser sign-in can run when its approved portal requires it."],
  "integrity-blocked": ["Sign-in paused", "LinkNix files changed. Reload a trusted release."],
  "sending": ["Signing in", "Submitting to the approved portal through Ethernet only."],
  "success": ["Signed in", "Login succeeded and internet access was verified over Ethernet."],
  "submitted": ["Checking sign-in", "The wired login was sent. Waiting to verify access over Ethernet."],
  "rejected": ["Action needed", "The wired portal rejected the login. Check saved credentials before retrying."],
  "unverified": ["Action needed", "Could not verify the wired login. Automatic retries are paused for this connection."],
  "helper-error": ["Action needed", "The native helper could not complete the wired check."],
  "helper-setup": ["Helper setup needed", "Install the native helper, then save Settings with wired monitoring enabled."],
  "paused": ["Action needed", "Automatic wired login was already attempted for this connection. Use Login Now to retry."],
});


export async function nativeInternetRoute(timeout = 7_000) {
  let port;
  try {
    if (!(await chrome.permissions.contains({ permissions: ["nativeMessaging"] }))) return "permission";
    port = chrome.runtime.connectNative(HOST);
    return await new Promise(resolve => {
      let done = false;
      const finish = value => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { port.disconnect(); } catch {}
        resolve(value);
      };
      const timer = setTimeout(() => finish("timeout"), timeout);
      port.onDisconnect.addListener(() => { void chrome.runtime.lastError; finish("helper"); });
      port.onMessage.addListener(message => finish(
        ["wifi", "ethernet", "tunnel", "mixed"].includes(message?.route) ? message.route : "unknown"));
      try { port.postMessage({ op: "route" }); } catch { finish("helper"); }
    });
  } catch {
    try { port?.disconnect(); } catch {}
    return "helper";
  }
}

export const availableRoutes = Object.freeze({wifi:"Wi-Fi", ethernet:"LAN", tunnel:"VPN / tunnel", mixed:"Mixed routes"});
export const routeReasons = Object.freeze({
  permission:"Helper permission missing",
  helper:"Helper not connected",
  timeout:"Helper did not respond",
  unknown:"System route unavailable"
});
export const routeDiagnostic = result => ({
  permission:result === "permission" ? "Not granted" : "Granted",
  helper:result === "permission" ? "Not checked" : result === "helper" ? "Not connected" :
    result === "timeout" ? "No response" : "Connected",
  route:availableRoutes[result] || "Not detected",
  reason:routeReasons[result] || ""
});
