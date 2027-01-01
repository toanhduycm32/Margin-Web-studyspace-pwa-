"use client";
import "./quiz.css";
import {accountKey,boundNotice,completion,noticeHash,outcome,titles} from "@/lib/client/quiz-notice";
import {QuizWatch} from "../quiz-notice";
import {learnerStem,quizRoles,repeatedExplanation,technicalNote} from "@/lib/shared/quiz-display";
import { useEffect, useRef, useState } from "react";
import {explainGaps,type JobState,type Attempt} from "@/lib/client/study-gaps";
import { beginScope, forgetBegin, pendingBegin, rememberBegin, lastQuestion, practiceKey, rememberQuestion, restorePractice, savePractice, type Practice } from "@/lib/client/study-session";
import { api, checkConnection, sessionLostEvent } from "@/lib/client/api";

type Card={gradeReason?:string;fenced?:boolean;id:string;stem:string;role:string;format:string;count:number|null;options:{id:string;text:string}[];
  gradable?:boolean;extra?:boolean;authorId?:string|null;hasSource?:boolean;sourceWarningIds?:string[];variant?:string;explanation?:string;pages?:number[];
  rationales?:{id:string;rationale:string}[]};
type Preview={source?:string;preview:string;target:number;independent:number;clinical:boolean;warnings:string[];advisory?:boolean;counts:Record<string,number>;regions:{page:number;line:number;title:string;level:number;match:string}[];missing:{page:number;line:number;kind:string}[]};
type Study={authoring?:"og1";kind?:"quiz"|"summary";scheduler?:Scheduler;recoveredBook?:{text:string;pages:number[]}[];started?:number;finished?:number|null;versions?:{id:string;created:number;kind:string}[];sequence?:number;driveRevision?:string;bankRevision?:string;protocol?:string;readOnly?:boolean;legacy?:{id:string;created:number;kind:string}[];heldIds?:{id:string;reason:string}[];id?:string;state:string;summary?:{text:string;pages:number[]}[];questions?:Card[];held?:number;
  sourceRevision?:string;reviewHeld?:number;mechanical?:boolean;
  layers?:{id:string;phase:string;state:string;reason?:string}[];history?:{question:string;score:number;at:number}[];
  quality?:{allocation:{target:number};approved:number;published:number;held:number;repair:number;review:number;pending:number;
    roles:{role:string;target:number;approved:number;published:number}[]};
  studyProducts?:{quiz:string;summary:string};
  delivery?:{gradableAssigned?:number;limitedPackets?:number;fenced?:number;assigned:number;received:number;saved:number;visible:number;visibleAssigned:number;gradable:number;extra:number;modelNotConfirmed:number};
  canContinue?:boolean;canStop?:boolean;canSummarizeSaved?:boolean;canCompactSummary?:boolean;canAddQuiz?:boolean;providerIdentityHold?:boolean};
type Review={score:number;key:string[];explanation:string;sources:{id:string;page:number;line?:number;offset?:number;text:string;headings:string[]}[];
  reviews?:{id:string;rationale:string;sources:string[];proofs?:{source:string;quote:string}[]}[]};

type Scheduler={reason?:string|null;message?:string|null;active?:number;legacyRetained?:number;rolling?:number;
  unconfirmed?:number;rpm?:number;ceiling?:number;cooldown?:number};
type Journal={id?:string;bankRevision?:string;scheduler?:Scheduler;layers?:JobState[];attempts?:Attempt[];
  scopes?:{id:string;read?:string[];used?:string[];gaps?:string[];disputed?:string[]}[];
  timeline?:{kind:string;at:number;detail:string}[]};
function journalNotes(data:Journal,display?:{at:number;questions:string[];paragraphs:number}){
  const phases=data.timeline??[];
  const events=new Map<string,Map<string,{at:number;fields:Record<string,unknown>}>>();
  for(const event of phases){
    try{
      const fields=JSON.parse(event.detail);
      if(typeof fields?.token!=="string")continue;
      let trace=events.get(fields.token);
      if(!trace){trace=new Map();events.set(fields.token,trace)}
      trace.set(event.kind,{at:event.at,fields});
    }catch{/* The downloaded timeline retains any undecodable record. */}
  }
  const measurements=Array.from(events,([token,trace])=>{
    const claim=trace.get("claim"),intent=trace.get("intent"),fetch=trace.get("fetch"),
      capture=trace.get("received"),persist=trace.get("persist");
    return {token,task:intent?.fields.task??claim?.fields.task,role:intent?.fields.lane,ids:intent?.fields.ids,
      outputGate:intent?.fields.outputGate,promptHash:intent?.fields.promptHash,
      queuedMs:claim?.fields.wait,intentAt:intent?.at,transportStartAt:fetch?.fields.start,
      acknowledgedAt:fetch?.at,firstContentMs:capture?.fields.firstContentMs,capturedAt:capture?.at,
      savedAt:persist?.at,lateAt:trace.get("late")?.at,issue:persist?.fields.issue,
      inputBytes:intent?.fields.bytes,outputBytes:capture?.fields.bytes,characters:capture?.fields.characters,
      inputTokens:capture?.fields.inputTokens,completionTokens:capture?.fields.completionTokens};
  });
  return {display,observedAt:Date.now(),measurements,events:Object.fromEntries(["intent","fetch","received","persist","late"].map(k=>
    [k,phases.filter(e=>e.kind===k).length])),
    units:{attemptBytes:"UTF-8 input bytes",received:"output bytes and Unicode characters",
      inputTokens:"provider prompt tokens",completionTokens:"provider output tokens",unknown:"null or absent"},
    coverage:data.scopes?.map(s=>({task:s.id,declaredRead:s.read?.length,usedInFacts:s.used?.length,
      gaps:s.gaps?.length,disputed:s.disputed?.length,usedAndGap:s.used?.filter(id=>s.gaps?.includes(id))})),
    meaning:"read = tác giả khai đã đọc, used = nguồn của dữ kiện, gaps = vùng chưa xác nhận, disputed = nguồn đã dùng cần đối soát. Không cộng các cột."};
}

