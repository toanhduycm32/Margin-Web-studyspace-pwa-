import {it,expect} from "vitest";
import {directPacket,directResult} from "./catalog-v7-direct";
import {authorPlan,releasePlan,type Task} from "./catalog-v7-plan";
import {buildCatalog,digest} from "./catalog-v7-source";
import {sourceWarnings,gradableSlots,learnerStem,repeatedExplanation,technicalNote} from "../shared/quiz-display";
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
  expect(plan.quizEdition).toBe("standalone-4");
  expect(plan.tasks.every(t=>t.quizEdition===plan.quizEdition)).toBe(true);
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

it.each(["Q01","Q02","Q03","Q04","Q05"] as const)("standalone-3 %s teaches one complete worked decision",lane=>{
  const t={...task(lane),quizEdition:"standalone-3" as const};
  const w=directPacket(c,t,t.scope?{facts:[],links:[],missing:[]}:basis,digest(c));
  const example=JSON.parse(w.prompt.split("\n").find(line=>line.startsWith('{"stem":'))!);
  expect(example.options).toHaveLength(4);
  expect(example.options.map((o:{correct:boolean})=>Number(o.correct)).join("")).toBe(
    {Q01:"1010",Q02:"0111",Q03:"0101",Q04:"1001",Q05:"0110"}[lane]);
  expect(w.prompt).toContain("Dựa trên áp lực đã đo");
  expect(w.prompt).toContain("Không tuyên bố đã bao quát");
  for(const o of example.options){
    expect(typeof o.correct).toBe("boolean");
    expect(o.rationale.length).toBeGreaterThan(0);
    expect(o.sources.length).toBeGreaterThan(0);
  }
  if(lane==="Q02")expect(w.prompt.split("khi và chỉ khi")).toHaveLength(3);
});

function crowded(lane:"Q03"|"Q05",decision:string,reverse:boolean,padding:number,missing:string[]){
  const rows=[
    ["A","permit needed",0],["N","neutral!",24001],["X",decision,24000],["C","record colour",padding],
    ["B","value above 8",0],["D","record temperature",padding]
  ] as const;
  const blocks=rows.map(([id,text,n],i)=>({...c.blocks[0],id,kind:"body" as const,text:text+" ".repeat(n),
    owner:i<4?"rules":"threshold",headings:["eligibility"]}));
  const book={...c,blocks,regions:[{...c.regions[0],id:"first",level:0 as const,start:0,end:4},
    {...c.regions[1],id:"second",level:0 as const,start:4,end:6}]};
  const facts=blocks.map(({id,text},i)=>({id,group:i<4?"first":"second",text:text.slice(0,55),sources:[id]}));
  const links=[{text:"permit",condition:"Z",facts:["A","B"]},{text:"measurements",condition:"",facts:["C","D"]}];
  const t={...task(lane),quizEdition:"standalone-3" as const};
  const w=directPacket(book,t,{facts,links:reverse?links.reverse():links,missing},digest(book));
  const data=JSON.parse(w.prompt.split("\n").at(-1)!);
  expect(Buffer.byteLength(w.serialized)).toBeLessThanOrEqual(188272);
  for(const [i,id] of w.map.addresses.entries())expect(data.passages[i][3]).toEqual(blocks.find(b=>b.id===id)!.text);
  for(const [, ,refs] of data.links)for(const ref of refs)expect(data.facts.some(([id]:string[])=>id===ref)).toBe(true);
  expect(data.omittedFacts).toBe(facts.length-data.facts.length);
  expect(data.omittedLinks).toBe(links.length-data.links.length);
  return w;
}

