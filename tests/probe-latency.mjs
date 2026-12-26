import assert from "node:assert/strict";
import {performance} from "node:perf_hooks";
import {DEFAULTS as blankSettings, DEFAULT_ENDPOINTS, probe} from "../core.js";
const DEFAULTS = { ...blankSettings, url: "http://192.168.50.1:8002/portal" };
const started={};
let scenario="both-offline";
globalThis.fetch=(url,opts)=>new Promise((resolve,reject)=>{
 started[url]=performance.now();
 const portal = url===DEFAULTS.url;
 const secondary=url===DEFAULT_ENDPOINTS.secondary;
 const canary=url===DEFAULT_ENDPOINTS.canary;
 const delay=portal||canary?120:(secondary&&scenario==="secondary-online"?20:1800);
 const timer=setTimeout(()=>{
  const reply=portal?new Response("<form></form>",{status:511,headers:{"content-type":"text/html"}}):
   secondary&&scenario==="secondary-online"?new Response("success"):new Response(null,{status:503});
  Object.defineProperty(reply,"url",{value:url});
  resolve(reply);
 },delay);
 const stop=()=>{clearTimeout(timer);reject(new Error("Mock probe aborted"));};
 if(opts.signal.aborted)stop();else opts.signal.addEventListener("abort",stop,{once:true});
});
const job={mode:"monitor",url:DEFAULTS.url,directPortal:false};
let start=performance.now();
assert.equal(await probe(job),"portal");
let elapsed=performance.now()-start;
assert.ok(started[DEFAULT_ENDPOINTS.secondary]-started[DEFAULT_ENDPOINTS.primary]<650);
assert.ok(started[DEFAULTS.url]>started[DEFAULT_ENDPOINTS.secondary]+650);
assert.ok(elapsed<1750,`Expected short offline checks, got ${elapsed.toFixed(1)} ms`);
console.log("Slow-network mock: confirmed captive portal in",Math.round(elapsed),"ms, before the login attempt.");
scenario="secondary-online";
delete started[DEFAULTS.url];start=performance.now();
assert.equal(await probe(job),"online");
assert.ok(performance.now()-start<600);
assert.equal(started[DEFAULTS.url],undefined);
