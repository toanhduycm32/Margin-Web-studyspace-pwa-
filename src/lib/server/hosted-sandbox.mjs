import {cursorProgram} from "./hosted-position.mjs";
import {join} from "node:path";
import {readFileSync} from "node:fs";
import {randomUUID,createHash} from "node:crypto";
import {gzipSync,gunzipSync} from "node:zlib";
import {Sandbox} from "@vercel/sandbox";
import {Drive} from "@vercel/drives";

// The caller has already checked the session and Drive revision. RPC stays on
// the project control plane. There are no public VM ports or browser tokens.
const probe='fetch("http://127.0.0.1:3147/health").then(r=>process.exit(r.ok?0:2),()=>process.exit(1))';
const send='fetch("http://127.0.0.1:3147/"+process.argv[1],{method:"POST"}).then(r=>process.exit(r.ok?0:2),()=>process.exit(1))';
const clean='for(const p of process.argv.slice(1))require("node:fs").rmSync(p,{force:true})';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const builds=new Map();

async function openStorage(name){
  const drive=await Drive.getOrCreate({name,region:"iad1"});
  return Sandbox.getOrCreate({name,region:drive.region,mounts:{"/study":drive},
    timeout:45*60*1000,resources:{vcpus:1},resume:true});
}

export async function openWorker(name, withProvider=true){
  const vm=await openStorage(name);
  const check=async()=> (await vm.runCommand("node",["-e",probe])).exitCode===0;
  if(!await check()){
    const code=readFileSync(join(process.cwd(),".margin-build","worker.gz"));
    const version=createHash("sha256").update(code).digest("hex");
    const file="/tmp/catalog-"+version+"-"+randomUUID()+".cjs";
    await vm.writeFiles([{path:file,content:gunzipSync(code)}]);
    const env=withProvider?{NVIDIA_API_KEY:process.env.NVIDIA_API_KEY}:{};
    if(withProvider&&!env.NVIDIA_API_KEY)throw Error("Missing provider configuration");
    await vm.runCommand({cmd:"node",args:[file],env,detached:true});
    for(let i=0;i<12;i++){
      await wait(350);
      if(await check())return vm;
    }
    throw Error("Worker failed startup");
  }
  return vm;
}

export async function exchange(vm,input){
  const id=randomUUID(),path="/tmp/margin-"+id;
  try{
    await vm.writeFiles([{path,content:gzipSync(JSON.stringify(input))}]);
    const sent=await vm.runCommand("node",["-e",send,id]);
    if(sent.exitCode!==0)throw Error("Worker unavailable");
    const out=await vm.readFileToBuffer({path:path+".out"});
    if(!out)throw Error("No worker response");
    return JSON.parse(gunzipSync(out).toString());
  }finally{
    await vm.runCommand("node",["-e",clean,path,path+".out"]).catch(()=>{});
  }
}

export async function callWorker(input){
  const name=process.env.VERCEL_ENV==="production"?"margin-catalog-v7":"margin-catalog-preview";
  let entry=builds.get(name);
  if(!entry||Date.now()-entry.at>30000){
    entry={at:Date.now(),vm:openWorker(name)};
    builds.set(name,entry);
  }
  try{return await exchange(await entry.vm,input)}
  catch(e){
    if(entry===builds.get(name))builds.delete(name);
    // Never repeat a command whose result might already have been committed.
    console.error("Margin worker unavailable",e?.name,e?.status??e?.statusCode??"",e?.code??"");
    throw Error("Worker unavailable");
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
