import {createHash} from "node:crypto";
import {extractTextPages,type TextPage} from "../client/extract";
import {catalogTables,sourceContext,resolveTables,type Evidence} from "./autonomous-study-source";

export const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export type Identity={owner:string;doc:string;md5:string;revision:string;fingerprint:string;connectedAt?:string};
export type Edit={page:number;line:number;use:"section"|"body"|"exclude"};
type Region={id:string;parent:string;title:string;level:number;number:string;start:number;end:number;match:string};
type Block=Evidence & {line:number;physicalLine:number;owner:string;kind:string};
export type Catalog={identity:Identity;version:"layout-v7/1";pages:string[];blocks:Block[];regions:Region[];edits:Edit[];clinical:boolean};
const norm=(s:string)=>s.normalize("NFC").trim().toLocaleLowerCase("vi").replace(/[^\p{L}\d]+/gu," ").trim();
const lesson=/^(?:bài|chương|chapter|unit)\s*(\d+|[IVX]+)(?:[.:\s–-]+|$)/iu;
const numbered=/^(\d{1,2}(?:\.\d{1,2})*)[.)]?\s+(\p{L}.*)$/u;
const contents=/^(?:mục lục|contents|table of contents)\s*$/iu;
const leader=/(?:\.{2,}|…+)\s*\d+\s*$/u;
const titleKey=(s:string)=>norm(s.replace(leader,"").replace(/\s+\d+$/u,""));
const tag=(identity:Identity,b:Pick<Block,"owner"|"page"|"from"|"to"|"text">)=>
  digest(["layout-v7/1",identity,b.owner,b.page,b.from,b.to,digest(b.text)]);

// Preserve physical UTF-16 offsets and stream order. The Reader numbers non-empty
// lines and restores a centered objective heading drawn after the paragraph.
const objective=/^(?:mục tiêu(?: học tập)?|objectives?)\s*[:.]?$/iu;
const introduction=/^(?:sau khi học|sau bài học|after (?:this|the) lesson)(?:\s|$)/iu;
const practice=/^(?:(?:câu hỏi\s+)?(?:tự\s+)?lượng giá|câu hỏi(?: ôn tập| tự kiểm tra)?|bài tập(?: thực hành)?|đáp án|exercises|review questions)\s*[:.]?$/iu;
const reference=/^(?:tài liệu tham khảo|references|bibliography)\s*[:.]?$/iu;
function displayLines(rows:string[]){
  const indexes=rows.flatMap((s,i)=>s.trim()?[i]:[]);
  const start=indexes.findIndex(i=>introduction.test(rows[i].normalize("NFC").trim()));
  const drawn=indexes.findIndex(i=>objective.test(rows[i].normalize("NFC").trim()));
  if(start>=0&&drawn>start)indexes.splice(start,0,...indexes.splice(drawn,1));
  indexes.push(...rows.flatMap((s,i)=>s.trim()?[]:[i]));
  const result:number[]=[];
  indexes.forEach((row,line)=>result[row]=line);
  return result;
}
type SectionIndex={accepted:Map<number,string>;unresolved:Set<number>;covered:Set<number>};
function sectionsFor(blocks:Block[],toc:Map<string,string>,duplicates:Set<string>,tocLessons:Set<string>,overrides:Map<string,string>):SectionIndex{
  const accepted=new Map<number,string>(),unresolved=new Set<number>(),covered=new Set<number>();
  const text=blocks.map(b=>b.text.normalize("NFC").trim());
  const chapters:{key:string;start:number;end:number}[]=[];
  for(const [i,b] of blocks.entries()){
    const ch=b.kind==="body"&&lesson.exec(text[i]);
    if(!ch||text[i].length>160||ch[1]===chapters.at(-1)?.key)continue;
    if(chapters.length)chapters.at(-1)!.end=i;
    chapters.push({key:ch[1],start:i,end:blocks.length});
  }
  const plans=chapters.map(ch=>{
    const numbers=[...toc.keys()].filter(k=>k.startsWith(ch.key+"/")&&!k.includes(".")).map(k=>k.split("/")[1]);
    const options=new Map<string,number[]>(),anchors=new Map<string,number>();
    let last=ch.end;
    for(let i=ch.start+1;i<ch.end;i++){
      const b=blocks[i],s=text[i];
      if(b.kind!=="body")continue;
      if(practice.test(s)||reference.test(s)){last=i;break}
      const row=numbered.exec(s),edit=overrides.get(b.page+":"+b.line);
      if(!row||row[1].includes(".")||edit&&edit!=="section")continue;
      const n=row[1];
      options.set(n,[...options.get(n)??[],i]);
    }
    for(const n of numbers){
      const key=ch.key+"/"+n;
      const choices=options.get(n)??[];
      const manual=choices.filter(i=>overrides.get(blocks[i].page+":"+blocks[i].line)==="section");
      const exact=manual.length?manual:choices.filter(i=>titleKey(text[i])===toc.get(key));
      if(exact.length===1&&(!duplicates.has(key)||manual.length))anchors.set(n,exact[0]);
    }
    return {ch,numbers,options,anchors,last};
  });
  for(const [index,{ch,numbers,options,anchors,last}] of plans.entries()){
    if(!numbers.length){
      if(tocLessons.has(ch.key)&&options.size&&![...options.values()].flat().some(i=>
        overrides.get(blocks[i].page+":"+blocks[i].line)==="section"))unresolved.add(ch.start);
      continue;
    }
    covered.add(ch.start);
    let previous=ch.start;
    for(const [j,n] of numbers.entries()){
      const key=ch.key+"/"+n,exact=anchors.get(n);
      if(+n!==j+1){unresolved.add(ch.start);continue}
      if(exact!==undefined&&exact>previous){
        accepted.set(exact,"toc");previous=exact;continue;
      }
      const left=anchors.get(numbers[j-1]),next=plans[index+1];
      const right=j+1<numbers.length?anchors.get(numbers[j+1]):
        next&&+next.ch.key===+ch.key+1&&tocLessons.has(next.ch.key)&&next.anchors.has("1")?next.ch.start:undefined;
      const candidates=(options.get(n)??[]).filter(i=>{
        if(left===undefined||right===undefined||i<=left||i>=right||i>=last||duplicates.has(key))return false;
        const t=text[i];
        const child=text.slice(i+1,Math.min(right,last)).find(s=>!!s);
        return t.length<=135&&!/[;?!:]$/u.test(t)&&!t.includes("│")&&
          (t===t.toLocaleUpperCase("vi")||!!child&&numbered.exec(child)?.[1].startsWith(n+"."));
      });
      if(candidates.length===1){
        accepted.set(candidates[0],"variant");
        previous=candidates[0];
      }else{
        unresolved.add(ch.start);
        for(const i of options.get(n)??[])if(i>previous)unresolved.add(i);
      }
    }
  }
  return {accepted,unresolved,covered};
}