it.each(["Q03","Q05"] as const)("standalone-3 %s keeps local limits before an unrelated relation",lane=>{
  for(const missing of [[],["gap"]])for(const reverse of [true,false]){
    const run=(value:string,n=87000)=>crowded(lane,"Z "+value,reverse,n,missing);
    const x=run("refused"),y=run("granted");
    expect(x.map.addresses).toEqual(expect.arrayContaining(["A","B","X"]));
    expect(x.map.coverage?.omittedLinks).toBe(1);
    expect(x.serialized).not.toBe(y.serialized);
    expect(x.map.addresses).toEqual(y.map.addresses);
    const boundary=run("granted",72000);
    expect(boundary.map.addresses).toContain("X");
    expect(boundary.map.addresses).not.toContain("N");
    expect(boundary.map.coverage?.omittedLinks).toBe(0);
    expect(run("granted",100).map.coverage).toMatchObject({omittedFacts:0,omittedLinks:0});
  }
  const t={...task(lane),quizEdition:"standalone-3" as const};
  for(const b of [basis,{...basis,early:true as const,links:[],missing:["D04-pending"]},{...basis,links:[],missing:["D04-unavailable"]}]){
    const w=directPacket(c,t,b,digest(c));
    expect(w.map.facts).toEqual(facts.map(x=>x.id));
    expect(w.map.basis.missing).toEqual(b.missing);
  }
});

it("standalone-3 projects only missing source IDs through a saved mixed-alias card",()=>{
  const t={...task("Q01"),quizEdition:"standalone-3" as const};
  const map=directPacket(c,t,{facts:[],links:[],missing:[]},digest(c)).map;
  for(const index of [0,2]){
    const raw={items:[{stem:"Mức nào?",id:t.ids[0],explanation:"Lý do",options:[
      ...[true,true,false,false].map((correct,i)=>({text:"Mức "+i,correct,sources:i===index?["P1","P999"]:["P1"]})),
      'explanation": "Lý do"}']}]};
    const receipt=JSON.stringify(raw);
    const row=directResult(map,raw).directRows![0];
    expect(row.recoveredExplanation).toBe(true);
    const {options}=JSON.parse(JSON.stringify(row.question));
    expect(sourceWarnings(options.reverse())).toEqual([t.ids[0]+"-O"+(index+1)]);
    expect(options.every((o:{sources:string[]})=>o.sources[0]===map.addresses[0])).toBe(true);
    expect(row.question.gradable).toBe(true);
    expect(JSON.stringify(raw)).toBe(receipt);
    raw.items[0].options[4]='explanation": "Lý do khác"}';
    expect(directResult(map,raw).directRows![0].question.options).toHaveLength(5);
    raw.items[0].options[4]='explanation": "Lý do"}';
    raw.items[0].options.unshift(raw.items[0].options.pop()!);
    expect(directResult(map,raw).directRows![0].question.options).toHaveLength(5);
  }
});
it("standalone counts distinct published gradable positions separately from extras",()=>{
  const ids=["one","two"],slots=ids.map(id=>({id,state:"published"}));
  const card=(slot:string|null,gradable=true)=>({slot,question:{gradable}});
  const count=gradableSlots(ids,slots,[card("one"),card("two",false),card(null)]);
  expect(count).toBe(1);
  expect(gradableSlots(ids,slots,[card("one"),card("one"),card("other")])).toBe(1);
  expect(gradableSlots(ids,slots,[card("one"),card("two"),card(null,false)])).toBe(2);
  const w={id:"x",bank:"b",protocol:"v",doc:"a",expires:2,last:1};
  const delivery={assigned:2,visibleAssigned:2,gradable:2,visible:3,extra:1};
  const s={id:"x",kind:"quiz",state:"ready",protocol:"v",bankRevision:"b",finished:5,delivery};
  expect(outcome(w,s)).toBe("partial");
  expect(outcome(w,{...s,delivery:{...delivery,gradableAssigned:count}})).toBe("partial");
  expect(outcome(w,{...s,delivery:{...delivery,gradableAssigned:2}})).toBe("ready");
  expect(outcome(w,{...s,state:"held"})).toBe("held");
  expect(outcome(w,{...s,state:"unrecognized"})).toBe("wait");
});

