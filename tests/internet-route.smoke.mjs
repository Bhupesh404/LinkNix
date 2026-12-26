import assert from "node:assert/strict";
import { nativeInternetRoute } from "../lan.js";
let granted=false, outcome, requests=[];
globalThis.chrome={
 permissions:{contains:async()=>granted},
 runtime:{connectNative:()=>{
  let message,disconnect;
  return {
   onMessage:{addListener:f=>message=f},
   onDisconnect:{addListener:f=>disconnect=f},
   disconnect(){},
   postMessage(q){
    requests.push(q);
    if(outcome==="throw")throw new Error("Disconnected");
    if(outcome==="disconnect")queueMicrotask(disconnect);
    if(outcome==="timeout")return;
    if(outcome!=="disconnect")queueMicrotask(()=>message({route:outcome}));
   }
  };
 }}
};
assert.equal(await nativeInternetRoute(),"permission");
assert.equal(requests.length,0);
granted=true;
for(const route of ["ethernet","wifi","mixed","tunnel"]){
 outcome=route;assert.equal(await nativeInternetRoute(),route);
}
outcome="disconnect";assert.equal(await nativeInternetRoute(),"helper");
outcome="throw";assert.equal(await nativeInternetRoute(),"helper");
outcome="timeout";assert.equal(await nativeInternetRoute(4),"timeout");
outcome="unexpected";assert.equal(await nativeInternetRoute(),"unknown");
assert.ok(requests.every(q=>Object.keys(q).length===1&&q.op==="route"));
console.log("Route-status cases passed without portal or credential access.");
