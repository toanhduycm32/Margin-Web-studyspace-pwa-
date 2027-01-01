"use client";
import {useEffect,useRef,useState} from "react";
import {flushSync} from "react-dom";
import {api,sessionLostEvent,tabHeaders,checkConnection} from "@/lib/client/api";
import {accountKey,outcome,titles,watchPrefix,watchUrl,validTime,linkPrefix,noticeHash,type Progress,type Watch} from "@/lib/client/quiz-notice";

const wake="margin:quiz-check";
type Notice={title:string;url:string;prefix:string};
type Present=(notice:Notice)=>boolean;

function read(key:string):Watch|undefined{
  try{
    const item=JSON.parse(localStorage.getItem(key)??"null") as Watch|null;
    if(item&&validTime(item)&&item.id&&item.protocol&&item.doc&&item.bank&&key.endsWith(":"+item.id))return item;
  }catch{}
}
function same(w:Watch,v:Watch|undefined){
  return !!v&&w.id===v.id&&w.generation===v.generation&&w.expires===v.expires&&
    w.bank===v.bank&&w.doc===v.doc&&w.protocol===v.protocol;
}
const write=(key:string,w:Watch)=>localStorage.setItem(key,JSON.stringify(w));
const session=()=>tabHeaders()["X-Margin-Session"];
// A GET never reserves a delivery. The generation observed before that GET
// must still own the key inside the short, synchronous browser lock.
async function snapshot(key:string){
  if(!navigator.locks)return;
  return navigator.locks.request(key,()=>{
    const w=read(key);
    if(!w||w.dispatching)return;
    if(!w.generation){w.generation=crypto.randomUUID();write(key,w)}
    return w;
  });
}
export async function update(key:string,w:Watch,s:Progress,connection:string,present:Present,live:()=>boolean){
  if(!navigator.locks||!w.generation||!same(w,read(key))||!live())return;
  const state=outcome(w,s);
  if(state==="ignore")return;
  let sw:ServiceWorkerRegistration|undefined;
  const device=()=>document.hidden&&w.last!==0&&"Notification" in window&&Notification.permission==="granted";
  if(state!=="wait"&&state!=="stop"&&device()){
    try{sw=await navigator.serviceWorker?.getRegistration("/quiz-alerts/")}catch{}
  }
  const prefix=await accountKey(connection);
  if(!live()||key!==prefix+w.id||!same(w,read(key)))return;
  await checkConnection(connection);
  const token=w.generation;
  let sent:Promise<void>|undefined;
  await navigator.locks.request(key,()=>{
    const v=read(key);
    if(!live()||!v||v.dispatching||!same(w,v)||outcome(v,s)!==state)return;
    const current={...v,sequence:s.sequence??v.sequence};
    if(state==="stop"){localStorage.removeItem(key);return}
    if(state==="wait"){write(key,{...current,last:Date.now()});return}
    const defer=()=>{
      if(same(current,read(key))&&current.last!==0)write(key,{...current,last:0});
    };
    if(document.hidden&&(!device()||v.last===0)){defer();return}
    const title=titles[state],url=watchUrl(w)+noticeHash+token,tag="margin-quiz-"+token;
    const link=linkPrefix+token;
    localStorage.setItem(link,JSON.stringify({prefix,watch:current}));
    if(!document.hidden){
      if(!present({title,url,prefix})){localStorage.removeItem(link);defer();return}
      if(same(current,read(key)))localStorage.removeItem(key);
      return;
    }
    // Persist uncertainty before the external effect. Never race an
    // unacknowledged device send with another device or an in-app banner.
    write(key,{...current,dispatching:true});
    try{
      if(sw?.active?.scriptURL===location.origin+"/quiz-notice.js"&&sw.scope===location.origin+"/quiz-alerts/"){
        sent=sw.showNotification("Margin",{body:title,tag,data:{url}});
      }else{
        const n=new Notification("Margin",{body:title,tag});
        n.onclick=()=>{window.focus();location.assign(url);n.close()};
        sent=Promise.resolve();
      }
    }catch{
      localStorage.removeItem(link);
      if(same(current,read(key)))write(key,{...current,last:0});
    }
  });
  if(sent){
    // An unresolved promise leaves the marker intact. A rejected registration
    // request did not display the notification and may defer to a visible tab.
    let failed=false;
    try{await sent}catch{failed=true}
    await navigator.locks.request(key,()=>{
      const v=read(key);
      if(!v?.dispatching||!same(w,v))return;
      if(!failed){localStorage.removeItem(key);return}
      localStorage.removeItem(linkPrefix+token);
      write(key,{...v,dispatching:false,last:0});
    });
  }
}