it.each(["Q03","Q05"] as const)("standalone-3 %s preserves the exact byte boundary and complete physical sources",lane=>{
  const t={...task(lane),quizEdition:"standalone-3" as const};
  const grouped={...basis,facts:[{...facts[0],sources:[...facts[0].sources,...facts[1].sources]},facts[2],facts[3]]};
  const run=(n:number)=>{
    const book={...c,blocks:c.blocks.map(b=>b.id===facts[3].sources[0]?{...b,text:b.text+"a".repeat(n)}:b)};
    return directPacket(book,t,grouped,digest(book));
  };
  const extra=188272-Buffer.byteLength(run(0).serialized);
  const exact=run(extra),over=run(extra+1);
  expect(Buffer.byteLength(exact.serialized)).toBe(188272);
  expect(exact.map.coverage?.omittedFacts).toBe(0);
  expect(Buffer.byteLength(over.serialized)).toBeLessThanOrEqual(188272);
  expect(over.map.coverage).toMatchObject({omittedFacts:1,omittedLinks:0});
  for(const id of [...facts[0].sources,...facts[1].sources,...facts[2].sources])expect(over.map.addresses).toContain(id);
  expect(()=>directPacket(c,t,{facts:[facts[0]],links:[],missing:[]},digest(c))).toThrow("wire-incomplete-scope");
});

it("standalone leaves a missing subject visible and keeps safe legacy cleanup",()=>{
  const incomplete="Theo tài liệu, bệnh đó có triệu chứng nào?";
  expect(learnerStem(incomplete)).toBe(incomplete);
  for(const s of ["Theo tài liệu, thuốc này thuộc nhóm nào?","Dựa trên đoạn trích, nó có tác dụng gì?",
    "Dựa trên áp lực đã đo, van nào mở?"])expect(learnerStem(s)).toBe(s);
  expect(learnerStem("Theo tài liệu, bệnh cúm có triệu chứng nào?")).toBe("Bệnh cúm có triệu chứng nào?");
});

it.each(["Q03","Q05"] as const)("standalone-3 %s keeps an adjacent qualification under the physical subsection",lane=>{
  const t={...task(lane),quizEdition:"standalone-3" as const};
  function make(change:boolean,reverse:boolean,mode:"complete"|"missing"|"early"|"pending",decoy?:"near"|"shared"){
    const text=change?"Mẫu Z phải trả lại.":"Mẫu Z được tiếp nhận.";
    const pad=(value:string,n:number)=>value+"x".repeat(n-Buffer.byteLength(value));
    const rows=[
      ["A","1.1 Hồ sơ cấp phép","Cơ sở cần giấy phép."],
      ["X","1.1 Hồ sơ cấp phép",pad(text,23500)],
      ...(decoy?[["N","1.1 Hồ sơ cấp phép",pad(decoy==="shared"?"Điều kiện ghi bản tin.":"Bản tin phát lúc tối.",23500)]]:[]),
      ["C","1.2 Báo cáo",pad("Nộp báo cáo tháng.",decoy?72000:86500)],
      ["B","2.1 Ngưỡng đo","Cần số đo trên 8."],
      ["D","2.2 Báo cáo",pad("Lưu báo cáo tháng.",decoy?72000:86500)]
    ];
    const cut=rows.length-2;
    const blocks=rows.map(([id,section,text],i)=>({...c.blocks[0],id,kind:"body" as const,text,
      owner:i<cut?"one":"two",headings:[i<cut?"Bài 1":"Bài 2",id==="X"&&decoy?"  1.1   HỒ SƠ CẤP PHÉP ".normalize("NFD"):section]}));
    const book={...c,blocks,regions:[{...c.regions[0],id:"one",level:0 as const,start:0,end:cut},
      {...c.regions[1],id:"two",level:0 as const,start:cut,end:blocks.length}]};
    const facts=blocks.map(b=>({id:b.id,text:b.text.slice(0,55),sources:[b.id],group:b.owner}));
    if(decoy==="shared"){
      facts.find(f=>f.id==="X")!.sources.push("A");
    }
    if(decoy)facts.reverse(); // Physical proximity must beat input order.
    const links=mode==="pending"?[]:[{text:"Thẩm định",condition:"",facts:["A","B"]},
      {text:"Báo cáo tháng",condition:"",facts:["C","D"]}];
    const basis={facts,links:reverse?links.reverse():links,missing:mode==="complete"?[]:["D04-"+mode],
      ...(mode==="early"||mode==="pending"?{early:true as const}:{})};
    const w=directPacket(book,t,basis,digest(book));
    const data=JSON.parse(w.prompt.split("\n").at(-1)!);
    const x=w.map.addresses.indexOf("X");
    expect(w.map.addresses).toEqual(expect.arrayContaining(["A","X","B"]));
    expect(data.passages[x][3]).toBe(blocks[1].text);
    expect(data.missing).toEqual(basis.missing);
    expect(data.omittedFacts).toBe(facts.length-data.facts.length);
    expect(data.omittedLinks).toBe(links.length-data.links.length);
    if(decoy){
      expect(w.map.addresses).not.toContain("N");
      expect(data.omittedLinks).toBe(0);
    }else if(links.length)expect(data.links.map((l:string[])=>l[0])).toEqual(["Thẩm định"]);
    expect(Buffer.byteLength(w.serialized)).toBeLessThanOrEqual(188272);
    return w.serialized;
  }
  for(const mode of ["complete","missing","early","pending"] as const)
    for(const reverse of [false,true])expect(make(false,reverse,mode)).not.toBe(make(true,reverse,mode));
  for(const control of ["near","shared"] as const)
    expect(make(false,true,"complete",control)).not.toBe(make(true,true,"complete",control));
});

