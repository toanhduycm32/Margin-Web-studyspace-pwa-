import {it,expect,vi,afterEach,beforeEach,describe} from "vitest";
import {buildCatalog,digest,validateCatalog,type Catalog} from "./catalog-v7-source";
import {packet,decode,type Basis,type Fact} from "./catalog-v7-wire";
import type {Task} from "./catalog-v7-plan";
import {inputBudget,claim7,intent7,tick7,view7,grade7} from "./catalog-v7-lifecycle";

import {randomUUID} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {nemotronStudyProfile,nemotronResponseModel} from "./nemotron-study-profile";
import {begin7,get7,pulse7,stop7,transaction7,jobs,plan7} from "./catalog-v7-store";
import {authorPlan,sectionParts} from "./catalog-v7-plan";

const identity={owner:"owner",doc:"synthetic",md5:"0".repeat(32),revision:"1",fingerprint:"a".repeat(64)};
const book=(...texts:string[])=>buildCatalog(texts.map((text,i)=>({page:i+1,text})),identity);
const task=(lane:Task["lane"],scope=""):Task=>({lane,scope,id:lane+"-task",deps:[],size:1,revision:0,
  ids:lane.startsWith("Q")?[lane+"-001",lane+"-002"]:[],evidenceContract:5,authoring:"og1",kind:lane==="Summary"?"summary":"quiz"});
const wire=(c:Catalog,t:Task,b:Basis={facts:[],links:[],missing:[]})=>packet(c,t,b,digest(c));
const data=(w:ReturnType<typeof wire>)=>JSON.parse(w.prompt.split("\n").at(-1)!);

it("keeps table columns across a page boundary, never across an unrelated heading",()=>{
  const first="Bài 1: Vật liệu\nBảng 1. Đo mẫu\nLoại mẫu │ Thời gian (s) │ Nhiệt độ (°C)";
  const row="Mẫu A │ 30 │ 25";
  for(const c of [book(first+"\n"+row),book(first,row)]){
    const b=c.blocks.find(b=>b.text===row)!;
    expect(b.kind).toBe("body");
    expect(b.table?.header?.page).toBe(1);
    expect(c.pages[0].slice(b.table?.header?.from,b.table?.header?.to)).toContain("Thời gian (s)");
    expect(b.table).toMatchObject({heads:["Loại mẫu","Thời gian (s)","Nhiệt độ (°C)"],cells:["Mẫu A","30","25"]});
    expect(c.pages[b.page-1].slice(b.from,b.to)).toBe(row);
  }
  const annotated=book(first,row+"\nGhi chú: chỉ dùng khi khô.");
  expect(annotated.blocks.at(-2)?.table?.note?.page).toBe(2);
  expect(book(first,"1. MỤC KHÁC\n"+row).blocks.at(-1)?.table).toBeUndefined();
  expect(book(first,"Mẫu B │ 5").blocks.at(-1)?.kind).toBe("table-unresolved");
  expect(book(first,"Bài 2: Đối chứng\n"+row).blocks.at(-1)?.table).toBeUndefined();
});

const header="Mẫu │ Nồng độ (g/L) │ Nhiệt độ (°C)";
function workbook(edge:string,turn="",top=false){
  return ["Bài 1: Sắc độ\nBảng 1. Đo mẫu\n"+header+"\nĐỏ │ 4 │ 12",
    turn+header+"\nLam │ 7 │ 18\nGhi chú: Đọc sau khi ổn định.\n1. MỤC KHÁC\nXám │ 9 │ 30",
    "Bài 2: Đối chiếu\nHồ sơ đo."].map((body,i)=>{
      const margin=edge||String(i+1);
      return {page:i+1,text:top?margin+"\n"+body:body+"\n"+margin};
    });
}
it.each([["",false],["Quality Workbook",false],["Quality Workbook",true]] as const)(
  "keeps caption, units and note across a qualified edge '%s' (top=%s)",(edge,top)=>{
    const c=buildCatalog(workbook(edge,"",top),identity);
    const rows=c.blocks.filter(b=>b.table);
    expect(rows.map(b=>b.text)).toEqual(["Đỏ │ 4 │ 12","Lam │ 7 │ 18"]);
    for(const [i,row] of rows.entries()){
      const table=row.table!;
      expect(table.header?.page).toBe(i+1);
      expect(table.caption?.page).toBe(1);
      expect(table.note?.page).toBe(2);
      expect(table.heads).toEqual(header.split(" │ "));
      for(const ref of [row,table.caption!,table.header!,table.note!]){
        expect(c.pages[ref.page-1].slice(ref.from,ref.to)).toBe(ref.text);
        expect(c.blocks.find(b=>b.id===ref.id)).toMatchObject(ref);
      }
    }
    expect(c.blocks.find(b=>b.text.startsWith("Xám"))?.table).toBeUndefined();
    const copy=JSON.parse(JSON.stringify(c));
    validateCatalog(copy);
    expect(digest(copy)).toBe(digest(c));
    copy.blocks.find((b:{text:string})=>b.text.startsWith("Lam")).table.header.text="changed";
    expect(()=>validateCatalog(copy)).toThrow("table-source");
  });
it("breaks table scope at content, a manual exclusion, an internal number or a new heading",()=>{
  for(const turn of ["Đo lại sau một ngày.\n","1. MỤC MỚI\n","Bài 2: Vật liệu khác\n"]){
    const c=buildCatalog(workbook("Quality Workbook",turn),identity);
    expect(c.blocks.find(b=>b.text.startsWith("Lam"))?.table).toBeUndefined();
    expect(c.blocks.find(b=>b.text.startsWith("Đỏ"))?.table?.note).toBeUndefined();
  }
  for(const edge of ["","Quality Workbook"]){
    const rows=workbook(edge);
    const c=buildCatalog(rows,identity,[{page:1,line:4,use:"exclude"}]);
    expect(c.blocks.find(b=>b.text.startsWith("Lam"))?.table).toBeUndefined();
  }
  const internal=workbook("Quality Workbook");
  internal[0].text=internal[0].text.replace("\nQuality", "\n123\nQuality");
  expect(buildCatalog(internal,identity).blocks.find(b=>b.text.startsWith("Lam"))?.table).toBeUndefined();
});

