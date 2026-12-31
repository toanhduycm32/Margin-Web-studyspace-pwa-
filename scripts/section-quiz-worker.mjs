import { setTimeout as wait } from "node:timers/promises";
const origin = process.env.APP_ORIGIN;
const secret = process.env.MARGIN_WORKER_SECRET;
if (!/^http:\/\/localhost(?::\d+)?\/?$/.test(origin || "") || !secret || secret.length < 32 || process.env.VERCEL)
  throw Error("Local worker configuration required.");
const v7=process.env.MARGIN_STUDY_WORKFLOW==="catalog-v7";
const protocol = v7?"catalog-v7/source-first-v1/sqlite-1/wire-1":"section-v2/sqlite-1/roles-2/parser-2/policy-2";
const catalog=v7||["catalog-v4","catalog-v5","catalog-v6"].includes(process.env.MARGIN_STUDY_WORKFLOW)&&process.env.MARGIN_AUTONOMOUS_STUDY==="1";
async function verify() {
  // Pulse first. Availability depends on the capability of the server handling ticks.
  await request(true);
  const config = await fetch(new URL("/api/config", origin), {
    redirect:"error", cache:"no-store",
  });
  if (!config.ok) throw Error("Worker configuration unavailable");
  const flags = await config.json();
  if (flags.worker !== protocol || flags.workerCapability !== (v7?protocol:"section-local/sqlite-3/quiz-7/parser-3"))
    throw Error("Worker capability mismatch");
}
async function request(heartbeat = false, study = false) {
  const res = await fetch(new URL("/api/ai/section-quiz/worker", origin), {
    method:"POST", redirect:"error",
    headers:{ "x-margin-worker":secret, "x-margin-pulse":heartbeat ? "1":"0", "x-margin-study":study?"1":"0",
      "x-margin-protocol":protocol }
  });
  if (!res.ok) throw Error("Worker not ready");
  return (await res.json()).active;
}
let pulsePending = false;
setInterval(() => {
  if (pulsePending) return;
  pulsePending = true;
  void request(true).catch(() => {}).finally(() => { pulsePending = false; });
},15000).unref();
if(!catalog&&process.env.MARGIN_AUTONOMOUS_STUDY==="1"){
  let outstanding=0;
  setInterval(()=>{
    if(outstanding>=22)return;
    outstanding++;
    void request(false,true).catch(()=>{}).finally(()=>{outstanding--;});
  },500).unref();
}
for (;;) {
  try {
    await verify();
    if(catalog){
      for(;;){
        const admitted=await request(false,true);
        if(!v7||!admitted)await wait(450);
      }
    }
    if (!await request()) await wait(2000);
  }
  catch { console.warn("Worker paused. Check the local service and journal."); await wait(15000); }
}
