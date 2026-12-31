import {randomUUID} from 'node:crypto';
import {exchange,openWorker} from '../src/lib/server/hosted-sandbox.mjs';
import assert from 'node:assert/strict';
const key="margin-smoke-"+randomUUID().slice(0,8);
const fixture={owner:"synthetic",doc:"fixture-1234",md5:"test",revision:"1",kind:"quiz",connectedAt:"2026-01-02T00:00:00.000Z",command:{action:"read"}};
let vm;
try{
  vm=await openWorker(key,false);
  assert.equal((await exchange(vm,fixture)).data?.state,"new");
  assert.equal((await exchange(vm,{...fixture,command:{action:"disconnect"}})).data?.disconnected,true);
  await vm.stop();
  vm=await openWorker(key,false);
  assert.equal((await exchange(vm,fixture)).status,409);
  assert.equal((await exchange(vm,{...fixture,owner:"another"})).data?.state,"new");
  console.log("Margin hosted check passed: startup, SQLite, restart, revocation and owner isolation.");
} catch(err) {
  console.error("Hosted check failed",key,err?.name,err?.status,err?.code,err?.constructor?.name);
  process.exitCode=1;
} finally {
  if(vm)await vm.stop().catch(()=>{});
  console.log("Check instance:",key);
}