// Synthetic B06 contrast. The two source passages stay fixed as unrelated
// cleaning records crowd the same lessons. No exception keyword in "channel".
function crowded(n:number,reverse:boolean,exception:boolean){
  const context=exception?
    ["Ngưỡng nhận mẫu là 8.","Ngoại lệ khi chưa hiệu chuẩn, phải kiểm lại."]:
    ["Mẫu hổ phách lô K đi kênh trái.","Kênh trái ngừng hoạt động, chuyển sang kênh dự phòng."];
  const decision=exception?"Đánh giá lại mẫu sát ngưỡng":"Định tuyến mẫu hổ phách";
  const condition=exception?"Ngoại lệ theo trạng thái hiệu chuẩn":"Lô K trong thời gian bảo trì";
  const pages=context.map((line,i)=>["Bài "+(i+1)+": "+(i?"Quy trình":"Tiếp nhận"),
    line+" "+"Nhật ký vận hành. ".repeat(261)+"Phiếu số K",
    ...Array.from({length:n},(_,j)=>"Bàn "+j+" khu "+i+". "+"Vệ sinh bề mặt trước ca. ".repeat(19))].join("\n"));
  const c=book(...(reverse?pages.reverse():pages));
  const facts:Fact[]=[];
  for(const group of c.regions.filter(r=>!r.level)){
    const side=group.number==="1"?0:1;
    const rows=c.blocks.slice(group.start,group.end).filter(b=>b.kind==="body");
    rows.forEach((row,i)=>facts.push({id:side+"/"+i,group:group.id,
      text:i?"Vệ sinh bàn "+(i-1)+" khu "+side:context[side],sources:[row.id]}));
  }
  const links=[{text:decision,condition,facts:["0/0","1/0"]},...Array.from({length:n},(_,i)=>({
    text:"Vệ sinh bàn "+i,condition:"Điều kiện không dùng bàn "+i+" trước khi vệ sinh",
    facts:["0/"+(i+1),"1/"+(i+1)]}))];
  const basis:Basis={facts,links:reverse?links.reverse():links,missing:[]};
  return {c,basis,decision,context};
}

for(const lane of ["Q03","Q05"] as const)for(const exception of [false,true]){
  it("retains the "+(exception?"calibration exception":"channel fallback")+" through "+lane+" crowding and lesson reversal",()=>{
    for(const [n,reverse] of [[8,false],[280,false],[280,true]] as const){
      const {c,basis,decision,context}=crowded(n,reverse,exception);
      const w=wire(c,task(lane),basis),d=data(w);
      const link=d.links.find((l:string[])=>l[0]===decision);
      expect(inputBudget(w.serialized).reason).toBeUndefined();
      expect(Buffer.byteLength(w.serialized)).toBeLessThanOrEqual(188272);
      expect(d.omittedFacts).toBe(basis.facts.length-d.facts.length);
      expect(d.omittedLinks).toBe(basis.links.length-d.links.length);
      expect(w.map.coverage).toMatchObject({omittedFacts:d.omittedFacts,omittedLinks:d.omittedLinks});
      expect(d.omittedLinks>0).toBe(n===280);
      expect(d.omittedFacts>0).toBe(n===280);
      const visible=new Set(w.map.facts);
      expect(d.omittedLinks).toBe(basis.links.filter(l=>l.facts.some(id=>!visible.has(id))).length);
      const intact=d.links.every((l:[string,string,string[]])=>l[2].every(alias=>
        d.facts[Number(alias.slice(1))-1]?.[0]===alias));
      expect(intact).toBe(true);
      expect(link?.[2]).toHaveLength(2);
      const refs=link[2].map((f:string,i:number)=>{
        const index=Number(f.slice(1))-1,row=d.facts[index];
        expect(w.map.facts[index]).toBe(i+"/0");
        expect(row[0]).toBe(f);
        expect(row[2]).toBe(context[i]);
        const alias=row[3][0],address=Number(alias.slice(1))-1;
        expect(d.passages[address][0]).toBe(alias);
        expect(d.passages[address][3].startsWith(context[i])).toBe(true);
        expect(w.map.addresses[address]).toBe(basis.facts.find(x=>x.id===i+"/0")!.sources[0]);
        return alias;
      });
      const result=decode(c,w.map,JSON.stringify({items:[{id:w.map.task.ids[0],stem:decision,
        options:[{text:"Đối chiếu",correct:true,sources:refs}]}]}));
      expect(result.directRows?.[0].question.options[0].sources).toEqual(
        ["0/0","1/0"].map(id=>basis.facts.find(f=>f.id===id)!.sources[0]));
    }
  });
}

it("keeps a repeated physical column header through a third page and validates saved layouts without rewriting",()=>{
  const c=book("Bài 1: Đo\nBảng 1. Đo mẫu\nQuality Workbook",...["Đỏ","Lam","Tím"].map((name,i)=>
    header+"\n"+name+" │ 7 │ 18"+(i===2?"\nGhi chú: Áp dụng chung.":"")+"\nQuality Workbook"));
  const rows=c.blocks.filter(b=>b.table);
  expect(rows.map(b=>b.table?.header?.page)).toEqual([2,3,4]);
  expect(rows.map(b=>b.table?.note?.page)).toEqual([4,4,4]);
  expect(c.blocks.filter(b=>b.text==="Quality Workbook").map(b=>b.kind)).toEqual(["excluded","excluded","excluded","excluded"]);
  const legacy=structuredClone(c);
  for(const b of legacy.blocks)if(b.table)b.table={heads:b.table.heads,cells:b.table.cells};
  const before=digest(legacy);
  validateCatalog(legacy);
  expect(digest(legacy)).toBe(before);
});