export function QuizWatch({doc,study,connection}:{doc:string;study:Progress;connection:string}){
  const [watching,setWatching]=useState<Watch>();
  const enabled=!!watching;
  const [hint,setHint]=useState("");
  const alive=useRef(false);
  useEffect(()=>{
    alive.current=true;
    const lost=()=>{alive.current=false;setWatching(undefined);setHint("")};
    window.addEventListener(sessionLostEvent,lost);
    return ()=>{alive.current=false;window.removeEventListener(sessionLostEvent,lost)};
  },[connection]);
  useEffect(()=>{
    let live=true;
    const refresh=async()=>{
      const key=await accountKey(connection)+study.id;
      if(!live||!alive.current)return;
      const w=read(key);
      setWatching(w);
      if(w&&study.state!=="running")window.dispatchEvent(new CustomEvent(wake,{detail:key}));
    };
    void refresh();
    window.addEventListener("storage",refresh);
    return ()=>{live=false;window.removeEventListener("storage",refresh)};
  },[connection,study]);
  if(study.state!=="running"||!study.id||!study.protocol||!study.bankRevision)return null;
  async function toggle(){
    try{
      if(!study.id||!study.protocol||!study.bankRevision||!alive.current)return;
      const key=await accountKey(connection)+study.id;
      if(!alive.current)return;
      if(enabled){
        const remove=()=>{
          const w=read(key);
          if(!watching||!same(watching,w))return;
          if(w?.generation)localStorage.removeItem(linkPrefix+w.generation);
          localStorage.removeItem(key);
        };
        if(navigator.locks)await navigator.locks.request(key,remove);else remove();
        setWatching(read(key));setHint("");return;
      }
      if(!navigator.locks){setHint("Trình duyệt này chưa hỗ trợ phối hợp thông báo giữa các tab. Hãy mở lại lượt để xem kết quả.");return}
      await checkConnection(connection);
      const watch:Watch={doc,id:study.id,protocol:study.protocol,bank:study.bankRevision,last:Date.now(),
        expires:Date.now()+86400000,generation:crypto.randomUUID(),sequence:study.sequence};
      await navigator.locks.request(key,()=>{
        if(!alive.current)return;
        if(!read(key))write(key,watch);
        setWatching(read(key));
      });
      if(!alive.current||!same(watch,read(key)))return;
      if("Notification" in window&&Notification.permission==="granted"){
        try{await navigator.serviceWorker?.register("/quiz-notice.js",{scope:"/quiz-alerts/"})}catch{}
      }
      if(!alive.current||!same(watch,read(key)))return;
      await checkConnection(connection);
      if(alive.current&&same(watch,read(key)))setHint("Giữ một tab Margin mở. Chỉ dùng thông báo thiết bị nếu bạn đã cấp quyền.");
    }catch{setHint("Không thể lưu tùy chọn thông báo trên trình duyệt này.")}
  }
  return <div className="quiz-watch">
    <p>Bạn có thể rời trang này. Để nhận tin trong 24 giờ tới, hãy giữ một tab Margin mở.</p>
    <button aria-pressed={enabled} onClick={()=>void toggle()}>{enabled?"Tắt thông báo":"Báo khi tạo xong"}</button>
    {hint&&<p role="status">{hint}</p>}
  </div>;
}