function PracticePanel({question,storage,connection,url,op,bank,readOnly,sourceLink,refresh,hidden,blocked}:{
  question:Card;storage:string;connection:string;url:string;op:string;bank?:string;readOnly:boolean;
  sourceLink:(page:number,row?:{line?:number;offset?:number})=>string;refresh:()=>void;hidden:boolean;blocked:boolean
}){
  const [draft,setDraft]=useState<Practice>({choices:[]});
  const [ready,setReady]=useState(false);
  const [pending,setPending]=useState(false);
  const [message,setMessage]=useState("");
  const [reply,setReply]=useState<Review|null>(null);
  const alive=useRef(false);
  const options=JSON.stringify(question.options.map(o=>o.id));
  useEffect(()=>{
    alive.current=true;
    try{
      if(storage){
        setDraft(restorePractice(storage,question.id,JSON.parse(options)));
        rememberQuestion(storage,question.id);
      }
      setReady(true);
    }catch{setReady(false);setMessage("Chưa mở được bản nháp trên thiết bị. Hãy kiểm tra bộ nhớ và lịch sử trước khi nộp.")}
    return ()=>{alive.current=false};
  },[storage,question.id,options]);
  const picked=draft.choices;
  function save(next:Practice){
    if(storage){
      try{
        const previous=restorePractice(storage,question.id,JSON.parse(options));
        if(previous.attempt!==draft.attempt||previous.score!==draft.score||
          JSON.stringify(previous.choices)!==JSON.stringify(picked)){
          setReady(false);setMessage("Bài làm đã đổi ở thẻ khác. Hãy mở lại câu này.");return false;
        }
        savePractice(storage,question.id,next);
      }catch{setMessage("Chưa lưu được bài làm. Kiểm tra bộ nhớ thiết bị trước khi thử lại.");return false}
    }
    setDraft(next);setMessage("");return true;
  }
  async function grade(){
    if(!ready||pending||readOnly||blocked||!picked.length||question.gradable===false)return;
    const intent=draft.attempt||crypto.randomUUID();
    if(!save({...draft,attempt:intent}))return;
    setPending(true);
    try{
      await checkConnection(connection);
      if(!alive.current)return;
      const review=await api<Review>(url,{method:"POST",body:JSON.stringify({action:"answer",op,
        bank,question:question.id,attempt:intent,choices:picked})});
      if(!alive.current)return;
      setReply(review);setDraft({choices:picked,attempt:intent,score:review.score});
      if(storage)try{
        const latest=restorePractice(storage,question.id,JSON.parse(options));
        if(latest.attempt===intent)savePractice(storage,question.id,{choices:picked,attempt:intent,score:review.score});
      }catch{setMessage("Điểm đã ghi trên máy chủ. Chưa cập nhật được bản lưu ở thiết bị.")}
      refresh();
    }catch{if(alive.current){
      setMessage("Chưa xác nhận được điểm. Kiểm tra lịch sử hoặc tra lại bằng đúng mã nộp.");
      refresh();
    }}
    finally{if(alive.current)setPending(false)}
  }
  const displayed=question.options;
  return <div className="practice-body" hidden={hidden}>
    {message&&<p role="alert">{message}</p>}
    {!reply&&draft.attempt&&<p role="status">{draft.score===undefined?"Đang giữ nguyên lựa chọn và mã nộp chưa xác nhận.":"Điểm đã lưu · "+draft.score+"/1"}</p>}
      <h2>{learnerStem(question.stem)}</h2>
      {question.variant&&<p>{question.variant==="repeated-author-id"?"Câu được gửi lặp.":"Có nhiều phiên bản khác nhau cho cùng vị trí."}</p>}
      {question.hasSource===false&&!question.sourceWarningIds?.length&&<p>Chưa xác định được đầy đủ liên kết nguồn.</p>}
      {question.gradable===false?<p>{question.gradeReason??"Chưa chấm được câu này vì khóa đáp án thiếu hoặc có nhiều bản khác nhau."}</p>:
        <p>{question.format==="single_best"?"Chọn một phương án":question.format==="select_n"?"Chọn đúng "+question.count+" phương án":"Chọn tất cả phương án đúng"}</p>}
      <div className="quiz-options">{displayed.map((o,n)=><label className={"quiz-option"+(picked.includes(o.id)?" selected":"")+(reply?.key.includes(o.id)?" correct":reply&&picked.includes(o.id)?" wrong":"")} key={o.id}>
        <input type={question.format==="single_best"?"radio":"checkbox"} name="study-answer" checked={picked.includes(o.id)}
          disabled={pending||!!reply||readOnly||!!draft.attempt||!ready||blocked||question.gradable===false} onChange={()=>{save({choices:question.format==="single_best"?[o.id]:
            picked.includes(o.id)?picked.filter(x=>x!==o.id):[...picked,o.id]});}}/>
        <span className="quiz-letter">{String.fromCharCode(65+n)}</span><span>{o.text}
          {(reply||question.gradable===false)&&question.sourceWarningIds?.includes(o.id)&&
            <span className="quiz-warning">Thiếu một phần hoặc toàn bộ nguồn cho lựa chọn này.</span>}
          {question.gradable===false&&question.options.length===5&&repeatedExplanation(o.text,question.explanation)&&
            <span className="quiz-warning">Nội dung đã lưu trùng với lời giải.</span>}
        </span>
        {reply&&<small>{reply.key.includes(o.id)?"Đúng":picked.includes(o.id)?"Sai":""}</small>}</label>)}</div>
      {reply?<div role="status" className="answer-explanation"><strong>{reply.score?"Chính xác":"Xem lại các lựa chọn"}</strong>
        {question.format==="select_all"&&(reply.key.length<2||reply.key.length>3)&&<p>Khóa đã lưu nằm ngoài chuẩn hai hoặc ba đáp án đúng. Điểm vẫn tính theo khóa này.</p>}
        {technicalNote(reply.explanation??"")?<details><summary>Ghi chú đối chiếu</summary><p>{reply.explanation}</p></details>:<p>{reply.explanation}</p>}
        {question.options.map((option,number)=>{
          const review=reply.reviews?.find(item=>item.id===option.id);
          return <details key={option.id}><summary>Phương án {String.fromCharCode(65+number)} · {reply.key.includes(option.id)?"Đúng":"Sai"}</summary>
            <p>{review?.rationale||"Chưa có lý do cho lựa chọn này."}</p>
            {review&&!review.sources.length&&!question.sourceWarningIds?.includes(option.id)&&<p>Chưa có nguồn riêng.</p>}
            {review&&reply.sources.filter(anchor=>review.sources.includes(anchor.id)).map(anchor=><p key={anchor.id}><a href={sourceLink(anchor.page,anchor)} target="_blank" rel="noreferrer">Trang {anchor.page}</a> · {review.proofs?.find(proof=>proof.source===anchor.id)?.quote??anchor.text}</p>)}
          </details>;
        })}
        <details><summary>Căn cứ trong PDF</summary>{reply.sources.map(a=><p key={a.id}><a href={sourceLink(a.page,a)} target="_blank" rel="noreferrer">Trang {a.page}</a> · {a.headings.join(" / ")} · {a.text}</p>)}</details>
      </div>:!readOnly&&question.gradable!==false&&<button onClick={()=>void grade()} disabled={!ready||blocked||pending||!picked.length||(question.count!==null&&picked.length!==question.count)}>{pending?"Đang kiểm tra…":draft.attempt?"Xem lại kết quả cùng mã nộp":"Chấm điểm"}</button>}
      {question.gradable===false&&<details><summary>Xem lời giải và nguồn đã lưu</summary>
        {question.explanation&&<p>{question.explanation}</p>}
        {question.options.map((option,i)=><p key={option.id}>Phương án {String.fromCharCode(65+i)} · {question.rationales?.find(r=>r.id===option.id)?.rationale||"Chưa có lý do."}</p>)}
        {question.pages?.map(page=><a key={page} href={sourceLink(page)} target="_blank" rel="noreferrer">Trang {page} </a>)}
      </details>}
    {draft.score!==undefined&&!readOnly&&<button disabled={pending||blocked||!ready} onClick={()=>{
      if(save({choices:[]}))setReply(null);
    }}>Làm lại câu này</button>}
  </div>;
}