it("does not join through a non-repeated margin or a user-excluded sentence",()=>{
  const single=workbook("Quality Workbook");
  single[0].text=single[0].text.replace("Quality Workbook","Chuyển sang phép đo khác.");
  const edited=workbook("Quality Workbook","Đã hết bảng.\n");
  for(const c of [buildCatalog(single,identity),buildCatalog(edited,identity,[{page:2,line:0,use:"exclude"}])]){
    expect(c.blocks.find(b=>b.text.startsWith("Lam"))?.table).toBeUndefined();
    expect(c.blocks.find(b=>b.text.startsWith("Đỏ"))?.table?.note).toBeUndefined();
  }
});

it("does not invent a missing premise or split a link to fit an oversized passage",()=>{
  const {c,basis,decision}=crowded(8,false,false);
  const absent={...basis,facts:basis.facts.filter(f=>f.id!=="1/0")};
  expect(data(wire(c,task("Q03"),absent)).links.some((l:string[])=>l[0]===decision)).toBe(false);
  const huge=book(...c.pages.map(s=>s.replace("Mẫu hổ phách", "m".repeat(190000)+"Mẫu hổ phách")));
  const remapped={...basis,facts:basis.facts.map(f=>({...f,sources:f.sources.map(id=>
    huge.blocks[c.blocks.findIndex(b=>b.id===id)].id)}))};
  const w=wire(huge,task("Q05"),remapped);
  expect(w.map.facts).not.toContain("0/0");
  expect(data(w).links.some((l:string[])=>l[0]===decision)).toBe(false);
  expect(w.map.coverage?.omittedLinks).toBe(1);
  expect(inputBudget(w.serialized).reason).toBeUndefined();
});

it("keeps a distinct relation among renamed templates with shuffled facts and no exception cue",()=>{
  const {c,basis,decision}=crowded(280,true,false);
  for(const [i,l] of basis.links.entries())if(l.text!==decision){
    const label=String.fromCharCode(97+Math.floor(i/26),97+i%26);
    l.condition=(i%2?"Điều kiện sử dụng":"Không sử dụng")+" bàn "+label+" trước khi vệ sinh";
  }
  basis.facts.reverse();
  const w=wire(c,task("Q03"),basis),d=data(w);
  expect(d.links.some((l:string[])=>l[0]===decision)).toBe(true);
  expect(w.map.facts).toEqual(expect.arrayContaining(["0/0","1/0"]));
  expect(d.omittedLinks).toBeGreaterThan(0);
  expect(digest(wire(c,task("Q03"),basis).map)).toBe(digest(w.map));
});

function evidence(c:Catalog):Basis{
  const facts:Fact[]=c.blocks.filter(b=>b.kind==="body").map((b,i)=>({
    id:"k"+i,text:b.text.slice(0,35),group:b.owner,sources:[b.id]}));
  return {facts,links:[{facts:["k0","k2"],text:"Áp dụng cho mẫu A",condition:"Loại nếu chưa hiệu chuẩn"}],missing:[]};
}
it("retains the linked exception in a large packet with no orphaned F or P",()=>{
  const c=book("Bài 1: Đo\nNgưỡng nhận là 8.\n"+ "m".repeat(115000),
    "Bài 2: Đối chứng\nNgoại lệ khi chưa hiệu chuẩn.\n"+"z".repeat(110000)+"\nQuy định bổ sung.");
  const w=wire(c,task("Q03"),evidence(c)),d=data(w);
  expect(inputBudget(w.serialized).reason).toBeUndefined();
  expect(w.map.facts).toContain("k2");
  expect(d.passages.some((row:string[])=>row[3].includes("Ngoại lệ"))).toBe(true);
  for(const row of d.facts){
    expect(row[3].length).toBeGreaterThan(0);
    for(const alias of row[3])expect(d.passages.some((p:string[])=>p[0]===alias)).toBe(true);
  }
});

it.each(["Q01","Q02","Q03","Q04","Q05"] as const)("binds a same-call gate to every %s ID",lane=>{
  const c=book("Bài 1: Số đo\nĐặt ngưỡng nhận ở 8.\nĐiều kiện thử.","Bài 2: Chuẩn\nKhông nhận mẫu thiếu chuẩn.");
  const cross=lane==="Q03"||lane==="Q05";
  const t=task(lane,cross?"":c.regions[0].id);
  const w=wire(c,t,cross?evidence(c):undefined);
  expect(w.prompt).toContain("Output Gate og1 · "+lane);
  expect(w.prompt).toContain("Bốn lựa chọn");
  expect(data(w).ids).toEqual(t.ids);
  expect(JSON.parse(w.serialized)).toMatchObject({reasoning_effort:"high"});
  expect(w.hash).toBe(digest([w.map,w.serialized]));
  const legacy={...t};
  delete legacy.kind;delete legacy.authoring;
  expect(wire(c,legacy,cross?evidence(c):undefined).prompt).not.toContain("Output Gate og1");
  const changed=structuredClone(w.map);
  changed.addresses.pop();
  expect(()=>decode(c,changed,"{}")).toThrow("wire-binding");
});

it("pins the exception after reordering lessons and exposes excluded fact count",()=>{
  const c=book("Bài 2: Chuẩn\nNgoại lệ khi chưa hiệu chuẩn.\n"+"z".repeat(195000),
    "Bài 1: Mẫu\nNgưỡng nhận là 8.\nĐơn vị quy ước.");
  const w=wire(c,task("Q05"),evidence(c));
  expect(w.map.coverage?.omittedFacts).toBe(1);
  expect(w.map.facts).toEqual(["k0","k2","k3"]);
  expect(data(w).links).toHaveLength(1);
  expect(inputBudget(w.serialized).reason).toBeUndefined();
  const b=evidence(c);
  b.facts[0].sources[0]=b.facts[2].sources[0];
  expect(()=>wire(c,task("Q05"),b)).toThrow("wire-binding");
});

