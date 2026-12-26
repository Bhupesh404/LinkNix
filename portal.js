(() => {
  if (window.top !== window) return;

  async function send(type, fields = {}) {
    try {
      const response = await chrome.runtime.sendMessage({ type, ...fields });
      return response?.ok ? response.value : undefined;
    } catch {
      return undefined;
    }
  }

  const usernameSelectors = [
    "input[name='auth_user']", "input[autocomplete='username']", "input[name='username']",
    "input[name='user']", "input[type='email']", "input[name='email']", "input:not([type]), input[type='text']"
  ];
  const passwordSelectors = ["input[name='auth_pass']", "input[autocomplete='current-password']", "input[type='password']"];
  const buttonSelectors = [
    "input[name='accept'], button[name='accept']", "button[type='submit'], input[type='submit'], button:not([type])"
  ];
  const challengeSelectors = [
    "input[autocomplete='one-time-code']", "input[name='auth_pass2']", "input[name='auth_user2']",
    "input[name*='otp' i]", "input[name*='totp' i]", "input[name*='captcha' i]", "[data-sitekey]",
    "iframe[src*='recaptcha' i]", "iframe[src*='hcaptcha' i]", "iframe[src*='challenges.cloudflare.com' i]",
    "script[src*='recaptcha' i]", "script[src*='hcaptcha' i]"
  ].join(",");
  const rejected = /\b(?:invalid (?:credentials|password|username|login)|incorrect (?:password|username|credentials)|(?:username or password) (?:is )?(?:incorrect|invalid)|authentication failed|login failed|bad (?:username|password)|wrong password)\b/i;
  const nativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;

  function available(element) {
    return element.isConnected && !element.matches(":disabled, [type=hidden], [aria-disabled=true]") &&
      !element.closest("[hidden], [inert]") && element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility === "visible";
  }

  function elementFor(form, override, defaults, predicate) {
    for (const selector of override ? [override] : defaults) {
      // form.elements includes controls associated using the form attribute.
      const matches = Array.from(form.elements).filter(element =>
        element.matches(selector) && predicate(element) && available(element));
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) return null;
    }
    return null;
  }

  function candidate(config) {
    const matches = Array.from(document.forms).flatMap(form => {
      const user = elementFor(form, config.userSelector, usernameSelectors, element =>
        element instanceof HTMLInputElement && ["text", "email", "tel", "number"].includes(element.type) &&
        element.name && !element.readOnly);
      const pass = elementFor(form, config.passSelector, passwordSelectors, element =>
        element instanceof HTMLInputElement && element.type === "password" && element.name && !element.readOnly);
      const button = elementFor(form, config.submitSelector, buttonSelectors, element =>
        (element instanceof HTMLButtonElement || element instanceof HTMLInputElement) && element.type === "submit");
      if (!user || !pass || !button || user.name === pass.name) return [];
      return [{ form, user, pass, button }];
    });
    return matches.length === 1 ? matches[0] : null;
  }

  function target({ form, button }) {
    const method = button.hasAttribute("formmethod") ? button.formMethod : form.method;
    const browsingContext = (button.getAttribute("formtarget") || form.getAttribute("target") || "_self").toLowerCase();
    const action = button.hasAttribute("formaction") ? button.formAction : form.action;
    let destination;
    try { destination = new URL(action, location.href); } catch { return null; }
    if (method !== "post" || browsingContext !== "_self" || destination.origin !== location.origin ||
        destination.username || destination.password || !["http:", "https:"].includes(destination.protocol)) return null;
    return destination.href;
  }

  function setValue(input, value) {
    nativeValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function errorPresent() {
    return rejected.test((document.body?.innerText || "").slice(0, 12_000));
  }

  void (async () => {
    const config = await send("portal-hello");
    if (!config || !["form", "committed", "submitted"].includes(config.phase)) return;
    let submitting = false;
    let clicked = config.phase !== "form";
    let formReported = false;
    let stopped = false;

    function stop() {
      stopped = true;
      observer.disconnect();
      document.removeEventListener("DOMContentLoaded", inspect);
      window.removeEventListener("load", inspect);
    }

    async function inspect() {
      if (stopped || submitting) return;
      if (Date.now() >= config.until) return stop();
      if (document.querySelector(challengeSelectors)) {
        stop();
        await send("portal-unsupported", { reason: "challenge" });
        return;
      }
      if (clicked) {
        if (errorPresent()) {
          stop();
          await send("portal-rejected");
        } else if (config.newDocument && !formReported && candidate(config)) {
          formReported = true;
          await send("portal-returned");
        }
        return;
      }
      let form;
      try {
        form = candidate(config);
      } catch {
        stop();
        await send("portal-unsupported", { reason: "unsafe" });
        return;
      }
      if (!form) return;
      const destination = target(form);
      if (!destination) {
        stop();
        await send("portal-unsupported", { reason: "unsafe" });
        return;
      }
      if (config.dryRun) {
        stop();
        await send("portal-ready");
        return;
      }
      submitting = true;
      const credentials = await send("portal-commit", { destination });
      if (!credentials?.password || Date.now() >= config.until) return stop();
      const stillValid = () => form.user.form === form.form && form.pass.form === form.form &&
        form.button.form === form.form && available(form.user) && available(form.pass) && available(form.button) &&
        target(form) === destination && !document.querySelector(challengeSelectors) && Date.now() < config.until;
      if (!stillValid()) {
        stop();
        await send("portal-unsupported", { reason: "changed" });
        return;
      }

      setValue(form.user, credentials.username);
      setValue(form.pass, credentials.password);
      if (!stillValid() || form.user.value !== credentials.username || form.pass.value !== credentials.password) {
        nativeValue.call(form.user, "");
        nativeValue.call(form.pass, "");
        stop();
        await send("portal-unsupported", { reason: "changed" });
        return;
      }

      const protect = event => {
        if (event.target === form.form && (event.submitter !== form.button || target(form) !== destination)) {
          event.preventDefault();
        }
      };
      let submitSeen = false;
      const noteSubmit = event => {
        if (event.target === form.form) submitSeen = true;
      };
      window.addEventListener("submit", protect, true);
      window.addEventListener("submit", noteSubmit, true);
      clicked = true;
      try {
        // Native explicit submission follows the same form path as pressing Enter.
        // Keep the selected button so portal-specific name/value fields are sent.
        HTMLFormElement.prototype.requestSubmit.call(form.form, form.button);
      } finally {
        window.removeEventListener("submit", protect, true);
        window.removeEventListener("submit", noteSubmit, true);
      }
      if (!submitSeen) {
        nativeValue.call(form.user, "");
        nativeValue.call(form.pass, "");
        stop();
        await send("portal-unsupported", { reason: "validation" });
        return;
      }
      submitting = false;
      await send("portal-clicked");
      void inspect();
    }

    const observer = new MutationObserver(() => void inspect());
    observer.observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
    document.addEventListener("DOMContentLoaded", inspect, { once: true });
    window.addEventListener("load", inspect, { once: true });
    void inspect();
  })();
})();
