const worker = new Worker("monitor-worker.js", { type: "module" });
let key;
let lastProgress;

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || message.target !== "monitor") return;
  if (message.job.key !== key) {
    key = message.job.key;
    lastProgress = Date.now();
    worker.postMessage(message.job);
  }
  respond({ ok: true, lastProgress });
});

worker.onmessage = ({ data }) => {
  if (data.key !== key) return;
  lastProgress = Date.now();
  if (data.result) chrome.runtime.sendMessage({ type: "monitor-result", ...data }).catch(() => {});
};
