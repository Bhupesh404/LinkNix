export const DEFAULTS = Object.freeze({
  url: "",
  username: "", password: "", userSelector: "", passSelector: "", submitSelector: "",
  start: "00:30", end: "01:00", anytime: true, fast: true, enabled: false, httpApproved: false, directPortal: false, wiredMode: false
});

export const TIME_ZONE = "Asia/Kolkata";
const DAY = 86_400_000;
const IST_OFFSET = 330 * 60_000;
const CLOCK_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function minuteOfDay(time) {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

export function schedule(settings, now = Date.now()) {
  const midnight = Math.floor((now + IST_OFFSET) / DAY) * DAY - IST_OFFSET;
  const startToday = midnight + minuteOfDay(settings.start) * 60_000;
  const endToday = midnight + minuteOfDay(settings.end) * 60_000;
  const overnight = endToday < startToday;
  const start = overnight && now < endToday ? startToday - DAY : startToday;
  const end = overnight && now >= endToday ? endToday + DAY : endToday;
  return {
    active: now >= start && now < end,
    night: start,
    end,
    next: now < startToday ? startToday : startToday + DAY
  };
}

export function portalUrl(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Enter a valid HTTP or HTTPS portal URL without credentials in the address.");
  }
  return url;
}

export function hostPattern(url) {
  // Chrome match patterns grant a hostname across ports. Runtime checks use the full origin.
  return url.protocol + "//" + url.hostname + "/*";
}

export function validateSettings(input, allowStoredPassword = false) {
  const result = { ...DEFAULTS };
  for (const key of ["url", "username", "password", "userSelector", "passSelector", "submitSelector", "start", "end"]) {
    if (typeof input[key] !== "string" || input[key].length > 4096) throw new Error("Invalid settings.");
    result[key] = key === "password" ? input[key] : input[key].trim();
  }
  for (const key of ["enabled", "httpApproved", "fast", "directPortal", "wiredMode"]) result[key] = input[key] === true;
  result.anytime = input.anytime !== false;
  const url = portalUrl(result.url);
  result.url = url.href;
  if (result.wiredMode && (url.hash ||
      !/^(?:10\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|192\.168\.)/.test(url.hostname) ||
      !/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname))) {
    throw new Error("Enter the exact private IPv4 portal URL for wired monitoring.");
  }
  if (!CLOCK_TIME.test(result.start) || !CLOCK_TIME.test(result.end) || result.start === result.end) {
    throw new Error("Choose different valid start and end times.");
  }
  if (result.enabled && !ready(result, allowStoredPassword)) {
    throw new Error("Enter your credentials and approve HTTP if required before enabling monitoring.");
  }
  return result;
}

export function ready(settings, allowStoredPassword = false) {
  return Boolean(settings.url && settings.username && (settings.password || allowStoredPassword) &&
    (!settings.url.startsWith("http:") || settings.httpApproved));
}

export const DEFAULT_ENDPOINTS = Object.freeze({
  primary: "https://www.gstatic.com/generate_204",
  secondary: "https://detectportal.firefox.com/success.txt",
  canary: "http://detectportal.brave-http-only.com/"
});

async function check(url, options, classify, signal) {
  if (signal?.aborted) return false;
  const timeout = AbortSignal.timeout(950);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await fetch(url, {
      cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
      signal: combined, ...options
    });
    try {
      return await classify(response);
    } finally {
      if (response.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
    }
  } catch {
    return false;
  }
}

export async function checkPortal(url, signal) {
  const expected = portalUrl(url);
  expected.hash = "";
  return check(expected.href, { redirect: "error" }, response => {
    if (response.redirected || response.url !== expected.href ||
        !/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(response.headers.get("content-type") || "")) {
      return false;
    }
    if (response.status === 511) return "sign-in-required";
    return response.ok;
  }, signal);
}

export async function probe(job, signal, endpoints = DEFAULT_ENDPOINTS) {
  const trial = new AbortController();
  const trialSignal = signal ? AbortSignal.any([signal, trial.signal]) : trial.signal;
  const primary = check(endpoints.primary, { redirect: "error" }, response => response.status === 204, trialSignal);
  let hedge;
  const first = await Promise.race([primary, new Promise(resolve => { hedge = setTimeout(resolve, 170); })]);
  clearTimeout(hedge);
  if (first === true) return "online";
  const secondary = check(endpoints.secondary, { redirect: "error" }, async response => {
    if (response.status !== 200) return false;
    const reader = response.body?.getReader();
    if (!reader) return false;
    const decoder = new TextDecoder();
    let body = "";
    try {
      while (body.length <= 16) {
        const { value, done } = await reader.read();
        if (done) return (body + decoder.decode()).trim() === "success";
        if (value.length > 16) return false;
        body += decoder.decode(value, { stream: true });
      }
      return false;
    } finally {
      await reader.cancel().catch(() => {});
    }
  }, trialSignal);
  try {
    await Promise.any([primary, secondary].map(async candidate => {
      if (!await candidate) throw new Error("Probe did not verify internet");
    }));
    return "online";
  } catch {
    // Both HTTPS checks must fail before looking for a portal.
  } finally {
    trial.abort();
    await Promise.allSettled([primary, secondary]);
  }
  if (job.mode !== "monitor" || signal?.aborted) return "offline";
  const captiveTrial = new AbortController();
  const captiveSignal = signal ? AbortSignal.any([signal, captiveTrial.signal]) : captiveTrial.signal;
  const origin = portalUrl(job.url).origin;
  // Two read-only checks in the same cycle. Never open the login form based on a
  // redirect alone; the exact approved portal must also be independently reachable.
  const canary = check(endpoints.canary, { redirect: "follow" }, response =>
    response.redirected ? (response.ok && new URL(response.url).origin === origin ? "approved" : "foreign") : false, captiveSignal);
  const portal = await checkPortal(job.url, captiveSignal);
  if (!portal || portal === "sign-in-required") {
    captiveTrial.abort();
    await canary;
    return portal ? "portal" : "portal-unreachable";
  }
  const intercepted = await canary;
  if (intercepted === "approved") return "portal";
  return job.directPortal && intercepted !== "foreign" ? "portal-direct" : "offline";
}
