import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {accountKey,boundNotice,watchUrl,noticeHash,type Watch,type Progress} from "./quiz-notice";
import {observeQuizNotices,update} from "../../app/quiz-notice";
import {api,checkConnection,tabHeaders} from "./api";

vi.mock("./api",()=>({checkConnection:vi.fn(async()=>{}),sessionLostEvent:"lost",api:vi.fn(),tabHeaders:vi.fn(()=>({"X-Margin-Session":"test"}))}));
const conn=JSON.stringify(["test@example.invalid","epoch"]);
let w:Watch,key:string,state:Progress,hidden:boolean;
type Result={title:string;url:string};
const seen:Result[]=[];
const show=(n:Result)=>{seen.push(n);return true};
const store=(v:Watch)=>localStorage.setItem(key,JSON.stringify(v));
const send=(s=state,present=show)=>update(key,w,s,conn,present,()=>true);
const load=()=>JSON.parse(localStorage.getItem(key)??"null");
const device=(register:()=>Promise<unknown>)=>{
  vi.stubGlobal("location",{origin:"https://example.invalid"});
  vi.stubGlobal("Notification",{permission:"granted"});
  Object.assign(window,{Notification});
  Object.assign(navigator,{serviceWorker:{getRegistration:register}});
};
const active=(showNotification:()=>Promise<void>)=>({active:{scriptURL:location.origin+"/quiz-notice.js"},
  scope:location.origin+"/quiz-alerts/",showNotification});
beforeEach(async()=>{
  seen.length=0;
  w={id:"job",doc:"file A",bank:"bank",protocol:"v7",generation:crypto.randomUUID(),last:Date.now(),expires:Date.now()+60000};
  key=await accountKey(conn)+w.id;
  state={id:w.id,kind:"quiz",protocol:w.protocol,bankRevision:w.bank,state:"ready",finished:Date.now(),
    delivery:{visible:2,gradable:2,assigned:2,visibleAssigned:2}};
  const data:Record<string,string>=Object.create(null);
  vi.stubGlobal("localStorage",Object.create({
    getItem:(k:string)=>data[k]??null,removeItem(this:Record<string,string>,k:string){delete data[k];delete this[k]},
    setItem(this:Record<string,string>,k:string,v:string){data[k]=v;this[k]=v}
  }));
  let tail=Promise.resolve();
  vi.stubGlobal("navigator",{locks:{request:(_key:string,run:()=>void)=>tail=tail.then(run)}});
  vi.stubGlobal("window",new EventTarget());
  hidden=false;
  vi.stubGlobal("document",Object.defineProperty(new EventTarget(),"hidden",{get:()=>hidden}));
  store(w);
});
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks()});

it("standalone defers a hidden alert and two tabs deliver only one visible link",async()=>{
  hidden=true;
  await send();
  expect(load().last).toBe(0);
  expect(seen).toHaveLength(0);
  hidden=false;
  await Promise.all([send(),send()]);
  expect(seen.map(n=>n.url)).toEqual([watchUrl(w)+noticeHash+w.generation]);
  expect(load()).toBeNull();
  const url=new URL(seen[0].url,"https://example.invalid");
  const prefix=await accountKey(conn);
  expect(boundNotice(url.hash,prefix,url.search)?.bank).toBe(w.bank);
  expect(boundNotice(url.hash,prefix+"other",url.search)).toBeUndefined();
  expect(boundNotice(url.hash,prefix,url.search+"&op=other")).toBeUndefined();
  localStorage.removeItem("margin:quiz-link:"+w.generation);
  expect(boundNotice(url.hash,prefix,url.search)).toBeUndefined();
});

