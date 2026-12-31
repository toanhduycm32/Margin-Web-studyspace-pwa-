import {afterEach,expect,it,vi} from "vitest";
import {uploadDevicePdf} from "./device-pdf";
import {beginScope,pendingBegin,rememberBegin,forgetBegin,cursorReceipt,lastQuestion,practiceKey,restorePractice,savePractice} from "./study-session";

afterEach(()=>vi.unstubAllGlobals());

it("uses the other tab's revision only for a new movement and checks the entire acknowledgement",()=>{
  const sent={page:3,offset:0.4,op:"a",version:4,sourceMd5:"edition",revision:"1"};
  const winner={...sent,page:5,op:"b",version:5};
  const result=cursorReceipt(sent,winner);
  expect(result).toEqual({own:false,version:5});
  const movement={...sent,page:7,version:result.version,op:"c"};
  expect(cursorReceipt(movement,{...movement,version:6})).toEqual({own:true,version:6});
  for(const invalid of [sent,{...winner,op:"a"},{...winner,sourceMd5:"other"},{...winner,revision:"2"},
    {...sent,version:6},{...sent,version:5,offset:0.2}])expect(()=>cursorReceipt(sent,invalid)).toThrow();
});

it("restores an unconfirmed answer after reload only within the same owner, PDF, operation, bank and question",()=>{
  const rows=new Map<string,string>();
  vi.stubGlobal("localStorage",{getItem:(k:string)=>rows.get(k)??null,setItem:(k:string,v:string)=>rows.set(k,v)});
  const key=practiceKey("a","b","c","d"),draft={choices:["two","one"],attempt:crypto.randomUUID()};
  savePractice(key,"q",draft);
  savePractice(key,"other",{choices:["two"]});
  expect(lastQuestion(key)).toBe("other");
  expect(restorePractice(key,"q",["one","two"])).toEqual(draft);
  expect(()=>restorePractice(key,"q",["one"])).toThrow();
  for(const other of [practiceKey("x","b","c","d"),practiceKey("a","x","c","d"),
    practiceKey("a","b","x","d"),practiceKey("a","b","c","x")])
    expect(restorePractice(other,"q",["one","two"])).toEqual({choices:[]});
  savePractice(key,"q",{...draft,score:0});
  expect(restorePractice(key,"q",["one","two"])).toEqual({...draft,score:0});
});

it("keeps a begin marker private to one connection, document, kind and originating history pin",async()=>{
  const rows=new Map<string,string>();
  vi.stubGlobal("sessionStorage",{getItem:(k:string)=>rows.get(k)??null,
    setItem:(k:string,v:string)=>rows.set(k,v),removeItem:(k:string)=>rows.delete(k)});
  const args=["owner/session","doc","protocol","quiz","A"] as const;
  const scope=await beginScope(...args),nonce=crypto.randomUUID(),hash=rememberBegin(scope,nonce);
  expect(hash).not.toContain(nonce);
  expect([...rows.values()]).toEqual([nonce]);
  expect([...rows.keys()][0]).not.toContain("owner");
  expect(pendingBegin(scope,hash)).toBe(nonce);
  expect(pendingBegin(scope,"")).toBeNull();
  for(const [index,value] of args.entries()){
    const changed=[...args] as [string,string,string,string,string];
    changed[index]=value+"2";
    const other=await beginScope(...changed);
    expect(()=>pendingBegin(other,hash)).toThrow();
  }
  const key=[...rows.keys()][0];
  rows.set(key,"corrupt");
  expect(()=>pendingBegin(scope,hash)).toThrow();
  forgetBegin(scope,hash);
  expect(rows.size).toBe(0);
  vi.stubGlobal("sessionStorage",{setItem:()=>{},getItem:()=>null});
  expect(()=>rememberBegin(scope,nonce)).toThrow();
});

const file=()=>new File(["%PDF-",new Uint8Array(5*1024*1024)],"large.pdf");
const location="https://www.googleapis.com/upload/drive/v3/files?upload_id=synthetic";
it.each([true,false])("queries the same session after lost ACK and never guesses a byte offset (complete=%s)",async complete=>{
  const pdf=file(),ranges:string[]=[];
  const upload=vi.fn(async(url:string,init:RequestInit)=>{
    if(init.method==="POST")return new Response(null,{headers:{location}});
    expect(url).toBe(location);
    expect(init.redirect).toBe("error");
    const headers=new Headers(init.headers);
    expect(headers.has("Authorization")).toBe(false);
    ranges.push(headers.get("Content-Range")!);
    if(ranges.length===1)throw Error("lost");
    if(ranges.length===2){
      expect((init.body as Blob).size).toBe(0);
      if(!complete)return new Response(null,{status:308,headers:{Range:"bytes=0-262143"}});
    }else expect((init.body as Blob).size).toBe(pdf.size-262144);
    return Response.json({id:"synthetic_file"});
  });
  vi.stubGlobal("fetch",upload);
  expect(await uploadDevicePdf(pdf,"fixture",new AbortController().signal)).toBe("synthetic_file");
  expect(ranges).toEqual(["bytes 0-"+(pdf.size-1)+"/"+pdf.size,"bytes */"+pdf.size,
    ...(complete?[]:["bytes 262144-"+(pdf.size-1)+"/"+pdf.size])]);
  expect(upload.mock.calls.filter(([,init])=>init.method==="POST")).toHaveLength(1);
});

it.each(["","bytes=1-42","bytes=0-999999999"])("holds an unverified upload without starting another one (%s)",async range=>{
  const upload=vi.fn(async(_url:string,init:RequestInit)=>init.method==="POST"?new Response(null,{headers:{location}}):
    new Response(null,{status:308,headers:range?{Range:range}:{}}));
  vi.stubGlobal("fetch",upload);
  await expect(uploadDevicePdf(file(),"fixture",new AbortController().signal)).rejects.toThrow();
  expect(upload).toHaveBeenCalledTimes(range?2:3);
});

it("keeps a confirmed prefix when the next chunk is lost before any further bytes arrive",async()=>{
  const pdf=new File(["%PDF-",new Uint8Array(9*1024*1024)],"chunks.pdf");
  const ranges:string[]=[];
  const upload=vi.fn(async(_url:string,init:RequestInit)=>{
    if(init.method==="POST")return new Response(null,{headers:{location}});
    ranges.push(new Headers(init.headers).get("Content-Range")!);
    if(ranges.length===2)throw Error("interrupted");
    if(ranges.length===4)return Response.json({id:"synthetic_ok"});
    return new Response(null,{status:308,headers:{Range:"bytes=0-8388607"}});
  });
  vi.stubGlobal("fetch",upload);
  expect(await uploadDevicePdf(pdf,"fixture",new AbortController().signal)).toBe("synthetic_ok");
  const tail="bytes 8388608-"+(pdf.size-1)+"/"+pdf.size;
  expect(ranges).toEqual(["bytes 0-8388607/"+pdf.size,tail,"bytes */"+pdf.size,tail]);
});