export function observeQuizNotices(present:Present,clear:()=>void){
  let busy=false,live=true,epoch=0,active="";
  const forced=new Set<string>();
  const reset=()=>{epoch++;active="";forced.clear();clear()};
  const poll=async()=>{
    if(!live||busy||!navigator.locks)return;
    const header=session();
    if(!header){reset();return}
    const start=epoch;
    const valid=()=>live&&start===epoch&&!!header&&session()===header;
    busy=true;
    try{
      const keys=Object.keys(localStorage);
      for(const key of keys){
        if(!key.startsWith(linkPrefix)&&!key.startsWith(watchPrefix))continue;
        try{
          const raw=localStorage.getItem(key);
          if(!raw)continue;
          const item=JSON.parse(raw);
          const entry=key.startsWith(linkPrefix)?item?.watch:item;
          if(entry?.expires<=Date.now())await navigator.locks.request(key,()=>{
            if(localStorage.getItem(key)===raw)localStorage.removeItem(key);
          });
        }catch{/* One stale entry must not prevent the other watches. */}
      }
      const stale=keys.filter(key=>{
        if(!key.startsWith(watchPrefix))return false;
        const w=read(key);
        return w&&!w.dispatching&&(forced.has(key)||(w.last===0?!document.hidden:Date.now()-w.last>20000));
      });
      if(!stale.length&&!active)return;
      const a=await api<{email:string;connectedAt:string}>("/api/auth/me");
      if(!valid())return;
      if(!a.email||!a.connectedAt){reset();return}
      const connection=JSON.stringify([a.email,a.connectedAt]);
      const prefix=await accountKey(connection);
      if(!valid())return;
      if(active&&prefix!==active){reset();return}
      for(const key of stale){
        if(!valid()||!key.startsWith(prefix))continue;
        forced.delete(key);
        const w=await snapshot(key);
        if(!valid()||!w||key!==prefix+w.id)continue;
        try{
          const state=await api<Progress>("/api/ai"+watchUrl(w));
          await update(key,w,state,connection,n=>{
            if(active||!valid()||document.hidden||!present(n))return false;
            active=prefix;
            return true;
          },valid);
        }catch{}
      }
    }catch{if(active)reset()}finally{busy=false}
  };
  const visible=()=>{if(!document.hidden)void poll()};
  const changed=(e:StorageEvent)=>{
    if(e.key?.startsWith(watchPrefix)&&e.newValue&&read(e.key)?.last===0)visible();
  };
  const check=(e:Event)=>{
    const key=(e as CustomEvent<string>).detail;
    if(key)forced.add(key);
    else active="";
    visible();
  };
  document.addEventListener("visibilitychange",visible);
  window.addEventListener("storage",changed);
  const timer=setInterval(poll,15000);
  window.addEventListener("focus",poll);
  window.addEventListener(wake,check);
  window.addEventListener(sessionLostEvent,reset);
  void poll();
  return ()=>{live=false;clearInterval(timer);window.removeEventListener("focus",poll);
    window.removeEventListener("storage",changed);
    document.removeEventListener("visibilitychange",visible);
    window.removeEventListener(wake,check);window.removeEventListener(sessionLostEvent,reset)};
}

export default function QuizNotice(){
  const [notice,setNotice]=useState<Notice>();
  const link=useRef<HTMLAnchorElement>(null);
  useEffect(()=>observeQuizNotices(n=>{
    if(link.current||document.hidden)return false;
    flushSync(()=>setNotice(n));
    const anchor=link.current as HTMLAnchorElement|null;
    if(anchor?.isConnected&&anchor.getAttribute("href")===n.url&&!document.hidden)return true;
    flushSync(()=>setNotice(undefined));
    return false;
  },()=>setNotice(undefined)),[]);
  return notice?<aside role="status" className="quiz-toast"><a ref={link} href={notice.url}>{notice.title} →</a>
    <button aria-label="Đóng thông báo" onClick={()=>{
      setNotice(undefined);
      window.dispatchEvent(new CustomEvent(wake));
    }}>×</button></aside>:null;
}
