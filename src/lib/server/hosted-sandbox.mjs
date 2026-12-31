import {cursorProgram} from "./hosted-position.mjs";
import {join} from "node:path";
import {readFileSync} from "node:fs";
import {randomUUID,createHash} from "node:crypto";
import {gzipSync,gunzipSync} from "node:zlib";
import {Sandbox} from "@vercel/sandbox";
import {Drive} from "@vercel/drives";

// The caller has already checked the session and Drive revision. RPC stays on
// the project control plane. There are no public VM ports or browser tokens.
const protocol="catalog-v7/source-first-v1/sqlite-1/wire-1";
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
function bundle(){
  const packed=readFileSync(join(process.cwd(),".margin-build","worker.gz"));
  const code=gunzipSync(packed);
  return {code,packed:sha(packed),release:sha(code)};
}

// Resolve the mounted file separately from the listener. A busy, legacy or
// unrecognised listener is never a signal to start a second sender.
const probe=String.raw`
const fs=require("node:fs"),file="/study/catalog.sqlite";
const info=fs.statSync(file,{bigint:true});
if(!info.isFile()||info.nlink!==1n||fs.realpathSync.native(file)!==file)throw Error("Invalid store");
const store=require("node:crypto").createHash("sha256").update(JSON.stringify([file,String(info.dev),String(info.ino)])).digest("hex");
const reply=(state,identity)=>process.stdout.write(JSON.stringify({store,state,identity}));
fetch("http://127.0.0.1:3147/health",{redirect:"error",signal:AbortSignal.timeout(3000)})
  .then(async r=>{if(!r.ok)return reply("occupied");const body=await r.json().catch(()=>null);reply("occupied",body)},
    e=>reply(e.cause?.code==="ECONNREFUSED"?"cold":"occupied"));
`;
const send='fetch("http://127.0.0.1:3147/catalog/rpc/v2/"+process.argv.slice(1).join("/"),{method:"POST",redirect:"error"}).then(r=>process.exit(r.ok?0:2),()=>process.exit(1))';
const clean='for(const p of process.argv.slice(1))require("node:fs").rmSync(p,{force:true})';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const builds=new Map(),handles=new WeakMap();
const transition=()=>Error("Catalog worker transition");
async function inspect(vm){
  const reply=await vm.runCommand("node",["-e",probe]);
  if(reply.exitCode!==0)throw transition();
  const state=JSON.parse(await reply.stdout());
  if(!/^[a-f0-9]{64}$/.test(state?.store)||!["cold","occupied"].includes(state.state))throw transition();
  return state;
}
function matches(info,release,store,mode,incarnation){
  return info?.release===release&&info.protocol===protocol&&info.schema===1&&info.gate==="og1"&&
    info.store===store&&info.mode===mode&&uuid.test(info.incarnation)&&
    (!incarnation||info.incarnation===incarnation);
}

async function openStorage(name){
  const drive=await Drive.getOrCreate({name,region:"iad1"});
  return Sandbox.getOrCreate({name,region:drive.region,mounts:{"/study":drive},
    timeout:45*60*1000,resources:{vcpus:1},resume:true});
}

async function connect(name,withProvider,control=false){
  const {code,release,packed}=bundle();
  const vm=await openStorage(name);
  let state=await inspect(vm);
  const store=state.store;
  if(withProvider&&!control&&state.state==="cold"){
    const env={NVIDIA_API_KEY:process.env.NVIDIA_API_KEY};
    if(!env.NVIDIA_API_KEY)throw Error("Missing provider configuration");
    const file="/tmp/catalog-"+release+"-"+randomUUID()+".cjs";
    await vm.writeFiles([{path:file,content:code}]);
    await vm.runCommand({cmd:"node",args:[file,"--serve",release,store],env,detached:true});
    for(let i=0;i<12;i++){
      await wait(350);
      state=await inspect(vm);
      if(state.store!==store||state.state==="occupied")break;
    }
  }
  if(state.store!==store)throw transition();
  const valid=matches(state.identity,release,store,"sender");
  if(withProvider&&!valid&&!(control&&state.state==="cold"))throw transition();
  return {vm,release,packed,store,withProvider,control,incarnation:valid?state.identity.incarnation:null};
}

