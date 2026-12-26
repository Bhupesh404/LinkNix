import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const html = await readFile(new URL("../popup.html", import.meta.url), "utf8");
const source = await readFile(new URL("../popup.js", import.meta.url), "utf8");
const elements = Object.fromEntries(Array.from(html.matchAll(/<([a-z]+)[^>]*?\bid="([^"]+)"/g), ([,tag,id]) =>
  [id, { tag, textContent: "", dataset: {}, removeAttribute(n){delete this[n];}, addEventListener(n,cb) {this[n]=cb;} }]));
let time, browserTime, integrityBlocked, timer, watch, settings=0, result="online", route="wifi", calls=0;
const chrome={runtime:{openOptionsPage:()=>settings++},storage:{local:{get:async()=>({lastSuccessful:browserTime,lastWiredSuccessful:time,integrityBlocked})},
  onChanged:{addListener:cb=>watch=cb}}};
const availableRoutes={wifi:"Wi-Fi",ethernet:"LAN",mixed:"Mixed routes",tunnel:"VPN / tunnel"};
const routeReasons={unknown:"System route unavailable",permission:"Helper permission missing",helper:"Helper not connected",timeout:"Helper did not respond"};
const ctx=vm.createContext({chrome,availableRoutes,routeReasons, document:{hidden:false,addEventListener(){}},byId:id=>elements[id],
  TIME_ZONE:"Asia/Kolkata", probe:async()=>result,nativeInternetRoute:async()=>{calls++;return route;},
  applyTheme:t=>t,readTheme:async()=> "linknix",watchTheme:()=>{},setInterval:cb=>timer=cb});
vm.runInContext(source.replace(/^import .*\n/gm,""), ctx);
await new Promise(r=>setImmediate(r));
assert.equal(elements.connection.textContent,"Online");
assert.equal(elements["internet-route"].textContent,"Wi-Fi");
assert.deepEqual(Object.values(elements).filter(e=>e.tag==="button"),[elements.settings]);
assert.equal((html.match(/<dt>/g)||[]).length,3);
for(const [code,label] of [["ethernet","LAN"],["mixed","Mixed routes"],["tunnel","VPN / tunnel"],["unknown","Not detected"],["permission","Not detected"],["helper","Not detected"],["timeout","Not detected"]]){
  route=code; await timer(); assert.equal(elements["internet-route"].textContent,label);
  assert.equal(elements["internet-route"].dataset.alert,String(Boolean(routeReasons[code])));
  assert.equal(elements["route-reason"].textContent,routeReasons[code]||"");
}
result="offline"; const prior=calls; await timer();
assert.equal(calls,prior); assert.equal(elements.connection.textContent,"Offline");
assert.equal(elements["internet-route"].textContent,"—");
assert.equal(elements.last.textContent,"Never recorded");
assert.equal(elements.last.dataset.alert,"true");
assert.equal(elements["last-label"].textContent,"Last LAN sign-in");
browserTime=Date.UTC(2026,11,21,10); watch({lastSuccessful:{newValue:browserTime}},"local");
await new Promise(r=>setImmediate(r));
assert.match(elements.last.textContent,/IST/);
assert.equal(elements["last-label"].textContent,"Last sign-in");
assert.equal(elements.last.dateTime,new Date(browserTime).toISOString());
time=Date.UTC(2026,11,21,12); watch({lastWiredSuccessful:{newValue:time}},"local");
await new Promise(r=>setImmediate(r));
assert.match(elements.last.textContent,/IST/);
assert.equal(elements["last-label"].textContent,"Last LAN sign-in");
assert.equal(elements.last.dateTime,new Date(time).toISOString());
assert.equal(elements.last.dataset.alert,"false");
integrityBlocked=true;watch({integrityBlocked:{newValue:true}},"local");
await new Promise(r=>setImmediate(r));assert.equal(elements["integrity-warning"].hidden,false);
elements.settings.click(); await new Promise(r=>setImmediate(r)); assert.equal(settings,1);
console.log("Popup verified: online/offline, Wi-Fi/LAN/VPN/mixed/unknown, verified timestamp, Settings only.");
