// Private VM entry point. Bind only inside the VM. No port is exposed by Sandbox.
import {createServer} from "node:http";
import {randomBytes} from "node:crypto";
import {readFileSync,writeFileSync,unlinkSync} from "node:fs";
import {gzipSync,gunzipSync} from "node:zlib";
import {dispatchStudy} from "../src/lib/server/catalog-cloud-commands";
import {pulse7,transaction7} from "../src/lib/server/catalog-v7-store";
import {tick7} from "../src/lib/server/catalog-v7-lifecycle";
import {nemotronRequestModel,nemotronResponseModel,nemotronStudyProfile} from "../src/lib/server/nemotron-study-profile";
import {AppError} from "../src/lib/server/errors";

const dir=process.env.MARGIN_DATA_DIR || "/study";
Object.assign(process.env,{
  APP_ORIGIN:"http://localhost:3000",
  MARGIN_STUDY_WORKFLOW:"catalog-v7", MARGIN_STUDY_PROFILE:nemotronStudyProfile,
  MARGIN_LOCAL_SECTION_RESPONSE_MODEL:nemotronResponseModel,MARGIN_CATALOG_RESPONSE_MODEL:nemotronRequestModel,
  MARGIN_STUDY_MODELS:"nemotron",MARGIN_STUDY_EVIDENCE_CONTRACT:"5",
  MARGIN_AUTONOMOUS_STUDY:"1", MARGIN_SECTION_WORKER:"1", MARGIN_SECTION_QUIZ:"1",
  MARGIN_BOUNDED_QUIZ:"1", MARGIN_KNOWLEDGE:"1", MARGIN_ACADEMIC_PROFILE:"1",
  MARGIN_STUDY_V7_DB:dir+"/catalog.sqlite",MARGIN_RUNTIME_DB:dir+"/legacy.sqlite",
  MARGIN_WORKER_SECRET:randomBytes(32).toString("hex"),MARGIN_STUDY_RPM:"40",
  MARGIN_STUDY_CONCURRENCY:"18", AI_DAILY_CALL_LIMIT:process.env.AI_DAILY_CALL_LIMIT || "1000"
});
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
let healthy=false;
const server=createServer((req,res)=>{
  if(!healthy){res.writeHead(503).end();return}
  if(req.url==="/health"){res.end("ok");return}
  if(req.method!=="POST"||!/^\/[a-f0-9-]{36}$/.test(req.url??"")){res.writeHead(404).end();return}
  const path="/tmp/margin-"+req.url!.slice(1);
  let result:unknown;
  try{
    const bytes=readFileSync(path);
    unlinkSync(path);
    const command=JSON.parse(gunzipSync(bytes).toString());
    result={data:dispatchStudy(command)};
  }catch(err){
    result=err instanceof AppError?{status:err.status,error:err.message}:{status:502,error:"Không xử lý được lượt học. Hãy mở lại tiến độ."};
  }
  writeFileSync(path+".out",gzipSync(JSON.stringify(result)),{mode:0o600,flag:"wx"});
  res.end("ok");
});
server.once("error",(error:NodeJS.ErrnoException)=>process.exit(error.code==="EADDRINUSE"?0:1));
server.listen(3147,"127.0.0.1",async()=>{
  pulse7();
  healthy=true;
  let last=Date.now();
  for(;;){
    try{
      if(Date.now()-last>15000){pulse7();last=Date.now();healthy=true}
      const active=transaction7(db=>db.prepare("SELECT 1 FROM study_v7_op WHERE stopped=0 AND finished IS NULL LIMIT 1").get());
      if(!active)await wait(2500);
      else if(!await tick7())await wait(500);
    }catch{
      healthy=false;
      last=0;
      console.warn("Catalog storage or dispatcher paused. Preserving progress.");
      await wait(3000);
    }
  }
});