export function buildCatalog(input:TextPage[],identity:Identity,edits:Edit[]=[],clinical=false):Catalog {
  if(!input.length||input.some((p,i)=>p.page!==i+1))throw Error("page-order");
  const blocks:Block[]=[],regions:Region[]=[],toc=new Map<string,string>(),tocLessons=new Set<string>(),duplicates=new Set<string>(),headers=new Map<string,number>();
  // Transient provenance only. Never add fields to a persisted layout.
  const margins=new Set<string>();
  const edgeKey=(text:string,top:boolean)=>(top?"top:":"bottom:")+text;
  const pages=input.map(x=>x.text);
  let inContents=false,lastChapter="";
  for(const {text,page,marginOnly} of input){
    const rows=text.split("\n");
    if(rows.some(s=>contents.test(s.trim()))||rows.filter(s=>leader.test(s)).length>=2)inContents=true;
    else if(rows.some(s=>lesson.test(s.trim()))||rows.some(s=>s.length>110))inContents=false;
    const display=displayLines(rows);let from=0;
    for(const [line,raw] of rows.entries()){
      const s=raw.normalize("NFC").trim(),to=from+raw.length;
      const kind=!s?(text?"blank":"missing-text"):marginOnly?"excluded":inContents||leader.test(s)?"contents":"body";
      if(kind==="contents"){
        const ch=lesson.exec(s),m=numbered.exec(s);
        if(ch){lastChapter=ch[1];tocLessons.add(lastChapter)}
        else if(m&&lastChapter){
          const key=lastChapter+"/"+m[1];
          if(toc.has(key))duplicates.add(key);
          toc.set(key,titleKey(s));
        }
      }
      if(line===0||line===rows.length-1){
        const key=edgeKey(s,line===0);
        headers.set(key,(headers.get(key)??0)+1);
      }
      blocks.push({page,line:display[line],physicalLine:line,text:raw,from,to,kind,headings:[],id:"",owner:""});
      from=to+1;
    }
  }
  const overrides=new Map(edits.map(e=>[e.page+":"+e.line,e.use]));
  if(overrides.size!==edits.length||edits.some(e=>!Number.isSafeInteger(e.page)||!Number.isSafeInteger(e.line)||
    !["body","section","exclude"].includes(e.use)))throw Error("boundary-edit");
  const stack:Region[]=[];
  function start(i:number,level:number,number:string,title:string,match:string){
    while(stack.length&&stack.at(-1)!.level>=level)stack.pop()!.end=i;
    const parent=stack.at(-1)?.id??"";
    const node={id:digest([identity,parent,i,level,title]),parent,title,level,number,start:i,end:blocks.length,match};
    regions.push(node);stack.push(node);
  }
  const index=sectionsFor(blocks,toc,duplicates,tocLessons,overrides);
  const first=blocks.findIndex(b=>b.kind==="body"&&lesson.test(b.text.normalize("NFC").trim()));
  let zone="",chapter=-1;
  for(const [i,b] of blocks.entries()){
    const s=b.text.normalize("NFC").trim(),k=b.page+":"+b.line,edit=overrides.get(k);
    if(edit){if(b.kind!=="body")throw Error("boundary-target");overrides.delete(k)}
    const ch=lesson.exec(s),m=numbered.exec(s);
    const edge=b.physicalLine===0||blocks[i+1]?.page!==b.page;
    let margin=false;
    if(b.kind==="body"){
      if(edit==="exclude"||!edit&&first>i)b.kind="excluded";
      else if(!edit&&ch&&s.length<=160&&(!stack.length||ch[1]!==stack[0].number)){
        chapter=i;
        start(i,0,ch[1],s,index.unresolved.has(i)?"uncertain":"heading");zone="";b.kind="heading";
      }else{
        if(!stack.length)start(i,0,"0","Tài liệu","inferred");
        if(!edit){
          if(practice.test(s))zone="exercises";
          else if(reference.test(s))zone="references";
          else if(introduction.test(s)||objective.test(s)&&stack.length===1)zone="objectives";
          else if(/^(?:nội dung|bài học|content)\s*[:.]?$/iu.test(s)&&zone==="objectives")zone="";
        }
        const level=edit?1:m?.[1].split(".").length??0;
        const number=m?.[1]??"manual-"+i;
        const next=blocks[i+1]?.text.trim()??"";
        const descendants=!!m&&numbered.exec(next)?.[1].startsWith(number+".");
        const style=s.length<135&&!/[;?!:]$/.test(s)&&!s.includes("│")&&
          (s===s.toLocaleUpperCase("vi")||descendants||!!m&&/^\p{Lu}/u.test(m[2])&&!s.endsWith("."));
        const anchored=index.accepted.get(i);
        const unconfirmed=!edit&&!zone&&!index.covered.has(chapter)&&level===1&&style&&
          !descendants&&s!==s.toLocaleUpperCase("vi")&&!/^\d+[.)]\s/u.test(s);
        const nested=level>1&&!zone&&s.length<=180&&!s.includes("│");
        const root=level===1&&(anchored||!index.covered.has(chapter)&&style&&
          (!zone||zone==="objectives"&&(descendants||s===s.toLocaleUpperCase("vi"))));
        if(unconfirmed)b.kind="boundary-uncertain";
        else if(edit==="section"||!edit&&m&&(root||nested)){
          if(level>1&&stack[level-1]?.number!==number.split(".").slice(0,-1).join("."))b.kind="uncertain";
          else{
            start(i,level,number,s,edit?"manual":anchored??"body");
            zone="";b.kind="heading";
          }
        }else if(!edit&&index.unresolved.has(i))b.kind="boundary-uncertain";
        else if(!edit&&(objective.test(s)||zone))b.kind=objective.test(s)?"objectives":zone;
        else if(!edit&&(/^\d+$/u.test(s)||edge&&!s.includes("│")&&(headers.get(edgeKey(s,b.physicalLine===0))??0)>=3)){
          b.kind="excluded";
          // Only an automatic running margin can be transparent to a table.
          margin=edge&&!ch&&!m&&!/^(?:bảng|table|hình|figure|chú thích|ghi chú|notes?)\s*(?:\d|[.:])/iu.test(s);
        }
        else if(!edit&&/^(hình|figure)\s*\d/iu.test(s))b.kind="figure";
        else if(!edit&&s.includes("�"))b.kind="uncertain";
      }
    }
    b.owner=stack.at(-1)?.id??"";
    b.headings=stack.map(r=>r.title);
    b.id=tag(identity,b);
    if(margin)margins.add(b.id);
  }
  if(overrides.size)throw Error("boundary-target");
  for(const lessonNode of regions.filter(r=>r.level===0)){
    const slice=blocks.slice(lessonNode.start,lessonNode.end);
    catalogTables(slice,margins);
    const table=sourceContext(slice,lessonNode.title,[]).anchors;
    slice.forEach((b,i)=>{
      if(b.table||b.kind==="table-header")return;
      if(b.kind==="body"&&(table[i].uncertain||table[i].table)){
        b.kind="table-unresolved";
        b.uncertain=true;
      }
    });
  }
  const catalog:Catalog={identity,version:"layout-v7/1",pages,blocks,regions,edits,clinical};
  validateCatalog(catalog);
  return catalog;
}