export default function StudyPage() {
  const [doc,setDoc]=useState("");
  const [kind,setKind]=useState("quiz");
  const [connected,setConnected]=useState(false);
  const [study,setStudy]=useState<Study|null>(null);
  const [message,setMessage]=useState("");
  const [pending,setPending]=useState(false);
  const [selectedQuestion,setSelectedQuestion]=useState<string|null>(null);
  const [owner,setOwner]=useState("");
  const [refresh,setRefresh]=useState(0);
  const [loadError,setLoadError]=useState("");
  const [checkingLink,setCheckingLink]=useState(false);
  const [linkError,setLinkError]=useState(false);
  const connection=useRef("");
  const current=useRef("");
  const display=useRef<{at:number;questions:string[];paragraphs:number}|undefined>(undefined);
  const [journalError,setJournalError]=useState("");
  const [maximum,setMaximum]=useState(0);
  const [view,setView]=useState("summary");
  const [protocol,setProtocol]=useState("");
  const [archive,setArchive]=useState("");
  const [opened,setOpened]=useState("");
  const [creating,setCreating]=useState(false);
  const [preview,setPreview]=useState<Preview|null>(null);
  const [edits,setEdits]=useState<{page:number;line:number;use:string}[]>([]);
  const [limit,setLimit]=useState<number>();
  const baseUrl="/api/ai/study?id="+encodeURIComponent(doc)+"&kind="+kind+(protocol?"&protocol="+encodeURIComponent(protocol):"");
  const url=baseUrl+(archive?"&legacy="+encodeURIComponent(archive):opened?"&op="+encodeURIComponent(opened):"");
  useEffect(()=>{
    const search=new URLSearchParams(window.location.search);
    setOpened(search.get("op")??"");setProtocol(search.get("protocol")??"");setArchive(search.get("legacy")??"");
    const product=search.get("kind")==="summary"?"summary":"quiz";
    setDoc(search.get("id")??"");setKind(product);setView(product);
    let alive=true;
    const disconnect=()=>{
      if(!alive)return;
      setCheckingLink(false);
      alive=false;connection.current="";current.current="";setConnected(false);setOwner("");setStudy(null);
      setPreview(null);setGapReport(undefined);setMessage("Phiên đã đổi. Đăng nhập lại để mở học liệu.");
    };
    window.addEventListener(sessionLostEvent,disconnect);
    api<{email:string;connectedAt:string}>("/api/auth/me").then(async account=>{
      if(!alive)return;
      if(!account.email||!account.connectedAt){disconnect();return}
      connection.current=JSON.stringify([account.email,account.connectedAt]);
      const label=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(account.email));
      if(!alive)return;
      setOwner(Array.from(new Uint8Array(label),n=>n.toString(16).padStart(2,"0")).join(""));setConnected(true);
    }).catch(()=>{if(alive)disconnect()});
    return ()=>{alive=false;connection.current="";window.removeEventListener(sessionLostEvent,disconnect);};
  },[]);
  function pinOperation(id:string,product:string,confirmed?:string){
    const target=new URL(window.location.href);
    target.searchParams.set("op",id);target.searchParams.set("kind",product);
    const hash=target.hash;
    if(confirmed||hash.startsWith(noticeHash)&&id!==opened)target.hash="";
    window.history.replaceState(window.history.state,"",target);
    if(confirmed)forgetBegin(confirmed,hash);
    current.current=id;setOpened(id);setKind(product);
  }
  useEffect(()=>{
    if (!connected||!doc||pending) return;
    const abort=new AbortController();
    const recheck=()=>{
      if(window.location.hash.startsWith(noticeHash)&&!document.hidden){
        abort.abort();setCheckingLink(true);setRefresh(v=>v+1);
      }
    };
    window.addEventListener("focus",recheck);
    window.addEventListener("pageshow",recheck);
    window.addEventListener("hashchange",recheck);
    document.addEventListener("visibilitychange",recheck);
    let timer: ReturnType<typeof setTimeout>;
    async function poll(){
      const hash=window.location.hash;
      const notice=hash.startsWith(noticeHash);
      const recovering=protocol&&!archive&&hash.startsWith("#margin-begin=");
      try {
        const prefix=notice?await accountKey(connection.current):"";
        if(notice){
          if(!opened||archive||kind!=="quiz"||!boundNotice(hash,prefix,window.location.search))throw Error();
          await checkConnection(connection.current);
        }
        const key=recovering?await beginScope(connection.current,doc,protocol,kind,opened):"";
        if(abort.signal.aborted||!connection.current)return;
        const receipt=key?pendingBegin(key,hash):null;
        const next=await api<Study>(receipt?baseUrl+"&receipt="+encodeURIComponent(receipt):url,{signal:abort.signal});
        if(abort.signal.aborted||!connection.current)return;
        if(notice){
          const w=boundNotice(hash,prefix,window.location.search);
          if(window.location.hash!==hash||!w||w.id!==opened||w.doc!==doc||w.protocol!==protocol||
            outcome(w,next)==="ignore")throw Error();
        }
        if(receipt){
          if(!next.id||next.id===opened||next.kind!==kind||next.protocol!==protocol||!next.driveRevision||!next.sourceRevision||
            window.location.hash!==hash)throw Error("Không khớp lượt tạo.");
          pinOperation(next.id,kind,key);
          setMessage("");setCreating(false);setPreview(null);setSelectedQuestion(null);setView(kind);
        }else if(protocol&&!archive&&next.id){
          if(opened&&next.id!==opened)throw Error("Không khớp lượt đã mở.");
          const product=next.kind??kind;
          if(product!==kind)setView(product);
          if(next.id!==opened||product!==kind)pinOperation(next.id,product);
        }
        setCheckingLink(false);setLinkError(false);setLoadError("");
        setStudy(old=>old?.id===next.id&&(old?.sequence??0)>(next.sequence??0)?old:next);
        if(next.state==="running")timer=setTimeout(poll,kind==="quiz"&&document.hidden?10000:2300);
      } catch(error) {
        if(abort.signal.aborted)return;
        if(notice){
          setCheckingLink(false);setLinkError(true);setStudy(null);
          setLoadError("Không thể xác minh liên kết thông báo. Kiểm tra lại phiên và lượt học.");
          return;
        }
        setCheckingLink(false);
        if(recovering){
          setLoadError("Chưa xác nhận được lượt tạo. Đọc lại để kiểm tra cùng mã. Ứng dụng sẽ không gửi yêu cầu tạo mới.");
          return;
        }
        setLoadError((error as Error).message);timer=setTimeout(poll,6000);
      }
    }
    void poll();
    return ()=>{abort.abort();clearTimeout(timer);
      window.removeEventListener("focus",recheck);
      window.removeEventListener("pageshow",recheck);
      window.removeEventListener("hashchange",recheck);
      document.removeEventListener("visibilitychange",recheck);
    };
  },[connected,doc,kind,opened,protocol,archive,url,baseUrl,pending,refresh]);
  async function inspect(){
    setPending(true);setMessage("");
    try{
      const data=await api<Preview>(url,{method:"POST",body:JSON.stringify({action:"preview",edits})});
      if(!connection.current)return;
      setPreview(data);setLimit(data.target);setMaximum(data.target);
    }catch(error){setMessage((error as Error).message)}
    finally{setPending(false)}
  }
  async function start(action:"extend"|"begin"|"continue"|"stop"|"summarize-saved"="begin") {
    setPending(true);setMessage("");
    const intent=protocol&&action==="begin"?crypto.randomUUID():undefined;
    let key:string|undefined;
    try {
      await checkConnection(connection.current);
      if(!connection.current)return;
      let exact=preview;
      if(intent&&preview&&kind==="quiz"&&limit!==preview.target){
        const adjusted=await api<Preview>(url,{method:"POST",body:JSON.stringify({action:"preview",edits,limit})});
        if(!connection.current)return;
        if(!preview.source||preview.source!==adjusted.source)throw Error("Nguồn PDF đã đổi. Hãy kiểm tra lại phân mục.");
        exact=adjusted;
      }
      if(intent){
        const origin=await beginScope(connection.current,doc,protocol,kind,opened);
        if(!connection.current)return;
        const target=new URL(window.location.href);
        if(pendingBegin(origin,target.hash))throw Error("Hãy đọc lại lượt đang chờ.");
        target.hash=rememberBegin(origin,intent);
        window.history.replaceState(window.history.state,"",target);
        key=origin;
      }
      const updated=await api<Study>(url,{method:"POST",body:JSON.stringify({action,op:study?.id,...(intent?{nonce:intent,
        ...(exact?{preview:exact.preview,edits,limit:kind==="quiz"?limit:undefined}:{})}:{})})});
      if(!connection.current)return;
      if(intent&&(!updated.id||updated.id===opened||updated.kind!==kind||updated.protocol!==protocol))
        throw Error("Chưa xác nhận được lượt tạo.");
      setStudy(updated);setJournalError("");setGapReport(undefined);
      if(protocol&&updated.id){
        pinOperation(updated.id,updated.kind??kind,key);
        if(action==="begin"){setView(updated.kind??kind);setSelectedQuestion(null)}
        setCreating(false);setPreview(null);
      }
    }
    catch(error){
      if(key&&connection.current){
        setStudy(null);setCreating(false);setPreview(null);setRefresh(v=>v+1);
      }
      setMessage((error as Error).message);
    }
    finally {setPending(false);}
  }
  const storage=owner&&protocol&&!archive&&study?.id&&study.bankRevision?
    practiceKey(owner,doc,study.id,study.bankRevision):"";
  const question=study?.questions?.find(item=>item.id===selectedQuestion)??study?.questions?.[0];
  const index=study?.questions?.findIndex(item=>item.id===question?.id)??-1;
  const [loadedKey,setLoadedKey]=useState("");
  useEffect(()=>{
    setSelectedQuestion(storage?lastQuestion(storage):null);
    setLoadedKey(storage);setGapReport(undefined);setJournalError("");
  },[storage]);
  useEffect(()=>{
    if(loadedKey===storage&&question&&!selectedQuestion)setSelectedQuestion(question.id);
  },[loadedKey,storage,question,selectedQuestion]);
  function move(to:number){setSelectedQuestion(study?.questions?.[to]?.id??null)}
  const quiz=!!study&&(study.studyProducts?.quiz!=="not-requested"&&(kind==="quiz"||!!study.questions?.length));
  const summary=!!study&&(kind==="summary"||!!study.summary?.length||!!study.recoveredBook?.length||
    !!study.studyProducts?.summary&&study.studyProducts.summary!=="not-requested");
  useEffect(()=>{
    display.current=undefined;
    if(!study?.id)return;
    const frame=requestAnimationFrame(()=>{
      display.current={at:Date.now(),questions:view==="quiz"&&question?[question.id]:[],
        paragraphs:view==="summary"?study.summary?.length??0:0};
    });
    return ()=>cancelAnimationFrame(frame);
  },[study,view,question]);
  const [gapReport,setGapReport]=useState<{id:string;lines:string[]}>();
  const gaps=study?.layers?.filter(item=>["unknown","failed","held"].includes(item.state))??[];
  const inFlight=study?.layers?.filter(item=>item.state==="intent")??[];
  const seconds=study?.started && study.finished ? Math.floor((study.finished-study.started)/1000) : null;
  async function journal(explain=false) {
    try {
      setJournalError("");
      const data=await api<Journal>(url+"&journal=1"+(protocol&&!opened&&study?.id?"&op="+encodeURIComponent(study.id):""));
      if(!connection.current||protocol&&current.current&&current.current!==study?.id)return;
      if(!study?.id||data.id!==study.id||study.bankRevision&&data.bankRevision!==study.bankRevision)
        throw Error("Hãy mở lại đúng lượt tạo.");
      if(explain){
        if(!study?.id || data.id!==study.id)throw Error("Hãy mở lại đúng lượt tạo.");
        setGapReport({id:study.id,lines:explainGaps(data.layers??[],data.attempts??[])});
        return;
      }
      const href=URL.createObjectURL(new Blob([JSON.stringify({...data,reader:journalNotes(data,display.current)},null,2)],{type:"application/json"}));
      const a=document.createElement("a");a.href=href;a.download="Margin-Journal-"+study?.id+".json";a.click();
      setTimeout(()=>URL.revokeObjectURL(href),5000);
    }catch(error){if(connection.current)setJournalError((error as Error).message)}
  }
  const result=study?.kind==="quiz"?completion(study):"wait";
  const done=study?.layers?.filter(l=>["done","failed","held","unknown"].includes(l.state)).length??0;
  const total=study?.layers?.length??0;
  const sourceLink=(page:number,row?:{line?:number;offset?:number})=>"/read/"+encodeURIComponent(doc)+"?sourcePage="+page+
    "&sourceRevision="+encodeURIComponent(study?.sourceRevision??"")+(study?.driveRevision?"&driveRevision="+encodeURIComponent(study.driveRevision):"")+
    (row?.line!==undefined?"&sourceLine="+row.line+"&sourceOffset="+(row.offset??0):"");
  return <main hidden={checkingLink} className={kind==="quiz"?"page study-quiz":"page"} style={{maxWidth:900,margin:"2rem auto",padding:"1rem"}}>
    <a href={"/read/"+encodeURIComponent(doc)}>← Quay lại PDF</a>
    <h1>{kind==="summary"?"Tóm tắt tài liệu":"Luyện trắc nghiệm"}</h1>
    <p className="quiet">Học liệu AI thử nghiệm, chưa được chuyên gia thẩm định. Đối chiếu với PDF gốc.</p>
    {study?.providerIdentityHold&&study.state!=="stopped"&&<p role="status">Margin đã ngừng gửi yêu cầu mới vì tên model phản hồi khác cấu hình đã lưu. Các yêu cầu đã gửi vẫn được theo dõi. Xem Journal để đối soát trước khi mở lượt mới.</p>}
    {!connected&&!message&&<p role="status">Đang kiểm tra phiên…</p>}
    {connected&&!doc&&<p role="alert">Chọn tài liệu từ thư viện để học.</p>}
    {connected&&doc&&!study&&!loadError&&<p role="status">Đang mở học liệu…</p>}
    {loadError&&<p role="alert">{loadError} <button onClick={()=>setRefresh(v=>v+1)}>Đọc lại</button>
      {protocol&&!archive&&!linkError&&<a href={"/study?"+url.split("?")[1]} target="_blank" rel="noopener noreferrer">
        {opened?"Mở riêng lượt trước":"Mở riêng danh sách học liệu"}</a>}</p>}
    {message&&<p role="alert">{message}</p>}
    {journalError&&<p role="alert">Journal · {journalError}</p>}
    {study?.scheduler&&<details open={kind!=="quiz"}><summary>Trạng thái máy chủ</summary><p role="status">{study.scheduler.reason?
      (study.scheduler.message||study.scheduler.reason):"Hàng đợi đã có tác vụ sẵn sàng."}
      {study.scheduler.ceiling!==undefined&&<> Đang dùng {(study.scheduler.active??0)+(study.scheduler.legacyRetained??0)}/{study.scheduler.ceiling} suất.
        Cửa sổ 60 giây giữ {study.scheduler.rolling}/{study.scheduler.rpm}, chưa xác nhận {study.scheduler.unconfirmed}.</>}</p></details>}
    {study?.readOnly&&<p>{archive?"Bản lưu cũ chỉ đọc.":"Bản lưu cũ. Bạn có thể làm câu đã lưu, không tạo thêm nội dung ở lượt này."} <a href={"/study?id="+encodeURIComponent(doc)+"&kind="+kind+"&protocol="+encodeURIComponent(protocol)}>Mở lượt hiện tại</a></p>}
    {!!(study?.legacy?.length||study?.versions?.some(row=>row.id!==study.id))&&<details open={kind!=="quiz"}><summary>Các lượt đã lưu</summary>
    {study?.legacy?.map(row=><p key={row.id}><a href={"/study?id="+encodeURIComponent(doc)+"&kind="+row.kind+"&protocol="+encodeURIComponent(protocol)+"&legacy="+row.id}>Bản lưu {row.kind} · {new Date(row.created).toLocaleString()}</a></p>)}
    {study?.versions?.map(row=>row.id===study.id?null:<p key={row.id}><a href={"/study?id="+encodeURIComponent(doc)+"&kind="+row.kind+"&protocol="+encodeURIComponent(protocol)+"&op="+encodeURIComponent(row.id)}>Lượt {row.kind} · {new Date(row.created).toLocaleString()}</a></p>)}
    </details>}
    {protocol&&study?.id&&!archive&&!study.canStop&&study.state!=="running"&&<button disabled={pending} onClick={()=>{
      setCreating(!creating);setPreview(null);setEdits([]);
    }}>{creating?"Hủy tạo mới":"Tạo lượt mới"}</button>}
    {protocol&&(study?.state==="new"||creating)&&<section>
      <button disabled={pending} onClick={()=>void inspect()}>Kiểm tra phân mục và nguồn PDF</button>
      {preview&&<>
        <p>{preview.independent} đoạn độc lập. {kind==="quiz"?"Trần "+maximum+" câu theo nguồn và độ dài.":""}</p>
        {kind==="quiz"&&!preview.clinical&&<label>Số câu hỏi <input type="number" min={1} max={maximum} value={limit??""} onChange={e=>setLimit(+e.target.value)}/></label>}
        {preview.warnings.map((w,i)=><p key={i} role="alert">{w}</p>)}
        <details><summary>Phân mục và vùng chưa rõ</summary>
        {preview.regions.map((r,i)=><p key={i}>Trang {r.page}, dòng {r.line+1} · {r.title} ({r.match})</p>)}
        {preview.missing.map((r,i)=><p key={i}>Trang {r.page}, dòng {r.line+1} · {r.kind}</p>)}
        <form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget),page=Number(f.get("page")),line=Number(f.get("line"))-1;
          setEdits(old=>[...old.filter(x=>x.page!==page||x.line!==line),{page,line,use:String(f.get("use"))}]);setPreview(null);}}>
          <label>Trang PDF <input name="page" type="number" min={1} required/></label>
          <label>Dòng trích xuất <input name="line" type="number" min={1} required/></label>
          <select aria-label="Cách phân loại" name="use"><option value="section">Đầu mục</option><option value="body">Nội dung</option><option value="exclude">Loại</option></select>
          <button>Áp dụng và kiểm tra lại trước khi tạo</button>
        </form></details>
      </>}
      {!!edits.length&&<button onClick={()=>{setEdits([]);setPreview(null)}}>Đặt lại phân mục</button>}
    </section>}
    {study?.heldIds?.length?<details><summary>Vị trí cần đối soát</summary>{study.heldIds.map(row=><p key={row.id}>{row.id} · {row.reason}</p>)}</details>:null}
    {study?.layers?.filter(x=>x.state==="paused").map(x=><p key={x.id}>{x.id} · {x.reason}</p>)}
    {(study?.state==="new"||study?.canAddQuiz||creating)&&<button onClick={()=>void start(protocol&&study?.canAddQuiz&&!creating?"extend":"begin")} disabled={pending||!!(kind==="quiz"&&preview&&(!limit||!Number.isSafeInteger(limit)||limit<1||limit>maximum))||!!(preview?.warnings.length&&!preview.advisory)||!!edits.length&&!preview} className="primary">
      {pending?"Đang chuẩn bị học liệu":protocol&&study?.canAddQuiz&&!creating?"Thêm trắc nghiệm từ tài liệu này":kind==="summary"?"Tạo tóm tắt":"Tạo trắc nghiệm"}</button>}
    {study?.state==="running"&&(kind==="quiz"?<section className="quiz-generation">
      <div role="status"><strong>Đang tạo câu hỏi</strong> · Đã xử lý {done}/{total} tác vụ</div>
      <progress aria-label="Tiến độ xử lý" value={done} max={total||1}/>
    </section>:<p role="status">Đã xử lý {done}/{total} tác vụ. Có thể mở lại trang để xem tiến độ.</p>)}
    {kind==="quiz"&&protocol&&!archive&&study?.kind==="quiz"&&study.id&&connection.current&&
      <QuizWatch key={study.id} doc={doc} study={study} connection={connection.current}/>} 
    {study?.state==="running"&&study.authoring==="og1"&&study.canStop&&!study.canContinue&&
      !study.providerIdentityHold&&!study.readOnly&&study.finished==null&&!archive&&!loadError&&
      protocol&&study.protocol===protocol&&study.kind===kind&&study.id&&study.id===opened&&study.bankRevision&&
      <p>Nếu tiến độ không thay đổi, bạn có thể tiếp tục mà không tạo lượt mới.{" "}
        <button disabled={pending} onClick={()=>void start("continue")}>Tiếp tục lượt hiện tại</button>
      </p>}
    {!!study?.delivery&&study.state==="running"&&inFlight.length>0&&
      <p className="quiet">Đang chờ phản hồi cho {inFlight.length} tác vụ · {[...new Set(inFlight.map(t=>t.phase))].join(", ")}</p>}
    {!!study?.delivery&&seconds!==null&&seconds>=0&&<p>Thời gian xử lý · {Math.floor(seconds/60)} phút {seconds%60} giây</p>}
    {!!study?.delivery&&!!gaps.length&&!archive&&<details onToggle={e=>{
      if(e.currentTarget.open)void journal(true);
    }}>
      <summary>Vì sao còn thiếu học liệu? ({gaps.length} tác vụ)</summary>
      {journalError?<p>Đóng và mở lại để thử đọc Journal.</p>:gapReport?.id===study.id&&gapReport ? gapReport.lines.map(line=><p key={line}>{line}</p>):<p>Đang đọc Journal…</p>}
    </details>}
    {kind==="quiz"&&study?.delivery&&<>
      {study.delivery.gradableAssigned!==undefined&&<p>Chấm được {study.delivery.gradableAssigned}/{study.delivery.assigned} vị trí được giao.</p>}
      {!!study.delivery.limitedPackets&&<p>Có {study.delivery.limitedPackets} lượt viết liên bài chỉ nhận một phần căn cứ do giới hạn dung lượng. Xem Journal để đối chiếu.</p>}
    </>}
    {study?.quality && study.quality.allocation.target>0 && <details open={kind!=="quiz"}><summary>Đã lưu {study.delivery?.visibleAssigned??study.quality.published}/{study.quality.allocation.target} câu · Xem phân bổ</summary>
      {study.delivery?<p>Đã nhận {study.delivery.received}, đã lưu {study.delivery.saved}, hiển thị {study.delivery.visible} câu.
        Có câu cho {study.delivery.visibleAssigned}/{study.delivery.assigned} vị trí được giao. Chấm được {study.delivery.gradable} câu.
        {study.delivery.extra>0&&<> Câu ngoài vị trí được giao: {study.delivery.extra}.</>}</p>:
        study.mechanical?<p>Đã lưu {study.quality.published}/{study.quality.allocation.target} câu. Đang xử lý {study.quality.pending}, cần sửa định dạng {study.quality.repair}, chưa có câu {study.quality.held}.</p>:
        <p>Duyệt tự động {study.quality.approved}/{study.quality.allocation.target} câu. Đang xử lý {study.quality.pending}, cần sửa {study.quality.repair}, chờ duyệt {study.quality.review}, hệ thống chưa duyệt {study.quality.held}.</p>}
      {!!study.reviewHeld && <p>Có thể mở {study.questions?.length??0} câu. Tạm giữ {study.reviewHeld} câu sau đối chiếu nguồn.</p>}
      <ul>{study.quality.roles.filter(role=>role.target>0).map(role=><li key={role.role}>{quizRoles[role.role]??role.role} · {study.mechanical?role.published:role.approved}/{role.target}</li>)}</ul>
    </details>}
    {!!study?.delivery?.modelNotConfirmed&&<p role="status">Một số phản hồi có tên model chưa xác minh được. Xem chi tiết trong Journal.</p>}
    {study?.studyProducts?.summary==="pending"&&view==="summary"&&<p>Tóm tắt đang được xử lý.</p>}
    {study?.studyProducts?.summary==="held"&&view==="summary"&&<p>Tóm tắt cần đối soát. Xem Journal để biết bước còn thiếu.</p>}
    {study?.studyProducts?.summary==="partial"&&view==="summary"&&<p>Đã lưu các phần tóm tắt có căn cứ. Xem Journal để biết phần chưa hoàn thành.</p>}
    {(study?.canStop||study?.readOnly&&!archive&&!!study.bankRevision&&(study.state==="running"||study.layers?.some(l=>l.state==="paused")))&&<button onClick={()=>void start("stop")} disabled={pending}>Dừng lượt tạo học liệu</button>}
    {study?.state==="stopped"&&<p role="status">Đã dừng lượt xử lý. Journal giữ các kết quả đã ghi nhận.</p>}
    {result==="ready"&&<p role="status">{titles.ready}</p>}
    {result==="partial"&&<p role="status">{titles.partial}</p>}
    {result==="held"&&<p role="status">{titles.held}</p>}
    {result==="wait"&&study?.state==="held"&&<p role="status">Lượt xử lý cần đối soát. Mở Journal để xem trạng thái từng tác vụ.</p>}
    {result==="wait"&&study?.state==="partial"&&<p role="status">Đã lưu một phần {kind==="summary"?"tóm tắt":"bộ câu hỏi"}. Xem Journal để biết các công đoạn còn thiếu.</p>}
    {study?.canContinue&&<button disabled={pending} onClick={()=>void start("continue")}>Tiếp tục phần bị chặn</button>}
    {study?.canCompactSummary&&<button disabled={pending} onClick={()=>void start("continue")}>Hoàn tất tóm tắt toàn sách chưa gửi</button>}
    {study?.id&&<nav className="toolbar">
      {summary&&<button aria-pressed={view==="summary"} onClick={()=>setView("summary")}>Tóm tắt</button>}
      {quiz&&<button aria-pressed={view==="quiz"} onClick={()=>setView("quiz")}>Quiz · {study.questions?.length??0}</button>}
      {(quiz||!!study.history?.length)&&<button aria-pressed={view==="history"} onClick={()=>setView("history")}>Lịch sử</button>}
      {!archive&&<button onClick={()=>void journal()}>Tải Journal</button>}
    </nav>}
    {view==="summary"&&!!study?.recoveredBook?.length&&<details>
      <summary>Tóm tắt toàn sách bị ngắt · Đọc {study.recoveredBook.length} phần đã nhận trọn vẹn</summary>
      <p>Bản này thiếu phần cuối và có thể thiếu nội dung một số bài. Đối chiếu với PDF gốc.</p>
      {study.recoveredBook.map((item,i)=><article key={i}>
        <p style={{whiteSpace:"pre-wrap"}}>{item.text}</p>
        <small>PDF · {item.pages.map(page=><a key={page} href={sourceLink(page)} target="_blank" rel="noreferrer">Trang {page} </a>)}</small>
      </article>)}
    </details>}
    {view==="summary"&&study?.summary?.map((item,i)=><article key={i}><p>{item.text}</p>
      <small>PDF · {item.pages.map(page=><a key={page} href={sourceLink(page)} target="_blank" rel="noreferrer">Trang {page} </a>)}</small></article>)}
    {view==="summary"&&study?.canSummarizeSaved&&
      <button disabled={pending} onClick={()=>void start("summarize-saved")}>Tổng hợp từ các nhóm đã lưu</button>}
    {view==="quiz"&&study?.questions?.length===0&&<p>{study.delivery?"Chưa nhận được câu hỏi có thể hiển thị.":"Chưa có câu qua kiểm chứng."}</p>}
    {question&&study?.id&&loadedKey===storage&&<section className="quiz-card" hidden={view!=="quiz"}>
      <div className="quiz-top"><strong>{quizRoles[question.role]??question.role}</strong>
      <select aria-label="Chọn câu" value={index} disabled={pending} onChange={e=>move(Number(e.target.value))}>
        {study!.questions!.map((x,i)=><option key={x.id} value={i}>Câu {i+1} · {quizRoles[x.role]??x.role}{x.extra?" · Ngoài kế hoạch":""}</option>)}
      </select></div>
      <div className="quiz-index">Câu {index+1} / {study.questions!.length}</div>
      <progress value={index+1} max={study.questions!.length} aria-label="Vị trí trong bộ đề"/>
      <PracticePanel key={JSON.stringify([storage,study.id,question.id])} question={question} storage={storage}
        connection={connection.current} op={study.id} bank={study.bankRevision} url={url} blocked={pending}
        readOnly={!!archive||!!protocol&&(!storage||study.kind!=="quiz")||!!study.readOnly&&!protocol} hidden={view!=="quiz"}
        sourceLink={sourceLink} refresh={()=>setRefresh(v=>v+1)}/>
      <div className="quiz-nav">
        <button disabled={pending||index===0} onClick={()=>move(index-1)}>← Câu trước</button>
        <button disabled={pending||index+1>=study!.questions!.length} onClick={()=>move(index+1)}>Câu tiếp →</button>
      </div>
    </section>}
    {view==="history"&&<section>{!study?.history?.length&&<p>Chưa có lần chấm nào.</p>}{(study?.history??[]).map((a,i)=><p key={i}>{new Date(a.at).toLocaleString()} · {a.question} · {a.score}/1</p>)}</section>}
  </main>;
}