it.each(["Q03","Q05"] as const)("standalone-3 %s separates shared metadata from a distinct qualifying passage",lane=>{
  const t={...task(lane),id:"blind-"+lane,ids:[lane+"-fresh"],quizEdition:"standalone-3" as const};
  function run(flip:boolean,reverseFacts:boolean,reverseLinks:boolean,pad=20500,xSize=27000){
    const rows=[
      ["T","Mẫu khay K đạt khi nhiệt lúc giao không vượt 12°C. Cột màu của tem khay K dùng để sắp hồ sơ.","A","Khay K",68000],
      ["X",flip?"Khay K có niêm bạc được tiếp nhận theo tuyến mẫu này.":"Khay K có niêm bạc phải chuyển ngoài tuyến nhận mẫu.","A","Khay K",xSize],
      ["C","Dụng cụ bàn tím ghi số lượng lúc rời kho.","A","Kiểm kho",pad],
      ["D","Biên bản khay K lập tối đa 25 phút trước giao.","B","Thời hạn",67500],
      ["E","Cuối ca kho kiểm tổng số dụng cụ bàn tím.","B","Kiểm kho",pad]
    ] as const;
    const blocks=rows.map(([id,text,owner,h,n],i)=>({...c.blocks[0],id:"source-"+id,page:i+1,
      text:text+" ".repeat(n),owner,headings:[h],kind:"body" as const}));
    const book={...c,blocks,regions:[{...c.regions[0],id:"A",title:"Bàn giao",level:0 as const,start:0,end:3},
      {...c.regions[1],id:"B",title:"Đối chiếu",level:0 as const,start:3,end:5}]};
    const facts=rows.map(([id,text,group])=>({id:String(id),text:String(text),group,sources:["source-"+id]}));
    facts.push({id:"N",group:"A",text:"Cột màu của tem khay K dùng để sắp hồ sơ.",sources:["source-T"]});
    const links=[{text:"Xác định tuyến nhận khay K.",condition:"Dựa vào nhiệt độ và tuổi biên bản.",facts:["T","D"]},
      {text:"Đối chiếu số lượng dụng cụ.",condition:"Sổ kho của ca.",facts:["C","E"]}];
    if(reverseFacts)facts.reverse();
    if(reverseLinks)links.reverse();
    const input={facts,links,missing:["mục khác chưa đối chiếu"]};
    const v4=directPacket(book,{...t,quizEdition:"standalone-4"},input,"fixture");
    const sent=JSON.parse(JSON.parse(v4.serialized).messages[1].content.split("\n").at(-1));
    expect(Buffer.byteLength(v4.serialized)).toBeLessThanOrEqual(188272);
    expect(sent.decisions[0].id).toBe(t.ids[0]);
    if(xSize===27000){
      expect(v4.map.facts).toEqual(expect.arrayContaining(["T","D","X"]));
      const reference=sent.decisions[0].qualifications[0].passages[0];
      expect(sent.passages.find(([id]:string[])=>id===reference)[3]).toBe(blocks[1].text);
    }else{
      expect(v4.map.facts).toEqual(expect.arrayContaining(["C","E"]));
      expect(sent.decisions[0].decision).toBe("Đối chiếu số lượng dụng cụ.");
    }
    const w=directPacket(book,t,input,"fixture");
    expect(Buffer.byteLength(w.serialized)).toBeLessThanOrEqual(188272);
    const data=JSON.parse(w.prompt.split("\n").at(-1)!);
    expect(JSON.stringify(JSON.parse(w.serialized).messages)).toContain(JSON.stringify(w.prompt));
    expect(data.missing).toEqual(input.missing);
    expect(data.omittedFacts).toBe(facts.length-data.facts.length);
    expect(data.omittedLinks).toBe(links.length-data.links.length);
    for(const [i,row] of data.facts.entries()){
      const original=facts.find(f=>f.id===w.map.facts[i])!;
      expect(row[3].map((k:string)=>w.map.addresses[data.passages.findIndex(([p]:string[])=>p===k)])).toEqual(original.sources);
    }
    for(const [i,row] of data.passages.entries())expect(row[3]).toBe(blocks.find(b=>b.id===w.map.addresses[i])!.text);
    for(const l of data.links)for(const ref of l[2])expect(data.facts.some(([id]:string[])=>id===ref)).toBe(true);
    expect(w.map.facts).toEqual(expect.arrayContaining(["T","D"]));
    expect(data.links[0][2].map((k:string)=>w.map.facts[data.facts.findIndex(([id]:string[])=>id===k)])).toEqual(["T","D"]);
    return w;
  }
  const first=run(false,false,false);
  expect(first.map.facts).toContain("X");
  expect(first.map.coverage?.omittedLinks).toBe(1);
  for(const rf of [true,false])for(const rl of [true,false]){
    const w=run(false,rf,rl),changed=run(true,rf,rl);
    expect(w.map.addresses).toEqual(first.map.addresses);
    expect(changed.map.addresses).toEqual(w.map.addresses);
    expect(changed.serialized).not.toBe(w.serialized);
    expect(run(false,rf,rl).serialized).toBe(w.serialized);
  }
  expect(run(false,false,false,500).map.coverage).toMatchObject({omittedFacts:0,omittedLinks:0});
  const tooLarge=run(false,false,false,20500,70000);
  expect(tooLarge.map.addresses).not.toContain("source-X");
  expect(tooLarge.map.coverage).toMatchObject({omittedFacts:1,omittedLinks:0});
});