// Keep the VM-shaped interface used by the deployment verifier.
export async function openWorker(name,withProvider=true){
  const session=await connect(name,withProvider);
  handles.set(session.vm,session);
  return session.vm;
}
export async function exchange(vm,input){
  const session=handles.get(vm);
  if(!session)throw transition();
  return request(session,input);
}

const controlAction=action=>["stop","answer","disconnect"].includes(action);

async function request(session,input){
  const {vm,release,packed,store,incarnation,withProvider}=session;
  const read=input?.command?.action==="read";
  if(!read&&!withProvider)throw transition();
  const installed=bundle();
  if(installed.release!==release||installed.packed!==packed)throw transition();
  const state=await inspect(vm);
  if(state.store!==store)throw transition();
  const live=incarnation&&matches(state.identity,release,store,"sender",incarnation);
  // Never downgrade a live request, even when the port disappeared.
  const coldControl=session.control&&!incarnation&&state.state==="cold"&&controlAction(input?.command?.action);
  if(!live&&!read&&!coldControl)throw transition();
  const id=randomUUID(),path="/tmp/margin-"+id;
  const reader="/tmp/catalog-"+(coldControl?"control":"read")+"-"+id+".cjs";
  const cleanup=[path,path+".out"];
  try{
    const files=[{path,content:gzipSync(JSON.stringify(input))}];
    if(!live){files.push({path:reader,content:installed.code});cleanup.push(reader)}
    await vm.writeFiles(files);
    // A new worker cannot accept the old URL, even if it takes the port
    // between inspect and POST. Never retry an uncertain dispatch.
    const sent=live?await vm.runCommand("node",["-e",send,release,incarnation,store,id]):
      await vm.runCommand({cmd:"node",args:[reader,coldControl?"--control":"--read",release,store,id]});
    if(sent.exitCode!==0)throw transition();
    const out=await vm.readFileToBuffer({path:path+".out"});
    if(!out)throw Error("No worker response");
    const reply=JSON.parse(gunzipSync(out).toString());
    if(reply.id!==id||!matches(reply.identity,release,store,live?"sender":coldControl?"control":"reader",live?incarnation:null)||!reply.result)
      throw transition();
    return reply.result;
  }finally{
    await vm.runCommand("node",["-e",clean,...cleanup]).catch(()=>{});
  }
}

export async function callWorker(input){
  const name=process.env.VERCEL_ENV==="production"?"margin-catalog-v7":"margin-catalog-preview";
  const action=input?.command?.action;
  const control=controlAction(action),withProvider=action!=="read";
  if(withProvider&&!control&&action!=="begin"&&action!=="continue"&&action!=="extend")
    return {status:400,error:"Lệnh học liệu không hợp lệ."};
  const key=name+(withProvider?":sender":":reader");
  let entry=builds.get(key);
  if(!entry||Date.now()-entry.at>30000){
    entry={at:Date.now(),session:connect(name,withProvider,control)};
    // Never share an unbound cold-control probe with a sender request.
    if(!control)builds.set(key,entry);
  }
  try{
    const session=await entry.session;
    if(control&&session.incarnation&&!builds.has(key))builds.set(key,entry);
    return await request(session,input);
  }
  catch{
    if(entry===builds.get(key))builds.delete(key);
    return {status:503,error:"Đang chuyển phiên hoặc chưa xác nhận được kết quả. Hãy mở lại tiến độ trước khi thao tác tiếp."};
  }
}

// No browser or Google credentials are transferred. The VM never needs to
// contact Google to persist a page. A lost response is reconciled by GET.
export async function hostedCursor(owner,doc,version,checksum,base,write){
  const name=process.env.VERCEL_ENV==="production"?"margin-catalog-v7":"margin-catalog-preview";
  const vm=await openStorage(name);
  const path="/tmp/cursor-"+randomUUID();
  const key=createHash("sha256").update(JSON.stringify([owner,doc,version,checksum])).digest("hex");
  try{
    await vm.writeFiles([{path,content:Buffer.from(JSON.stringify({key,base,write}))}]);
    const command=await vm.runCommand({cmd:"node",args:["--no-warnings","-e",cursorProgram,path,"/study/positions.sqlite"]});
    if(command.exitCode!==0)throw Error("Reading position unavailable");
    return JSON.parse(await command.stdout());
  }finally{
    await vm.runCommand("node",["-e",clean,path]).catch(()=>{});
  }
}