it("keeps read ranges, used, disputed and uncovered addresses distinct for og1 and section children",()=>{
  const c=book("Bài 1: Mẫu\n1. ĐIỀU KIỆN\nMẫu phải được hiệu chuẩn.\nKhông dùng mẫu hỏng.\n2. ĐO\nNgưỡng nhận là 8.");
  const t=task("D03",c.regions[0].id),w=wire(c,t);
  const children=sectionParts(c,t);
  expect(children.length).toBeGreaterThan(1);
  for(const child of children)expect(wire(c,child).map.task).toMatchObject({kind:"quiz",authoring:"og1"});
  const facts=[{text:"Ý thứ nhất",sources:[1]},{text:"Ý thứ hai",sources:[2]},{text:"Ngoài phạm vi",sources:[99]}];
  const ctx=decode(c,w.map,JSON.stringify({facts,read:[[1,2]],gaps:[2]})).context!;
  const [a,b,d]=w.map.addresses;
  expect(ctx).toMatchObject({used:[a,b],read:[a,b],disputed:[b],gaps:[d]});
  expect(ctx.facts).toHaveLength(2);
  const partial=decode(c,w.map,JSON.stringify({facts}).slice(0,-2)+',{"text":"tail',true);
  expect(partial.context?.facts).toHaveLength(2);
  expect(partial.partial).toBe(true);
});

it("preserves complete links, summaries and author rows across a cut or ambiguous key",()=>{
  const c=book("Bài 1: Số đo\nĐặt ngưỡng nhận ở 8.\nĐiều kiện thử.","Bài 2: Chuẩn\nKhông nhận mẫu thiếu chuẩn.");
  const b=evidence(c),d04=wire(c,task("D04"),b);
  const link={text:"Kết hợp",condition:"Cần chuẩn",facts:["F1","F3"]};
  const decoded=decode(c,d04.map,JSON.stringify({links:[link]}).slice(0,-2)+',{"text":',true);
  expect(decoded.context?.links[0].facts).toEqual(["k0","k2"]);
  const summary=wire(c,{...task("Summary"),compactBook:true},b);
  expect(decode(c,summary.map,'{"parts":[{"text":"Đã lưu","sources":["P1"]},{"text":',true).summary)
    .toEqual([{text:"Đã lưu",sources:[summary.map.addresses[0]]}]);
  const q=wire(c,task("Q03"),b);
  const result=decode(c,q.map,'{"metadata":{"items":[]},"items":[{"stem":"A","options":[{"text":"A1","correct":true,"correct":false}]},{"stem":"B"},{"stem":"tail',true);
  expect(result.directRows?.map(row=>[row.question.stem,row.question.gradable])).toEqual([["A",false],["B",false]]);
});

function mixed(id:string){
  const a={id,stem:"A",options:[{text:"đúng",correct:true}]};
  const b={id:"unknown",stem:"B",options:[{text:"?",correct:"unknown"}]};
  const rows=[a,null,'[escaped "] , {',false,-1.25e+3,[{stem:"nested"}],b];
  return JSON.stringify({metadata:{items:[a]},items:rows}).slice(0,-2)+',{"stem":"tail';
}

it("keeps og1 positions across scalars, nested arrays, repeated root fields and an unfinished tail",()=>{
  const c=book("Bài 1: Số đo\nĐặt ngưỡng nhận ở 8.\nĐiều kiện thử.","Bài 2: Chuẩn\nKhông nhận mẫu thiếu chuẩn.");
  const q=wire(c,task("Q03"),evidence(c)),id=q.map.task.ids[0];
  const rows=(raw:string)=>decode(c,q.map,raw).directRows?.map(r=>
    [r.ordinal,r.assignedId,r.question.stem,r.question.gradable]);
  expect(rows(mixed(id))).toEqual([[1,id,"A",true],[7,null,"B",false]]);
  const ambiguous='{"id":"x","id":"y","stem":"C","options":[{"text":"x","correct":true}]}';
  const a='{"stem":"A"}',meta='{"items":[{"stem":"nested"}]}';
  const prefix='{"items":['+a+'], "meta":'+meta+',"other":['+a+'],"it\\u0065ms":['+ambiguous;
  for(const tail of [']}',',{"stem":'])expect(rows(prefix+tail)).toEqual([[1,null,"A",false],[2,null,"C",false]]);
  expect(()=>rows('{"meta":'+meta+',"other":['+a+'], "items":[[{"stem":"nested"}],{"stem":"cut"')).toThrow();
});

