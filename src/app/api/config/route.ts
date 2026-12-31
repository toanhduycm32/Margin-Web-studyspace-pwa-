import { runtimeAvailable, runtimeRequested, healthy, protocol, capability } from "@/lib/server/section-quiz-runtime-store";
import { academicProfile, sectionEnabled } from "@/lib/server/academic-profile";
import { setupMissing } from "@/lib/server/config";
import { aiAccountConcurrency } from "@/lib/server/ai-admission";
import { studyEnabled } from "@/lib/server/autonomous-study-store";

import {v7Requested,v7Local,v7Protocol,ready7} from "@/lib/server/catalog-v7-store";

export async function GET() {
  if(process.env.VERCEL && process.env.MARGIN_HOSTED_CATALOG==="1"){
    return Response.json({missing:setupMissing(),aiWorkers:18,autonomousStudy:true,
      catalogProtocol:v7Protocol,catalogReady:true,hosted:true,worker:"on-demand",
      academicQuiz:true,academicSummary:true,knowledge:true,verifiedSummary:false,boundedQuiz:true},
      {headers:{"Cache-Control":"no-store"}});
  }
  const v7=v7Requested()&&!process.env.VERCEL;
  const ready = v7?ready7():runtimeRequested() && sectionEnabled() && healthy();
  return Response.json({ missing: setupMissing(), aiWorkers: aiAccountConcurrency(), autonomousStudy: v7?v7Local():studyEnabled(),
    ...(v7?{catalogProtocol:v7Protocol,catalogReady:ready}:{}),
    ...(process.env.MARGIN_PRIVATE_STUDY === "1" && process.env.MARGIN_STUDY_SHA256 && sectionEnabled()
      ? {privateStudy:true} : {}),
    ...(!v7&&runtimeAvailable() ? {journal:true}:{}),
    ...(runtimeRequested() ? { worker: ready ? (v7?v7Protocol:protocol) : "unavailable", ...(ready ? {workerCapability:v7?v7Protocol:capability} : {}) } : {}),
    ...(sectionEnabled() ? { sectionQuiz: true } : {}), academicQuiz: !!academicProfile("quiz"), academicSummary: !!academicProfile("summary"),
    knowledge: process.env.MARGIN_KNOWLEDGE === "1", verifiedSummary: process.env.MARGIN_VERIFY_SUMMARY === "1",
    boundedQuiz: process.env.MARGIN_BOUNDED_QUIZ === "1" }, { headers: { "Cache-Control": "no-store" } });
}
