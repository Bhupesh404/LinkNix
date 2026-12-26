chrome.runtime.sendMessage({ type: "launch-ready", token: location.hash.slice(1) }).catch(() => {});