describe("SQLite author receipts",()=>{
const now=Date.UTC(2026,11,31,12);
let dir:string;
beforeEach(()=>{
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(now);
  dir=mkdtempSync(join(tmpdir(),"margin-og-"));
  for(const [k,v] of Object.entries({APP_ORIGIN:"http://localhost:3333",VERCEL:"",NVIDIA_API_KEY:"test",
    SESSION_SECRET:Buffer.alloc(32,3).toString("base64"),MARGIN_SECTION_WORKER:"1",MARGIN_SECTION_QUIZ:"1",
    MARGIN_BOUNDED_QUIZ:"1",MARGIN_KNOWLEDGE:"1",MARGIN_LOCAL_LONG_RUNNING:"1",MARGIN_ACADEMIC_PROFILE:"1",
    MARGIN_AUTONOMOUS_STUDY:"1",MARGIN_WORKER_SECRET:"x".repeat(40),MARGIN_RUNTIME_DB:join(dir,"old.sqlite"),
    MARGIN_STUDY_V7_DB:join(dir,"new.sqlite"),MARGIN_STUDY_WORKFLOW:"catalog-v7",MARGIN_STUDY_MODELS:"nemotron",
    MARGIN_STUDY_PROFILE:nemotronStudyProfile,MARGIN_LOCAL_SECTION_RESPONSE_MODEL:nemotronResponseModel,
    MARGIN_CATALOG_RESPONSE_MODEL:"",MARGIN_STUDY_EVIDENCE_CONTRACT:"5",MARGIN_STUDY_RPM:"40",MARGIN_STUDY_CONCURRENCY:"18"}))vi.stubEnv(k,v);
  vi.stubGlobal("fetch",vi.fn(async()=>{throw Error("no network")}));
  pulse7();
});
afterEach(()=>{
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if(dir)rmSync(dir,{recursive:true,force:true});
});

it("v4 admits only the exact D03 template and holds an empty length receipt once",async()=>{
  const c=book("Bài 1: Nguồn\nĐiều kiện đủ để thực hiện phép thử.");
  const op=begin7(c,"quiz",randomUUID(),now);
  const posted:string[]=[];
  vi.stubGlobal("fetch",async(_url:unknown,init:RequestInit)=>{
    posted.push(String(init.body));
    return Response.json({model:nemotronResponseModel,choices:[{finish_reason:"length",message:{content:""}}],
      usage:{prompt_tokens:11517,completion_tokens:131072}});
  });
  transaction7(db=>db.prepare("UPDATE study_v7_task SET ready=? WHERE lane!='D03'").run(now+9000));
  expect(await tick7()).toBe(true);
  await vi.waitFor(()=>expect(transaction7(db=>db.prepare("SELECT count(*) n FROM study_v7_transport_close").get()?.n)).toBe(1));
  transaction7(db=>{
    const j=jobs(db,op).find(x=>x.lane==="D03")!;
    expect(j).toMatchObject({state:"held",tries:1,issue:"unreadable-author-output"});
    const t=JSON.parse(j.spec);
    expect(t.quizEdition).toBe("standalone-4");
    expect(posted).toHaveLength(1);
    const r=db.prepare("SELECT payload,raw,projected FROM study_v7_wire JOIN study_v7_receipt USING(token) JOIN study_v7_delivery USING(token)").get();
    expect(r).toMatchObject({payload:posted[0],raw:"",projected:1});
    const value=JSON.parse(posted[0]);
    expect(value).toMatchObject({max_tokens:49152,reasoning_effort:"high"});
    expect(inputBudget(posted[0]).reason).toBe("unsupported-template");
    expect(inputBudget(posted[0],t).reason).toBeUndefined();
    const multi=book("Bài 1: Mẫu\n1. ĐIỀU KIỆN\nMẫu phải được hiệu chuẩn.\nKhông dùng mẫu hỏng.\n2. ĐO\nNgưỡng nhận là 8.");
    const children=sectionParts(multi,{...t,scope:multi.regions[0].id});
    expect(children.length).toBeGreaterThan(1);
    for(const child of children){
      const w=wire(multi,child);
      expect(JSON.parse(w.serialized).max_tokens).toBe(49152);
      expect(inputBudget(w.serialized,child).reason).toBeUndefined();
    }
    expect(inputBudget(posted[0],{...t,lane:"D04"}).reason).toBe("unsupported-template");
    const size=188272-Buffer.byteLength(posted[0]);
    value.messages[1].content+="x".repeat(size);
    expect(inputBudget(JSON.stringify(value),t).reason).toBeUndefined();
    value.messages[1].content+="x";
    expect(inputBudget(JSON.stringify(value),t).reason).toBe("input-overflow");
    value.max_tokens=49153;
    expect(inputBudget(JSON.stringify(value),t).reason).toBe("unsupported-template");
    delete value.max_tokens;
    expect(inputBudget(JSON.stringify(value),t).reason).toBe("unsupported-template");
    expect(jobs(db,op).filter(x=>x.lane==="D03")).toHaveLength(1);
  });
  expect(await tick7()).toBe(false);
  expect(posted).toHaveLength(1);
});


it.each(["intact","changed","single","few","empty","invalid","metadata","metadata-changed"])("v4 pins decisions across batches and checks the map again at restart, %s",async mode=>{
  const changed=mode.endsWith("changed"),metadata=mode.startsWith("metadata");
  const clerk="Tên thư ký chỉ ghi ở sổ bàn giao.";
  const c=buildCatalog([1,2,3].map(page=>({page,text:"Bài "+page+": Bàn giao "+page+"\n"+
    (metadata&&page>1?"Nhiệt độ nhóm "+page+" "+"x".repeat(36000)+(page===2?"\n"+clerk+"y".repeat(122000):""):
      Array.from({length:12},(_,i)=>"Quy tắc giao mẫu nhóm "+page+" cho điều kiện "+i+".").join("\n"))})),identity,[],true);
  const nonce=randomUUID(),op=begin7(c,"quiz",nonce,now);
  expect(begin7(c,"quiz",nonce,now)).toBe(op);
  const stage=(token:string,raw:string)=>transaction7(db=>{
    const meta={status:200,finish:"stop",input:100,output:50};
    db.prepare("INSERT INTO study_v7_receipt VALUES(?,?,?,?,?)").run(token,raw,digest([raw,meta]),now,0);
    db.prepare("INSERT INTO study_v7_delivery VALUES(?,?,?,?,0)").run(token,op,JSON.stringify({meta}),now);
    db.prepare("UPDATE study_v7_control SET cooldown=?").run(now+60000);
  });
  const map=transaction7(db=>{
    const reads=jobs(db,op).filter(j=>j.lane==="D03");
    expect(reads).toHaveLength(3);
    const local=jobs(db,op).filter(j=>["Q01","Q02","Q04"].includes(j.lane));
    expect(new Set(local.map(j=>j.lane)).size).toBe(3);
    expect(local.every(j=>j.state==="ready")).toBe(true);
    db.prepare("UPDATE study_v7_task SET ready=? WHERE state='ready'").run(now+90000);
    for(const [i,j] of reads.entries()){
      if(!i){
        db.prepare("UPDATE study_v7_task SET state='held',issue='unreadable-author-output' WHERE id=?").run(j.id);
        continue;
      }
      const t=JSON.parse(j.spec) as Task;
      const w=wire(c,t);
      const output=decode(c,w.map,JSON.stringify({facts:w.map.addresses.map((_,k)=>({text:metadata&&i===1&&k===1?clerk:"Tiền đề "+i+"-"+k,sources:[k+1]})),
        read:[[1,w.map.addresses.length]],gaps:[]}));
      db.prepare("UPDATE study_v7_task SET state='done',output=? WHERE id=?").run(JSON.stringify(output),j.id);
    }
    const claim=claim7(db,now)!;
    expect(claim.job.lane).toBe("D04");
    expect(claim.packet.map.basis.missing).toContain(reads[0].id);
    expect(JSON.parse(claim.packet.serialized).max_tokens).toBeUndefined();
    expect(intent7(db,claim,now)).toBeUndefined();
    expect(claim7(db,now)).toBeUndefined();
    expect(jobs(db,op).filter(j=>j.lane==="Q03"||j.lane==="Q05").every(j=>j.state==="waiting")).toBe(true);
    return claim;
  });
  const facts=map.packet.map.basis.facts;
  const groups=[...Map.groupBy(facts,f=>f.group).values()];
  const aliases=groups.map(group=>group.map(f=>"F"+(map.packet.map.facts.indexOf(f.id)+1)));
  const links=aliases[0].flatMap(a=>aliases[1].map(b=>({facts:[a,b],text:"Quyết định "+a+" "+b,condition:"Cần cả hai"})));
  if(mode==="single"||metadata)links.splice(1);
  if(mode==="few")links.splice(3);
  if(mode==="empty")links.splice(0);
  if(mode==="invalid")links.splice(0,links.length,{...links[0],facts:aliases[0].slice(0,2)});
  stage(map.token,JSON.stringify({links,missing:[]}));
  expect(await tick7()).toBe(false);
  if(mode==="empty"||mode==="invalid"){
    transaction7(db=>{
      const held=view7(db,get7(db,op)).heldIds;
      expect(held.length).toBeGreaterThan(16);
      for(const slot of held){
        expect(slot.reason).toContain("decision-unavailable");
        expect(slot.reason).toContain(slot.id);
      }
      expect(db.prepare("SELECT count(*) n FROM study_v7_attempt").get()?.n).toBe(1);
    });
    return;
  }
  const claim=transaction7(db=>{
    const cross=jobs(db,op).filter(j=>j.lane==="Q03"||j.lane==="Q05");
    expect(new Set(cross.map(j=>j.lane))).toEqual(new Set(["Q03","Q05"]));
    const seen=new Map<string,number>();
    let total=0;
    for(const j of cross){
      expect(j.state).toBe("ready");
      const saved=JSON.parse(j.basis!),t=JSON.parse(j.spec) as Task;
      expect(saved.reserved).toHaveLength(total);
      const w=wire(c,t,saved);
      const sent=JSON.parse(JSON.parse(w.serialized).messages[1].content.split("\n").at(-1));
      expect(sent.decisions.map((d:{id:string})=>d.id)).toEqual(t.ids);
      if(metadata){
        expect(sent.omittedAdjacent).toBe(1);
        expect(sent.adjacentNotes).toEqual([{ids:t.ids,note:clerk,citable:false}]);
        expect(sent.passages).toHaveLength(2);
        expect(Buffer.byteLength(w.serialized)).toBeLessThanOrEqual(188272);
      }
      const batch=new Set<string>();
      for(const d of sent.decisions){
        expect(d.decision).toBe(saved.focus[d.id].text);
        expect(new Set(d.evidence.map((e:{lesson:string})=>e.lesson)).size).toBe(2);
        batch.add(d.decision);
        seen.set(d.decision,(seen.get(d.decision)??0)+1);
        total++;
      }
      expect(batch.size).toBe(Math.min(t.ids.length,links.length));
    }
    expect(total).toBeGreaterThan(16);
    expect(seen.size).toBe(Math.min(total,links.length));
    expect(Math.max(...seen.values())-Math.min(...seen.values())).toBeLessThanOrEqual(1);
    db.prepare("UPDATE study_v7_control SET cooldown=0").run();
    const claim=claim7(db,now)!;
    expect(claim.job.lane).toMatch(/^Q0[35]$/);
    expect(intent7(db,claim,now)).toBeUndefined();
    if(metadata)expect(view7(db,get7(db,op)).delivery?.limitedPackets).toBe(1);
    return claim;
  });
  const id=claim.packet.map.task.ids[0];
  const options=[true,true,false,false].map((correct,i)=>({correct,text:"Phương án "+i,sources:["P1"],rationale:i?"Gốc":"   "}));
  const raw=JSON.stringify({items:[{id,stem:"Quyết định nào?",options},{id:"extra",stem:"Thiếu khóa?",options:[{text:"?",rationale:"  "}]}]});
  stage(claim.token,raw);
  if(changed)transaction7(db=>db.prepare("UPDATE study_v7_task SET output=json_set(output,'$.context.links[0].condition','khác') WHERE lane='D04'").run());
  expect(await tick7()).toBe(false);
  expect(await tick7()).toBe(false);
  transaction7(db=>{
    const saved=get7(db,op);
    const receipt=db.prepare("SELECT raw,projected,payload FROM study_v7_delivery JOIN study_v7_receipt USING(token) JOIN study_v7_wire USING(token) WHERE token=?").get(claim.token);
    expect(receipt).toMatchObject({raw,projected:changed?-1:1,payload:claim.packet.serialized});
    if(changed){
      expect(jobs(db,op).find(j=>j.token===claim.token)?.issue).toBe("projection-unverified");
      expect(db.prepare("SELECT count(*) n FROM study_v7_direct_card").get()?.n).toBe(0);
    }else{
      const grade=grade7(db,saved,id,randomUUID(),[id+"-O2",id+"-O1"],saved.plan);
      expect(grade.score).toBe(1);
      expect(grade.reviews[0]).toMatchObject({id:id+"-O1",rationale:""});
      expect(view7(db,saved)).toMatchObject({questions:expect.arrayContaining([expect.objectContaining({gradable:false,rationales:[]})])});
    }
  });
  expect(fetch).not.toHaveBeenCalled();
});


it.each(["absent","standalone-2","standalone-3"] as const)("v4 reopens the %s nonce unchanged",edition=>{
  const c=book("Bài 1: Ví dụ\nMốc xác nhận nằm ở biên bên phải.");
  const nonce=randomUUID(),op=begin7(c,"quiz",nonce,now);
  const plan=authorPlan(c,"quiz",undefined,edition==="absent"?undefined:edition),hash=digest(plan);
  transaction7(db=>{
    db.prepare("INSERT INTO study_v7_plan VALUES(?,?,NULL,?)").run(op,hash,JSON.stringify(plan));
    db.prepare("UPDATE study_v7_op SET plan=? WHERE id=?").run(hash,op);
    for(const t of plan.tasks)db.prepare("UPDATE study_v7_task SET spec=?,plan=? WHERE id=?").run(JSON.stringify(t),hash,t.id);
  });
  expect(begin7(c,"quiz",nonce,now)).toBe(op);
  transaction7(db=>{
    expect(get7(db,op).plan).toBe(hash);
    const mixed=structuredClone(plan);
    mixed.tasks[0].quizEdition="standalone-4";
    const wrong=digest(mixed);
    db.prepare("INSERT INTO study_v7_plan VALUES(?,?,NULL,?)").run(op,wrong,JSON.stringify(mixed));
    expect(()=>plan7(db,op,wrong)).toThrow();
    expect(db.prepare("SELECT count(*) n FROM study_v7_op").get()?.n).toBe(1);
    expect(db.prepare("SELECT count(*) n FROM study_v7_attempt").get()?.n).toBe(0);
  });
});


it("v4 reopens a truncated D03 receipt and warns only for capacity omissions",async()=>{
  const c=book("Bài 1: Đơn vị\nMáy chỉ đọc sau khi cài đơn vị.\nPhiếu phải có ngày nhận.");
  const op=begin7(c,"quiz",randomUUID(),now);
  transaction7(db=>{
    db.prepare("UPDATE study_v7_task SET ready=? WHERE lane!='D03'").run(now+9000);
    const claim=claim7(db,now)!;
    expect(claim.job.lane).toBe("D03");
    expect(intent7(db,claim,now)).toBeUndefined();
    const raw=JSON.stringify({facts:[{text:"Máy phải cài đơn vị.",sources:[1]}],read:[[1,1]],gaps:[]});
    const meta={status:200,finish:"length",output:49152};
    db.prepare("INSERT INTO study_v7_receipt VALUES(?,?,?,?,0)").run(claim.token,raw,digest([raw,meta]),now);
    db.prepare("INSERT INTO study_v7_delivery VALUES(?,?,?,?,0)").run(claim.token,op,JSON.stringify({meta,kind:"truncated"}),now);
    db.prepare("UPDATE study_v7_control SET cooldown=?").run(now+60000);
  });
  expect(await tick7()).toBe(false);
  expect(await tick7()).toBe(false);
  transaction7(db=>{
    const saved=get7(db,op),rows=jobs(db,op);
    const task=rows.find(j=>j.lane==="D03")!;
    expect(task).toMatchObject({state:"done",issue:"truncated",tries:1});
    const ctx=JSON.parse(task.output!).context;
    expect(ctx.facts).toHaveLength(1);
    expect(ctx.gaps.length).toBeGreaterThan(0);
    expect(rows.find(j=>j.lane==="D04")?.state).toBe("ready");
    expect(db.prepare("SELECT count(*) n FROM study_v7_attempt").get()?.n).toBe(1);
    // Isolate the Journal reader with synthetic intent records.
    const log=(omittedLinks:number)=>db.prepare("INSERT INTO study_v7_event(op,at,kind,detail) VALUES(?,?,'intent',?)")
      .run(op,now,JSON.stringify({lane:"Q03",coverage:{omittedFacts:0,omittedLinks,excludedLinks:1}}));
    log(1);
    expect(view7(db,saved).delivery?.limitedPackets).toBe(0);
    log(2);
    expect(view7(db,saved).delivery?.limitedPackets).toBe(1);
  });
  expect(fetch).not.toHaveBeenCalled();
});

function capture(late=false,rawFor?:(id:string)=>string){
  const c=book("Bài 1: Thử nghiệm\n"+Array.from({length:10},(_,i)=>"Điều kiện thử nghiệm số "+i+".").join("\n"));
  const op=begin7(c,"quiz",randomUUID(),now);
  const result=transaction7(db=>{
    db.prepare("UPDATE study_v7_task SET ready=? WHERE lane='D03'").run(now+9000);
    const claim=claim7(db,now)!;
    expect(intent7(db,claim,now)).toBeUndefined();
    const id=claim.packet.map.task.ids[0];
    expect(id).toBeTruthy();
    const item={id,stem:"A",options:[true,true,false,false].map((correct,i)=>({
      text:"Lựa chọn "+i,correct,sources:["P1"]}))};
    const variant={...item,stem:"B",options:item.options.map(o=>({...o,correct:!o.correct}))};
    const raw=rawFor?.(id)??JSON.stringify({items:[item,item,variant,{id:"extra",stem:"C",options:[{text:"?",sources:["P999"]}]}]});
    const meta={status:200,firstContentMs:12,input:100,output:200};
    if(late)stop7(db,get7(db,op));
    db.prepare("INSERT INTO study_v7_receipt VALUES(?,?,?,?,?)")
      .run(claim.token,raw,digest([raw,meta]),now,Number(late));
    db.prepare("INSERT INTO study_v7_delivery VALUES(?,?,?,?,?)")
      .run(claim.token,op,JSON.stringify({meta}),now,late?-1:0);
    db.prepare("UPDATE study_v7_control SET cooldown=?").run(now+60000);
    return {id,token:claim.token,raw};
  });
  return {op,...result};
}
it("projects both readable og1 cards once from the original mixed receipt",async()=>{
  const {op,id,token,raw}=capture(false,mixed);
  expect(await tick7()).toBe(false);
  expect(await tick7()).toBe(false);
  transaction7(db=>{
    const saved=get7(db,op);
    expect(db.prepare("SELECT raw,projected FROM study_v7_receipt JOIN study_v7_delivery USING(token) WHERE token=?").get(token))
      .toMatchObject({raw,projected:1});
    expect(view7(db,saved)).toMatchObject({questions:[{stem:"A",gradable:true},{stem:"B",gradable:false,extra:true}]});
    expect(view7(db,saved,true)).toMatchObject({cards:[
      {slot:id,occurrence:{token,ordinal:1}},{slot:null,occurrence:{token,ordinal:7}}]});
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("projects repeated root arrays under one receipt without taking the nested decoy",async()=>{
  const {op,token}=capture(false,id=>{
    const first=JSON.stringify({id,stem:"A"});
    const second='{"id":"extra","stem":"B","options":[{"text":"x","correct":false,"correct":true}]}';
    return '{"items":['+first+'],"metadata":{"items":['+first+']},"items":['+second+']}';
  });
  expect(await tick7()).toBe(false);
  transaction7(db=>{
    const saved=get7(db,op);
    expect(view7(db,saved)).toMatchObject({questions:[{stem:"A"},{stem:"B",gradable:false}]});
    expect(view7(db,saved,true)).toMatchObject({cards:[
      {occurrence:{token,ordinal:1}},{occurrence:{token,ordinal:2}}]});
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("retains identical occurrences and distinct keys through stop, restart and scoring",async()=>{
  const {op,id,token,raw}=capture();
  expect(await tick7()).toBe(false);
  expect(await tick7()).toBe(false);
  transaction7(db=>stop7(db,get7(db,op)));
  transaction7(db=>{
    const saved=get7(db,op);
    expect(db.prepare("SELECT raw FROM study_v7_receipt WHERE token=?").get(token)?.raw).toBe(raw);
    const view=view7(db,saved);
    if(!("questions" in view))throw Error("no questions");
    expect(view.delivery).toMatchObject({saved:4,visibleAssigned:1,gradable:3,extra:1});
    expect(view.questions.map(q=>q.stem)).toEqual(["A","A","B","C"]);
    expect(new Set(view.questions.map(q=>q.id)).size).toBe(4);
    for(const [i,q] of view.questions.entries()){
      const choices=(i===2?[3,4]:[1,2]).map(n=>id+"-O"+n);
      const nonce=randomUUID();
      const grade=()=>grade7(db,saved,q.id,nonce,choices,saved.plan);
      if(i===3)expect(grade).toThrow();
      else {expect(grade().score).toBe(1);expect(grade().score).toBe(1)}
    }
    expect(db.prepare("SELECT count(*) n FROM study_v7_practice").get()?.n).toBe(3);
    const journal=view7(db,saved,true);
    expect(journal).toMatchObject({cards:expect.arrayContaining([expect.objectContaining({slot:id,occurrence:{token,ordinal:2}})])});
    expect(JSON.stringify(journal)).not.toContain("Lựa chọn 0");
  });
  expect(fetch).not.toHaveBeenCalled();
});
it("commits the posted wire and captured raw before projecting a cut batch once",async()=>{
  const c=book("Bài 1: Thử nghiệm\n"+Array.from({length:10},(_,i)=>"Điều kiện thử nghiệm số "+i+".").join("\n"));
  const op=begin7(c,"quiz",randomUUID(),now);
  transaction7(db=>db.prepare("UPDATE study_v7_task SET ready=? WHERE lane='D03'").run(now+9000));
  let raw="",body="";
  const send=vi.fn(async(_url:unknown,init:RequestInit)=>{
    body=String(init.body);
    const payload=JSON.parse(JSON.parse(body).messages[1].content.split("\n").at(-1));
    raw=JSON.stringify({items:[{id:payload.ids[0],stem:"Câu còn đọc được",options:[{text:"x",sources:["P999"]}]}]}).slice(0,-2)+',{"id":"tail';
    return Response.json({model:nemotronResponseModel,choices:[{finish_reason:"length",message:{content:raw}}],
      usage:{prompt_tokens:123,completion_tokens:45}});
  });
  vi.stubGlobal("fetch",send);
  expect(await tick7()).toBe(true);
  await vi.waitFor(()=>expect(transaction7(db=>db.prepare("SELECT count(*) n FROM study_v7_transport_close").get()?.n)).toBe(1));
  expect(send).toHaveBeenCalledTimes(1);
  transaction7(db=>{
    const saved=get7(db,op),view=view7(db,saved);
    const receipt=db.prepare("SELECT r.raw,d.projected,w.payload,a.input FROM study_v7_receipt r JOIN study_v7_delivery d USING(token) JOIN study_v7_wire w USING(token) JOIN study_v7_attempt a USING(token)").get()!;
    expect(receipt).toMatchObject({raw,projected:1,payload:body});
    expect(view).toMatchObject({questions:[{stem:"Câu còn đọc được",gradable:false,hasSource:false}]});
    const detail=(kind:string)=>JSON.parse(String(db.prepare("SELECT detail FROM study_v7_event WHERE kind=?").get(kind)?.detail));
    expect(detail("intent")).toMatchObject({wire:receipt.input,outputGate:"og1",bytes:Buffer.byteLength(body)});
    expect(detail("received")).toMatchObject({bytes:Buffer.byteLength(raw),characters:Array.from(raw).length,
      firstContentMs:null,completionTokens:45,inputTokens:123});
    expect(detail("persist")).toMatchObject({received:1,partial:true});
  });
  expect(send).toHaveBeenCalledTimes(1);
});
it("reopens a late response read-only and leaves the stopped bank unchanged",()=>{
  const {op}=capture(true);
  transaction7(db=>{
    const saved=get7(db,op),view=view7(db,saved);
    expect(view.delivery).toMatchObject({saved:0,visible:4,visibleAssigned:0,gradable:0,fenced:4});
    if(!("questions" in view))throw Error("no questions");
    expect(()=>grade7(db,saved,view.questions[0].id,randomUUID(),["A"],saved.plan)).toThrow();
    expect(jobs(db,op).some(j=>j.state==="intent")).toBe(false);
    expect(db.prepare("SELECT count(*) n FROM study_v7_practice").get()?.n).toBe(0);
  });
});
});