it.each(["Q01","Q02","Q03","Q04","Q05"] as const)("v4 literal option contract %s",lane=>{
  const t={...task(lane),quizEdition:"standalone-4" as const};
  const w=directPacket(c,t,t.scope?{facts:[],links:[],missing:[]}:basis,digest(c));
  const body=JSON.parse(w.serialized);
  expect(body.max_tokens).toBeUndefined();
  const prompt=body.messages[1].content as string;
  const schema=JSON.parse(prompt.split("\n").find(s=>s.startsWith('{"items":'))!);
  expect(Object.keys(schema.items[0].options[0])).toEqual(["text","correct","rationale","sources"]);
  expect(prompt).toContain("rationale");
  const row={id:t.ids[0],stem:"Kiểm tra?",explanation:"Chung",options:[
    ...[true,false,true,false].map((correct,i)=>({text:"Mục "+i,correct,rationale:i?"Vì X":"   ",sources:["P1"]})),
    {text:"Mục thật",correct:false,sources:["P1"]}]};
  const parse=(options:unknown[])=>directResult(w.map,{items:[{...row,options}]}).directRows![0];
  expect(parse(row.options).question.options).toHaveLength(5);
  const dup=parse([...row.options.slice(0,4),'explanation": "Chung"}']);
  expect(dup.recoveredExplanation).toBe(true);
  expect(dup.question.options[0].rationale?.trim()).toBe("");
  expect(dup.question.gradable).toBe(true);
});
it.each(["Q03","Q05"] as const)("v4 %s sends distinct decisions with full physical evidence",lane=>{
  const t={...task(lane),ids:[lane+"-011",lane+"-012"],quizEdition:"standalone-4" as const};
  const links=[...basis.links,{text:"Cấp phép",condition:"Đủ hồ sơ",facts:["k1","k3"]}];
  const run=(xs=links)=>directPacket(c,t,{...basis,links:xs},digest(c));
  const w=run(),data=JSON.parse(JSON.parse(w.serialized).messages[1].content.split("\n").at(-1));
  expect(data.decisions.map((x:{id:string})=>x.id)).toEqual(t.ids);
  expect(new Set(data.decisions.map((d:{decision:string})=>d.decision)).size).toBe(2);
  for(const d of data.decisions){
    expect(new Set(d.evidence.map((e:{lesson:string})=>e.lesson)).size).toBe(2);
    for(const e of d.evidence){
      const row=data.facts.find(([id]:string[])=>id===e.fact);
      expect([row[1],row[3]]).toEqual([e.lesson,e.passages]);
      for(const id of e.passages)expect(data.passages.some(([p]:string[])=>p===id)).toBe(true);
    }
  }
  expect(run([...links].reverse()).serialized).toBe(w.serialized);
  expect(run(links.map(x=>({...x,condition:x.condition+"!"}))).serialized).not.toBe(w.serialized);
  const single=run([links[0],{...links[0],facts:[...links[0].facts].reverse()},
    {...links[1],facts:["k0","k1"]}]);
  expect(single.map.coverage).toMatchObject({omittedLinks:2,excludedLinks:2});
  expect(Object.values(single.map.basis.focus!)).toEqual([links[0],links[0]]);
  expect(()=>run([{...links[1],facts:["k0","k1"]}])).toThrow(/decision/);
  expect(()=>directPacket(c,t,{...basis,links,early:true},digest(c))).toThrow();
  const huge={...c,blocks:c.blocks.map(b=>b.id===facts[3].sources[0]?{...b,text:"x".repeat(189000)}:b)};
  const crowded={...t,ids:Array.from({length:8},(_,i)=>lane+"-"+(i+1))};
  const mixed=[...links,{...links[0],facts:["k2","k0"]}];
  const packet=directPacket(huge,crowded,{...basis,links:mixed},digest(huge));
  const sent=JSON.parse(JSON.parse(packet.serialized).messages[1].content.split("\n").at(-1));
  expect(sent.decisions.map((x:{id:string})=>x.id)).toEqual(crowded.ids);
  expect(sent.links).toHaveLength(1);
  expect(sent).toMatchObject({omittedLinks:2,excludedLinks:1,omittedFacts:1});
  expect(packet.map.coverage).toMatchObject({omittedLinks:2,excludedLinks:1,omittedFacts:1});
  expect(packet.prompt).toContain("Không chỉ đổi cách nói");
  expect(Buffer.byteLength(packet.serialized)).toBeLessThanOrEqual(188272);
  expect(directPacket(huge,crowded,packet.map.basis,digest(huge))).toEqual(packet);
  expect(()=>directPacket(huge,t,{...basis,links:[links[1]]},digest(huge))).toThrow(/decision-overflow/);
  const shared={...basis,facts:[facts[0],facts[2]]};
  const boundary=(n:number)=>{
    const source={...c,blocks:c.blocks.map(b=>b.id===facts[0].sources[0]?{...b,text:b.text+"x".repeat(n)}:b)};
    return directPacket(source,crowded,shared,digest(source));
  };
  const room=188272-Buffer.byteLength(boundary(0).serialized);
  const exact=boundary(room);
  expect(Buffer.byteLength(exact.serialized)).toBe(188272);
  expect(exact.map.coverage).toMatchObject({omittedLinks:0,excludedLinks:0,omittedFacts:0});
  expect(()=>boundary(room+1)).toThrow(/decision-overflow/);
});