it("standalone waits on hold or stale sequence and drops stop without announcing",async()=>{
  store({...w,sequence:8});
  await send({...state,sequence:7});
  await send({...state,sequence:8,bankRevision:"another"});
  await send({...state,sequence:8,providerIdentityHold:true});
  expect(load()).toBeTruthy();
  await send({...state,sequence:9,state:"stopped"});
  expect(load()).toBeNull();
  store({...w,expires:0});
  await send();
  expect(seen).toHaveLength(0);
});
it("standalone distinguishes partial, held and an unavailable visible slot",async()=>{
  await send(state,()=>false);
  expect(load().last).toBe(0);
  await send({...state,state:"partial"});
  expect(seen[0].title).toContain("một phần");
  store(w);
  await send({...state,state:"held"});
  expect(seen[1].title).toContain("bị giữ");
});
it("standalone checks cancellation after verifying the account and keeps watches without locks",async()=>{
  vi.mocked(checkConnection).mockImplementationOnce(async()=>{localStorage.removeItem(key)});
  await send();
  expect(checkConnection).toHaveBeenCalledWith(conn);
  expect(load()).toBeNull();
  store(w);vi.stubGlobal("navigator",{});
  await send();
  expect(load()).toEqual(w);
  expect(seen).toHaveLength(0);
});
it.each(["cancel","replace","expire","visible"] as const)("standalone rechecks after pending worker lookup · %s",async mode=>{
  hidden=true;
  const posted=vi.fn(async()=>{});
  const next={...w,generation:crypto.randomUUID()};
  device(async()=>{
    if(mode==="cancel")localStorage.removeItem(key);
    if(mode==="replace")store(next);
    if(mode==="expire")store({...w,expires:1});
    if(mode==="visible")hidden=false;
    return active(posted);
  });
  await send();
  expect(posted).not.toHaveBeenCalled();
  expect(seen).toHaveLength(mode==="visible"?1:0);
  if(mode==="replace"){
    expect(load()).toEqual(next);
    await update(key,next,state,conn,show,()=>true);
    expect(posted).toHaveBeenCalledTimes(1);
  }
});
it("standalone keeps failed device delivery for a visible tab",async()=>{
  hidden=true;
  device(async()=>active(async()=>{throw Error("failed")}));
  await send();
  expect(load().last).toBe(0);
  hidden=false;
  await send();
  expect(seen).toHaveLength(1);
});
it("standalone cannot duplicate a pending device send on a second channel",async()=>{
  hidden=true;
  let ack!:()=>void;
  const posted=vi.fn(()=>new Promise<void>(resolve=>{ack=resolve}));
  device(async()=>active(posted));
  const pending=send();
  await vi.waitFor(()=>expect(posted).toHaveBeenCalledTimes(1));
  expect(posted).toHaveBeenCalledWith("Margin",expect.objectContaining({data:{url:watchUrl(w)+noticeHash+w.generation}}));
  hidden=false;
  await send();
  expect(seen).toHaveLength(0);
  ack();await pending;
  expect(load()).toBeNull();
});

it.each([true,false])("standalone only consumes a displayed first notice, close observer = %s",async close=>{
  store({...w,last:0});
  const second={...w,id:"job2",bank:"bank2",last:0,generation:crypto.randomUUID()};
  const other=await accountKey("different-login")+w.id;
  localStorage.setItem(key+"2",JSON.stringify(second));
  localStorage.setItem(other,JSON.stringify({...w,last:0}));
  vi.mocked(api).mockImplementation(async path=>{
    if(path==="/api/auth/me")return {email:"test@example.invalid",connectedAt:"epoch"};
    if(path==="/api/ai"+watchUrl(w))return state;
    if(path==="/api/ai"+watchUrl(second))return {...state,id:second.id,bankRevision:second.bank,state:"partial"};
    throw Error("Unexpected call");
  });
  let visible="";
  const display=(n:Result)=>{visible=n.url;return show(n)};
  const clear=()=>{visible=""};
  let dispose=observeQuizNotices(display,clear);
  try{
    await vi.waitFor(()=>expect(api).toHaveBeenCalledWith("/api/ai"+watchUrl(second)));
    expect(visible).toBe(watchUrl(w)+noticeHash+w.generation);
    expect(seen).toHaveLength(1);
    expect(localStorage.getItem(key+"2")).toBeTruthy();
    clear();
    if(close){dispose();dispose=observeQuizNotices(display,clear)}
    else window.dispatchEvent(new CustomEvent("margin:quiz-check"));
    await vi.waitFor(()=>expect(seen).toHaveLength(2));
    expect(visible).toBe(watchUrl(second)+noticeHash+second.generation);
    expect(localStorage.getItem(key+"2")).toBeNull();
    expect(localStorage.getItem(other)).toBeTruthy();
    expect(vi.mocked(api).mock.calls.every(call=>call.length===1&&
      ["/api/auth/me","/api/ai"+watchUrl(w),"/api/ai"+watchUrl(second)].includes(String(call[0])))).toBe(true);
    expect(tabHeaders).toHaveBeenCalled();
    window.dispatchEvent(new Event("lost"));
    expect(visible).toBe("");
  }finally{dispose()}
});

it("standalone aborts a late GET on logout and leaves the other generation intact",async()=>{
  store({...w,last:0});
  let done!:(s:Progress)=>void;
  const response=new Promise<Progress>(resolve=>{done=resolve});
  vi.mocked(api).mockImplementation(async path=>path==="/api/auth/me"?{email:"test@example.invalid",connectedAt:"epoch"}:response);
  const dispose=observeQuizNotices(show,()=>{});
  try{
    await vi.waitFor(()=>expect(api).toHaveBeenCalledWith("/api/ai"+watchUrl(w)));
    window.dispatchEvent(new Event("lost"));
    done(state);
    await new Promise(resolve=>setTimeout(resolve,10));
    expect(seen).toEqual([]);
    expect(load().generation).toBe(w.generation);
  }finally{dispose()}
});
it("standalone does not consume a watch when the device constructor rejects synchronously",async()=>{
  hidden=true;
  const blocked=class {static permission="granted";constructor(){throw Error("unavailable")}};
  vi.stubGlobal("Notification",blocked);
  Object.assign(window,{Notification:blocked});
  await send();
  expect(load().last).toBe(0);
  expect(seen).toHaveLength(0);
});
