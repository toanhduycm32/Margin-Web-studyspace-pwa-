"use client";
import {useEffect,useState} from "react";
import {api,sessionLostEvent,tabHeaders,checkConnection} from "@/lib/client/api";
import {accountKey,outcome,watchPrefix,watchUrl,type Progress,type Watch} from "@/lib/client/quiz-notice";

const eventName="margin:quiz-result";
type Notice={title:string;url:string};
function read(key:string):Watch|undefined{
  try{
    const item=JSON.parse(localStorage.getItem(key)??"null") as Watch|null;
    if(!item)return;
    if(!(item.expires>Date.now())){localStorage.removeItem(key);return}
    if(item.id&&item.protocol&&item.doc&&item.bank&&key.endsWith(":"+item.id))return item;
  }catch{}
}

async function update(key:string,s:Progress,connection:string){
  const apply=async()=>{
    const w=read(key);
    if(!w)return;
    const state=outcome(w,s);
    if(state==="ignore")return;
    if(state==="wait"){localStorage.setItem(key,JSON.stringify({...w,last:Date.now()}));return}
    if(state==="stop"){localStorage.removeItem(key);return}
    await checkConnection(connection);
    if(!read(key))return;
    localStorage.removeItem(key);
    const title=state==="ready"?"Bộ câu hỏi đã sẵn sàng":"Lượt tạo đã kết thúc. Hãy kiểm tra phần chưa hoàn tất.";
    const url=watchUrl(w);
    window.dispatchEvent(new CustomEvent<Notice>(eventName,{detail:{title,url}}));
    if(!("Notification" in window)||Notification.permission!=="granted")return;
    const tag="margin-quiz-"+w.id;
    try{
      const sw=await navigator.serviceWorker?.getRegistration("/quiz-alerts/");
      if(sw?.active?.scriptURL===location.origin+"/quiz-notice.js"){
        await sw.showNotification("Margin",{body:title,tag,data:{url}});
        return;
      }
    }catch{}
    try{
      const notice=new Notification("Margin",{body:title,tag});
      notice.onclick=()=>{window.focus();location.assign(url);notice.close()};
    }catch{}
  };
  if(navigator.locks)await navigator.locks.request(key,apply);
  else await apply();
}

export function QuizWatch({doc,study,connection}:{doc:string;study:Progress;connection:string}){
  const [enabled,setEnabled]=useState(false);
  const [hint,setHint]=useState("");
  useEffect(()=>{
    let live=true;
    void (async()=>{
      const key=await accountKey(connection)+study.id;
      if(!live)return;
      setEnabled(!!read(key));
      if(read(key))await update(key,study,connection);
    })().catch(()=>{});
    return ()=>{live=false};
  },[connection,study]);
  if(study.state!=="running"||!study.id||!study.protocol||!study.bankRevision)return null;
  async function toggle(){
    try{
      if(!study.id||!study.protocol||!study.bankRevision)return;
      const now=Date.now();
      const watch:Watch={doc,id:study.id,protocol:study.protocol,bank:study.bankRevision,last:now,expires:now+86400000};
      const permission=!enabled&&"Notification" in window&&Notification.permission==="default"
        ?Notification.requestPermission().catch(()=>"denied"):null;
      const key=await accountKey(connection)+study.id;
      if(enabled){localStorage.removeItem(key);setEnabled(false);setHint("");return}
      localStorage.setItem(key,JSON.stringify(watch));setEnabled(true);
      await permission;
      if("Notification" in window&&Notification.permission==="granted"){
        try{await navigator.serviceWorker?.register("/quiz-notice.js",{scope:"/quiz-alerts/"})}catch{}
        setHint("Đã bật thông báo cho lượt này.");
      }else setHint("Bạn sẽ thấy thông báo trong Margin khi kết thúc.");
    }catch{setHint("Không thể lưu tùy chọn thông báo trên trình duyệt này.")}
  }
  return <div className="quiz-watch">
    <p>Bạn có thể chuyển tab hoặc đóng trang này. Để nhận tin khi xong, hãy giữ một tab Margin mở.</p>
    <button aria-pressed={enabled} onClick={()=>void toggle()}>{enabled?"Tắt thông báo":"Báo khi tạo xong"}</button>
    {hint&&<p role="status">{hint}</p>}
  </div>;
}

// A second open Margin tab takes over only if the study page stops refreshing.
// Do not initiate a login or a new operation while observing a result.
export default function QuizNotice(){
  const [notice,setNotice]=useState<Notice|null>(null);
  useEffect(()=>{
    let busy=false,live=true;
    const receive=(event:Event)=>setNotice((event as CustomEvent<Notice>).detail);
    const clear=()=>setNotice(null);
    const poll=async()=>{
      if(!live||busy||!tabHeaders()["X-Margin-Session"])return;
      busy=true;
      try{
        const stale=Object.keys(localStorage).filter(key=>{
          if(!key.startsWith(watchPrefix))return false;
          const w=read(key);
          return w&&Date.now()-w.last>20000;
        });
        if(!stale.length)return;
        const a=await api<{email:string;connectedAt:string}>("/api/auth/me");
        if(!a.email||!a.connectedAt)return;
        const connection=JSON.stringify([a.email,a.connectedAt]);
        const prefix=await accountKey(connection);
        for(const key of stale){
          if(!live||!key.startsWith(prefix))continue;
          const w=read(key);
          if(!w||key!==prefix+w.id)continue;
          try{
            const state=await api<Progress>("/api/ai"+watchUrl(w));
            if(live)await update(key,state,connection);
          }catch{}
        }
      }catch{}finally{busy=false}
    };
    const timer=setInterval(poll,15000);
    window.addEventListener("focus",poll);
    window.addEventListener(eventName,receive);
    window.addEventListener(sessionLostEvent,clear);
    return ()=>{live=false;clearInterval(timer);window.removeEventListener("focus",poll);
      window.removeEventListener(eventName,receive);window.removeEventListener(sessionLostEvent,clear)};
  },[]);
  return notice?<aside role="status" className="quiz-toast"><a href={notice.url}>{notice.title} →</a>
    <button aria-label="Đóng thông báo" onClick={()=>setNotice(null)}>×</button></aside>:null;
}
