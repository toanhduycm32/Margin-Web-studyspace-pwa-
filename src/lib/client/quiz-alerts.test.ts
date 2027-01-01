import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {accountKey,watchUrl,type Watch,type Progress} from "./quiz-notice";
import {observeQuizNotices,update} from "../../app/quiz-notice";
import {api,checkConnection,tabHeaders} from "./api";

vi.mock("./api",()=>({checkConnection:vi.fn(async()=>{}),sessionLostEvent:"lost",api:vi.fn(),tabHeaders:vi.fn(()=>({"X-Margin-Session":"test"}))}));

const conn=JSON.stringify(["test@example.invalid","epoch"]);
let w:Watch,key:string,state:Progress;
let hidden:boolean;
const seen:{title:string;url:string}[]=[];
beforeEach(async()=>{
  seen.length=0;
  w={id:"job",doc:"file A",bank:"bank",protocol:"v7",last:Date.now(),expires:Date.now()+60000};
  key=await accountKey(conn)+w.id;
  state={id:w.id,kind:"quiz",protocol:w.protocol,bankRevision:w.bank,state:"ready",finished:Date.now(),
    delivery:{visible:2,gradable:2,assigned:2,visibleAssigned:2}};
  const entries=new Map<string,string>();
  vi.stubGlobal("localStorage",{getItem:(k:string)=>entries.get(k)??null,setItem:(k:string,v:string)=>entries.set(k,v),
    removeItem:(k:string)=>entries.delete(k)});
  localStorage.setItem(key,JSON.stringify(w));
  const target=new EventTarget();
  target.addEventListener("margin:quiz-result",e=>seen.push((e as CustomEvent).detail));
  vi.stubGlobal("window",target);
  hidden=true;
  vi.stubGlobal("document",{get hidden(){return hidden}});
});
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks()});

it("standalone hidden Quiz preserves an in-app alert for the visible tab exactly once",async()=>{
  await update(key,state,conn);
  expect(seen).toEqual([]);
  expect(JSON.parse(localStorage.getItem(key)!).last).toBe(0);
  hidden=false;
  await Promise.all([update(key,state,conn),update(key,state,conn)]);
  expect(seen.map(n=>n.url)).toEqual([watchUrl(w)]);
  expect(localStorage.getItem(key)).toBeNull();
});
it("standalone stopped, expired and mismatched watches cannot announce completion",async()=>{
  hidden=false;
  await update(key,{...state,bankRevision:"old"},conn);
  expect(localStorage.getItem(key)).toBeTruthy();
  await update(key,{...state,state:"stopped"},conn);
  expect(localStorage.getItem(key)).toBeNull();
  localStorage.setItem(key,JSON.stringify({...w,expires:0}));
  await update(key,state,conn);
  expect(seen).toEqual([]);
});
it("standalone visible partial result preserves the exact link and distinguishes incomplete work",async()=>{
  hidden=false;
  await update(key,{...state,state:"partial"},conn);
  expect(seen).toEqual([{title:expect.stringContaining("chưa hoàn tất"),url:watchUrl(w)}]);
});
it("standalone must recheck the login and ignore a canceled watch during readback",async()=>{
  hidden=false;
  vi.mocked(checkConnection).mockImplementationOnce(async()=>{localStorage.removeItem(key)});
  await update(key,state,conn);
  expect(checkConnection).toHaveBeenCalledWith(conn);
  expect(seen).toEqual([]);
});
it("standalone does not lose a hidden alert if the device cannot display it",async()=>{
  const blocked=class {static permission="granted";constructor(){throw Error("unavailable")}};
  vi.stubGlobal("Notification",blocked);
  Object.assign(window,{Notification:blocked});
  await update(key,state,conn);
  expect(localStorage.getItem(key)).toBeTruthy();
  expect(seen).toEqual([]);
});

it("standalone surviving tab reads only pinned watches, queues both outcomes and clears on logout",async()=>{
  const data=Object.create(null);
  const storage=Object.create({
    getItem:(k:string)=>data[k]??null,removeItem:(k:string)=>{delete data[k]},
    setItem:(k:string,v:string)=>{data[k]=v}
  });
  vi.stubGlobal("localStorage",new Proxy(storage,{
    ownKeys:()=>Object.keys(data),getOwnPropertyDescriptor:()=>({enumerable:true,configurable:true})
  }));
  vi.stubGlobal("document",Object.assign(new EventTarget(),{hidden:true}));
  const second={...w,id:"job2",last:Date.now()-30000};
  const other=await accountKey("different-login")+w.id;
  localStorage.setItem(key,JSON.stringify(w));
  localStorage.setItem(key+"2",JSON.stringify(second));
  localStorage.setItem(other,JSON.stringify({...w,last:0}));
  vi.mocked(api).mockImplementation(async path=>{
    if(path==="/api/auth/me")return {email:"test@example.invalid",connectedAt:"epoch"};
    if(path==="/api/ai"+watchUrl(w))return state;
    if(path==="/api/ai"+watchUrl(second))return {...state,id:second.id,state:"partial"};
    throw Error("Unexpected call");
  });
  let queue:{title:string;url:string}[]=[];
  const dispose=observeQuizNotices(value=>{queue=typeof value==="function"?value(queue):value});
  try{
    await update(key,state,conn);
    expect(queue).toHaveLength(0);
    Object.assign(document,{hidden:false});
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(()=>expect(queue.map(n=>n.url)).toEqual([watchUrl(w),watchUrl(second)]));
    expect(queue[1].title).toContain("chưa hoàn tất");
    expect(localStorage.getItem(other)).toBeTruthy();
    expect(vi.mocked(api).mock.calls).toEqual([["/api/auth/me"],["/api/ai"+watchUrl(w)],["/api/ai"+watchUrl(second)]]);
    expect(tabHeaders).toHaveBeenCalled();
    window.dispatchEvent(new Event("lost"));
    expect(queue).toEqual([]);
  }finally{dispose()}
});
it("standalone a granted background notification sends one link through the scoped worker",async()=>{
  const showNotification=vi.fn(async()=>{});
  vi.stubGlobal("location",{origin:"https://example.invalid"});
  vi.stubGlobal("navigator",{serviceWorker:{getRegistration:async()=>({
    active:{scriptURL:location.origin+"/quiz-notice.js"},showNotification
  })}});
  vi.stubGlobal("Notification",{permission:"granted"});
  Object.assign(window,{Notification});
  await update(key,state,conn);
  await update(key,state,conn);
  expect(showNotification).toHaveBeenCalledTimes(1);
  expect(showNotification).toHaveBeenCalledWith("Margin",expect.objectContaining({data:{url:watchUrl(w)}}));
  expect(localStorage.getItem(key)).toBeNull();
});