export function validateCatalog(c:Catalog){
  const {blocks,regions,pages}=c;
  if(c.version!=="layout-v7/1"||!pages.length||!regions.length)throw Error("source-empty");
  const owners=new Map<string,Region>(),last=new Map<string,number>();
  const direct=Array<string>(blocks.length).fill("");
  for(const r of regions){
    const parent=owners.get(r.parent);
    if(!Number.isSafeInteger(r.start)||!Number.isSafeInteger(r.end)||r.start<0||r.start>=r.end||r.end>blocks.length||
      owners.has(r.id)||!r.id||r.start<(last.get(r.parent)??0)||
      (r.level===0?r.parent!=="":!parent||parent.level+1!==r.level||r.start<parent.start||r.end>parent.end)||
      r.id!==digest([c.identity,r.parent,r.start,r.level,r.title]))throw Error("source-boundary");
    owners.set(r.id,r);last.set(r.parent,r.end);
    direct.fill(r.id,r.start,r.end);
  }
  let i=0;
  for(const [p,text] of pages.entries()){
    let from=0;
    const rows=text.split("\n"),display=displayLines(rows);
    for(const [line,raw] of rows.entries()){
      const b=blocks[i];
      if(!b||b.page!==p+1||b.physicalLine!==line||b.line!==display[line]||b.from!==from||b.to!==from+raw.length||b.text!==raw||
        b.owner!==direct[i]||b.id!==tag(c.identity,b)||!b.owner&&b.kind==="body")throw Error("source-span");
      from=b.to+1;i++;
    }
  }
  if(i!==blocks.length)throw Error("source-coverage");
  const byId=new Map(blocks.map(b=>[b.id,b]));
  for(const b of blocks){
    const t=b.table;
    if(!t?.header)continue; // Older catalogs retain their exact physical layout.
    for(const link of [t.caption,t.header,t.note]){
      if(!link)continue;
      const source=byId.get(link.id);
      if(!source||source.owner!==b.owner||source.page!==link.page||source.from!==link.from||
        source.to!==link.to||source.text!==link.text)throw Error("table-source");
    }
    if(!t.caption||digest(t.header.text.split("│").map(s=>s.trim()))!==digest(t.heads)||
      digest(b.text.split("│").map(s=>s.trim()))!==digest(t.cells)||t.cells.length!==t.heads.length)
      throw Error("table-columns");
  }
}

export async function extractCatalog(bytes:Uint8Array,identity:Identity,edits:Edit[],clinical:boolean){
  if(process.env.VERCEL){
    const {createRequire}=process.getBuiltinModule("node:module") as typeof import("node:module");
    const {join}=await import("node:path");
    const load=createRequire(join(process.cwd(),".margin-build","pdf","pdf.mjs"));
    const canvas=load("./canvas");
    for(const key of ["DOMMatrix","ImageData","Path2D"])if(!Reflect.has(globalThis,key))Reflect.set(globalThis,key,canvas[key]);
  }
  const {getDocument}=await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task=getDocument({data:bytes,isEvalSupported:false,useSystemFonts:false,disableFontFace:true,disableAutoFetch:true,useWorkerFetch:false,verbosity:0});
  try{
    const pdf=await task.promise;
    const catalog=buildCatalog(await extractTextPages(pdf,()=>{},undefined,true),identity,edits,clinical);
    await resolveTables(pdf,[{key:"v7",title:"",group:"",anchors:catalog.blocks}]);
    for(const b of catalog.blocks)if(b.kind==="table-unresolved"&&!b.uncertain&&b.table)b.kind="body";
    return catalog;
  }finally{await task.destroy()}
}