it.each(["Q03","Q05"] as const)("v4 %s keeps direct premises whole when a neighbouring note cannot travel with its passage",lane=>{
  const t={...task(lane),ids:Array.from({length:8},(_,i)=>lane+"-"+i),size:8,quizEdition:"standalone-4" as const};
  const clerk="Tên thư ký chỉ ghi ở sổ bàn giao.",exception="Nếu niêm bị rách thì loại mẫu.";
  function run(note=clerk,length=122000,pad=0,mode="normal"){
    const rows=[
      ["H","Bài chưa đọc","H",80],["A","Chấp nhận mẫu ở 8°C.","L",36000+pad],
      ["M",note,"L",length],["B","Phiếu còn hạn 20 phút.","R",36000]
    ] as const;
    const blocks=rows.map(([id,text,owner,n],i)=>({...c.blocks[0],id,page:i+1,owner,headings:[owner],
      kind:"body" as const,text:text+"x".repeat(n-Buffer.byteLength(text))}));
    const book={...c,blocks,regions:["H","L","R"].map((id,i)=>({...c.regions[0],id,title:id,level:0 as const,start:[0,1,3][i],end:[1,3,4][i]}))};
    const facts=rows.slice(1).map(([id,text,group])=>({id,text,group,sources:mode==="empty"&&id==="A"?[]:
      mode==="required"&&id==="A"?["A","M"]:[id]}));
    const links=mode==="none"?[]:[{text:"Tiếp nhận mẫu",condition:"Nhiệt độ và hạn phiếu",facts:["A","B"]}];
    const w=directPacket(book,t,{facts,links,missing:["H"]},"fixture");
    expect(directPacket(book,t,w.map.basis,"fixture").serialized).toBe(w.serialized);
    const data=JSON.parse(JSON.parse(w.serialized).messages[1].content.split("\n").at(-1));
    expect(w.map.basis.facts).toEqual(facts);
    expect(data.missing).toEqual(["H"]);
    expect(data.omittedFacts).toBe(3-w.map.facts.length);
    expect(data.omittedLinks).toBe(0);
    expect(data.passages.map((r:string[])=>r[3])).toEqual(blocks.filter(b=>w.map.addresses.includes(b.id)).map(b=>b.text));
    const bytes=Buffer.byteLength(w.serialized);
    expect(bytes).toBeLessThanOrEqual(188272);
    return {data,w,bytes};
  }
  const {data,w}=run();
  expect(w.map.addresses).toEqual(["A","B"]);
  expect(w.map.facts).toEqual(["A","B"]);
  expect(w.map.coverage?.omittedFacts).toBe(1);
  expect(data.omittedAdjacent).toBe(1);
  expect(data.adjacentNotes).toEqual([{ids:t.ids,note:clerk,citable:false}]);
  expect(w.prompt).toContain("giới hạn trong explanation");
  expect(w.prompt).toContain("adjacentNotes");
  expect(data.decisions).toHaveLength(8);
  for(const d of data.decisions){
    expect(d.qualifications).toEqual([]);
    expect(d.evidence).toEqual([{fact:"F1",lesson:"L2",passages:["P1"]},{fact:"F2",lesson:"L3",passages:["P2"]}]);
  }
  const fit=run(exception,24000);
  expect(fit.data.omittedAdjacent).toBeUndefined();
  expect(fit.data.adjacentNotes).toBeUndefined();
  expect(fit.data.decisions[0].qualifications[0].passages).toEqual(["P2"]);
  expect(fit.w.map.addresses).toEqual(["A","M","B"]);
  const long=run("đ".repeat(257));
  expect(long.data.adjacentNotes).toBeUndefined();
  const tight=run(clerk,122000,188272-long.bytes);
  expect(tight.bytes).toBe(188272);
  expect(tight.data.omittedAdjacent).toBe(1);
  expect(tight.data.adjacentNotes).toBeUndefined();
  expect(()=>run(clerk,122000,0,"none")).toThrow("decision-unavailable");
  expect(()=>run(clerk,122000,0,"empty")).toThrow("wire-binding");
  expect(()=>run(clerk,122000,0,"required")).toThrow("decision-overflow");
  expect(()=>run(clerk,122000,160000)).toThrow("decision-overflow");
});
