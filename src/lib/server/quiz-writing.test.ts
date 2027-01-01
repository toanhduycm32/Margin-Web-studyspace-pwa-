import {it,expect} from "vitest";
import {directPacket,directResult} from "./catalog-v7-direct";
import {authorPlan,releasePlan,type Task} from "./catalog-v7-plan";
import {buildCatalog,digest} from "./catalog-v7-source";
import {learnerStem,repeatedExplanation,technicalNote} from "../shared/quiz-display";
import {watchUrl,outcome} from "../client/quiz-notice";
const c=buildCatalog(["Bài 1: Đo\nNgưỡng nhận là 8.\n"+"m".repeat(15000),
  "Bài 2: Đối chứng\nNgoại lệ khi chưa hiệu chuẩn.\n"+"z".repeat(15000)]
  .map((text,i)=>({page:i+1,text})),{owner:"owner",doc:"synthetic",md5:"0".repeat(32),revision:"1",fingerprint:"a".repeat(64)});
const facts=c.blocks.filter(b=>b.kind==="body").map((b,i)=>({id:"k"+i,group:b.owner,text:b.text.slice(0,35),sources:[b.id]}));
const basis={facts,links:[{facts:["k0","k2"],text:"Ngưỡng",condition:"Cần hiệu chuẩn"}],missing:[]};
function task(lane:Task["lane"]):Task{
  return {lane,revision:0,scope:lane==="Q03"||lane==="Q05"?"":c.regions[0].id,
    evidenceContract:5,id:"task",deps:[],size:1,ids:[lane+"-001"],kind:"quiz",authoring:"og1",quizEdition:"standalone-2"};
}
it.each(["Q01","Q02","Q03","Q04","Q05"] as const)("standalone %s instructions and keys",lane=>{
  const t=task(lane),w=directPacket(c,t,t.scope?{facts:[],links:[],missing:[]}:basis,digest(c));
  expect(w.prompt).toContain("Output Gate og1 · "+lane);
  expect(w.prompt).toContain("Người học không nhìn thấy tài liệu");
  expect(w.prompt).toContain("Chỉ ghi mã P thật trong sources");
  expect(w.prompt).toContain("chính xác hai hoặc ba đúng");
  expect(w.prompt).not.toContain("kèm mã P thật");
  expect(JSON.parse(w.serialized).reasoning_effort).toBe("high");
});
it("standalone nonce can reconstruct old authoring",()=>{
  const plan=releasePlan(c,"quiz");
  expect(plan.quizEdition).toBe("standalone-2");
  expect(digest(plan)).toBe(digest(authorPlan(c,"quiz",undefined,plan.quizEdition)));
  expect(authorPlan(c,"quiz").quizEdition).toBeUndefined();
});
it("standalone reduces unrelated input without losing linked paragraphs",()=>{
  const t=task("Q03");
  const all=directPacket(c,{...t,quizEdition:undefined},basis,digest(c));
  const w=directPacket(c,t,basis,digest(c));
  expect(all.prompt).toContain("kèm mã P thật");
  expect(w.serialized.length).toBeLessThan(all.serialized.length);
  expect(w.map.facts).toEqual(["k0","k2"]);
  expect(w.map.coverage?.omittedLinks).toBe(0);
  expect(directPacket(c,t,{...basis,missing:["x"]},digest(c)).map.facts).toEqual(all.map.facts);
  console.log("Quiz fixture bytes",Buffer.byteLength(all.serialized),Buffer.byteLength(w.serialized));
});
it("standalone restores only a verbatim duplicated field with four explicit flags",()=>{
  expect(()=>directPacket(c,task("Q01"),basis,digest(c))).toThrow("wire-binding");
  const map=directPacket(c,task("Q01"),{facts:[],links:[],missing:[]},digest(c)).map;
  const row={stem:"Đo lúc nào?",id:"Q01-001",explanation:"Lý do",options:[
    ...[true,false,true,false].map((correct,i)=>({text:"Mẫu "+i,correct,sources:["P1"]})),
    'explanation": "Lý do"}']};
  const parse=()=>directResult(map,{items:[row]}).directRows![0];
  expect(parse().recoveredExplanation).toBe(true);
  expect(parse().question.options).toHaveLength(4);
  expect(parse().question.gradable).toBe(true);
  row.options[4]="Một phương án khác";
  expect(parse().question.options).toHaveLength(5);
  expect(repeatedExplanation('explanation": "Khác"}',row.explanation)).toBe(false);
});
it("standalone display keeps the meaning of conditional questions",()=>{
  expect(learnerStem("Dựa trên đoạn trích, khi nào van mở?")).toBe("Khi nào van mở?");
  expect(learnerStem("Dựa trên áp lực đã đo, van nào mở?")).toBe("Dựa trên áp lực đã đo, van nào mở?");
  expect(technicalNote("P12 và P13")).toBe(true);
});
it("standalone alerts only for the pinned finished operation",()=>{
  const w={id:"x",bank:"b",protocol:"v",doc:"a&b",expires:2,last:1};
  const ready={id:"x",bankRevision:"b",protocol:"v",kind:"quiz",state:"ready",finished:1,
    delivery:{assigned:2,visibleAssigned:2,visible:2,gradable:2}};
  expect(watchUrl(w)).toContain("id=a%26b");
  expect(outcome(w,ready)).toBe("ready");
  expect(outcome(w,{...ready,id:"y"})).toBe("ignore");
  expect(outcome(w,{...ready,bankRevision:"old"})).toBe("ignore");
  expect(outcome(w,{...ready,canContinue:true})).toBe("wait");
  expect(outcome(w,{...ready,state:"partial"})).toBe("partial");
  expect(outcome(w,{...ready,state:"stopped"})).toBe("stop");
  expect(outcome(w,{...ready,delivery:{...ready.delivery,gradable:1}})).toBe("partial");
});
