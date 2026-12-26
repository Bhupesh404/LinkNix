import { probe } from "./core.js";

let current;
let task = Promise.resolve();
let timer;
let controller;

function queueTick(job, lastResult) {
  task = task.then(async () => {
    if (current !== job) return;
    const start = Date.now();
    if (job.until !== null && start >= job.until) {
      self.postMessage({ key: job.key, result: "ended" });
      return;
    }
    self.postMessage({ key: job.key });
    controller = new AbortController();
    const deadline = job.until === null ? undefined : setTimeout(() => controller.abort(), job.until - start);
    const result = await probe(job, controller.signal);
    clearTimeout(deadline);
    controller = undefined;
    if (current !== job) return;
    if (job.until !== null && Date.now() >= job.until) {
      self.postMessage({ key: job.key, result: "ended" });
      return;
    }
    if (result !== lastResult) self.postMessage({ key: job.key, result });
    timer = setTimeout(() => queueTick(job, result), Math.max(0, 1000 - (Date.now() - start)));
  });
}

self.onmessage = ({ data: job }) => {
  if (job?.key && current?.key === job.key) return;
  current = job;
  clearTimeout(timer);
  controller?.abort();
  if (job) queueTick(job);
};
