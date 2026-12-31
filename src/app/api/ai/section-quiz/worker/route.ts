import { timingSafeEqual } from "node:crypto";
import { protocol, pulse, runtimeAvailable } from "@/lib/server/section-quiz-runtime-store";
import { tick } from "@/lib/server/section-quiz-worker";
import { tickAutonomousStudy } from "@/lib/server/autonomous-study-worker";
import { catalogEnabled } from "@/lib/server/autonomous-study-store";
import {v7Requested,v7Local,v7Protocol,pulse7} from "@/lib/server/catalog-v7-store";
import {tick7} from "@/lib/server/catalog-v7-lifecycle";
export const runtime = "nodejs";
export async function POST(request: Request) {
  const secret = Buffer.from(process.env.MARGIN_WORKER_SECRET || "");
  const value = Buffer.from(request.headers.get("x-margin-worker") || "");
  const v7=v7Requested();
  if (!(v7?v7Local():runtimeAvailable()) || request.headers.get("origin") || request.headers.get("cookie") ||
    new URL(request.url).origin !== new URL(process.env.APP_ORIGIN!).origin ||
    request.headers.get("x-margin-protocol") !== (v7?v7Protocol:protocol) ||
    secret.length !== value.length || !timingSafeEqual(secret,value)) return new Response(null,{status:403});
  try {
    if (request.headers.get("x-margin-pulse") === "1") {
      if(v7)pulse7();else pulse();
      return Response.json({active:false});
    }
    if(v7)return request.headers.get("x-margin-study")==="1"?Response.json({active:await tick7()}):new Response(null,{status:403});
    if (request.headers.get("x-margin-study") === "1")
      return Response.json({active:await tickAutonomousStudy(undefined,catalogEnabled())});
    pulse();
    return Response.json({ active: await tick() });
  } catch { return new Response(null,{status:503}); }
}
