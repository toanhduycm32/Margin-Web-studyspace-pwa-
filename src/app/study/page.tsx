"use client";
import { useEffect, useState } from "react";
import {explainGaps,type JobState,type Attempt} from "@/lib/client/study-gaps";
import { api } from "@/lib/client/api";

type Card={id:string;stem:string;role:string;format:string;count:number|null;options:{id:string;text:string}[];
  gradable?:boolean;extra?:boolean;authorId?:string|null;hasSource?:boolean;explanation?:string;pages?:number[];
  rationales?:{id:string;rationale:string}[]};
type Preview={preview:string;target:number;independent:number;clinical:boolean;warnings:string[];advisory?:boolean;counts:Record<string,number>;regions:{page:number;line:number;title:string;level:number;match:string}[];missing:{page:number;line:number;kind:string}[]};
type Study={recoveredBook?:{text:string;pages:number[]}[];started?:number;finished?:number|null;versions?:{id:string;created:number;kind:string}[];sequence?:number;driveRevision?:string;bankRevision?:string;protocol?:string;readOnly?:boolean;legacy?:{id:string;created:number;kind:string}[];heldIds?:{id:string;reason:string}[];id?:string;state:string;summary?:{text:string;pages:number[]}[];questions?:Card[];held?:number;
  sourceRevision?:string;reviewHeld?:number;mechanical?:boolean;
  layers?:{id:string;phase:string;state:string;reason?:string}[];history?:{question:string;score:number;at:number}[];
  quality?:{allocation:{target:number};approved:number;published:number;held:number;repair:number;review:number;pending:number;
    roles:{role:string;target:number;approved:number;published:number}[]};
  studyProducts?:{quiz:string;summary:string};
  delivery?:{assigned:number;received:number;saved:number;visible:number;visibleAssigned:number;gradable:number;extra:number;modelNotConfirmed:number};
  canContinue?:boolean;canStop?:boolean;canSummarizeSaved?:boolean;canCompactSummary?:boolean;canAddQuiz?:boolean;providerIdentityHold?:boolean};
type Review={score:number;key:string[];explanation:string;sources:{id:string;page:number;line?:number;offset?:number;text:string;headings:string[]}[];
  reviews?:{id:string;rationale:string;sources:string[];proofs?:{source:string;quote:string}[]}[]};

export default function StudyPage() {
  const [doc,setDoc]=useState("");
  const [kind,setKind]=useState("quiz");
  const [connected,setConnected]=useState(false);
  const [study,setStudy]=useState<Study|null>(null);
  const [message,setMessage]=useState("");
  const [pending,setPending]=useState(false);
  const [selectedQuestion,setSelectedQuestion]=useState<string|null>(null);
  const [picked,setPicked]=useState<string[]>([]);
  const [reply,setReply]=useState<Review|null>(null);
  const [attempt,setAttempt]=useState("");
  const [view,setView]=useState("summary");
  const [protocol,setProtocol]=useState("");
  const [archive,setArchive]=useState("");
  const [opened,setOpened]=useState("");
  const [creating,setCreating]=useState(false);
  const [preview,setPreview]=useState<Preview|null>(null);
  const [edits,setEdits]=useState<{page:number;line:number;use:string}[]>([]);
  const [limit,setLimit]=useState<number>();
  const [nonce,setNonce]=useState("");
  const url="/api/ai/study?id="+encodeURIComponent(doc)+"&kind="+kind+(protocol?"&protocol="+encodeURIComponent(protocol):"")+(archive?"&legacy="+encodeURIComponent(archive):opened?"&op="+encodeURIComponent(opened):"");
  useEffect(()=>{
    const search=new URLSearchParams(window.location.search);
    setOpened(search.get("op")??"");setProtocol(search.get("protocol")??"");setArchive(search.get("legacy")??"");
    setDoc(search.get("id")??"");setKind(search.get("kind")==="summary"?"summary":"quiz");
    let alive=true;
    const disconnect=()=>{if(!alive)return;setConnected(false);setStudy(null);setReply(null);};
    window.addEventListener("margin:session-lost",disconnect);
    api("/api/auth/me").then(()=>{ if(alive)setConnected(true); }).catch(()=>{ if(alive)setMessage("Đăng nhập Margin để mở học liệu."); });
    return ()=>{alive=false;window.removeEventListener("margin:session-lost",disconnect);};
  },[]);
  useEffect(()=>{
    if (!connected||!doc) return;
    const abort=new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll(){
      try {
        const next=await api<Study>(url,{signal:abort.signal});
        if(abort.signal.aborted)return;
        setStudy(old=>old?.id===next.id&&(old?.sequence??0)>(next.sequence??0)?old:next);
        if(next.state==="running"||pending) timer=setTimeout(poll,2300);
      } catch(error) {
        if(abort.signal.aborted)return;
        setMessage((error as Error).message);timer=setTimeout(poll,6000);
      }
    }
    void poll();
    return ()=>{abort.abort();clearTimeout(timer);};
  },[connected,doc,url,pending]);
  async function inspect(){
    setPending(true);setMessage("");
    try{
      const data=await api<Preview>(url,{method:"POST",body:JSON.stringify({action:"preview",edits})});
      setPreview(data);setLimit(data.target);setNonce(crypto.randomUUID());
    }catch(error){setMessage((error as Error).message)}
    finally{setPending(false)}
  }
  async function start(action:"extend"|"begin"|"continue"|"stop"|"summarize-saved"="begin") {
    setPending(true);setMessage("");
    const intent=protocol&&action==="begin"?(nonce||crypto.randomUUID()):undefined;
    if(intent&&!nonce)setNonce(intent);
    try { const updated=await api<Study>(url,{method:"POST",body:JSON.stringify({action,op:study?.id,...(intent?{nonce:intent,
      ...(preview?{preview:preview.preview,edits,limit:kind==="quiz"?limit:undefined}:{})}:{})})});
      setStudy(updated);
      if(protocol&&updated.id){setOpened(updated.id);setCreating(false);setPreview(null)}
    }
    catch(error){setMessage((error as Error).message);}
    finally {setPending(false);}
  }
  const question=study?.questions?.find(item=>item.id===selectedQuestion)??study?.questions?.[0];
  const index=study?.questions?.findIndex(item=>item.id===question?.id)??-1;
  useEffect(()=>{setReply(null);setPicked([]);setAttempt("");},[question?.id,study?.id]);
  async function grade(){
    if(!question||!study?.id)return;
    const intent=attempt||crypto.randomUUID();
    setAttempt(intent);setPending(true);setMessage("");
    try{setReply(await api<Review>(url,{method:"POST",body:JSON.stringify({action:"answer",op:study.id,
      bank:study.bankRevision,question:question.id,attempt:intent,choices:picked})}));}
    catch(error){setMessage((error as Error).message);}
    finally{setPending(false);}
  }
  function move(to:number){setSelectedQuestion(study?.questions?.[to]?.id??null);setReply(null);setPicked([]);setAttempt("");}
  const [gapReport,setGapReport]=useState<{id:string;lines:string[]}>();
  const gaps=study?.layers?.filter(item=>["unknown","failed","held"].includes(item.state))??[];
  const inFlight=study?.layers?.filter(item=>item.state==="intent")??[];
  const seconds=study?.started && study.finished ? Math.floor((study.finished-study.started)/1000) : null;
  async function journal(explain=false) {
    try {
      const data=await api<{id?:string;layers?:JobState[];attempts?:Attempt[]}>(url+"&journal=1"+(protocol&&!opened&&study?.id?"&op="+encodeURIComponent(study.id):""));
      if(explain){
        if(!study?.id || data.id!==study.id)throw Error("Hãy mở lại đúng lượt tạo.");
        setGapReport({id:study.id,lines:explainGaps(data.layers??[],data.attempts??[])});
        return;
      }
      const href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}));
      const a=document.createElement("a");a.href=href;a.download="Margin-Journal-"+study?.id+".json";a.click();
      setTimeout(()=>URL.revokeObjectURL(href),5000);
    } catch(error){setMessage((error as Error).message);}
  }
  const done=study?.layers?.filter(l=>["done","failed","held","unknown"].includes(l.state)).length??0;
  const total=study?.layers?.length??0;
  const sourceLink=(page:number,row?:{line?:number;offset?:number})=>"/read/"+encodeURIComponent(doc)+"?sourcePage="+page+
    "&sourceRevision="+encodeURIComponent(study?.sourceRevision??"")+(study?.driveRevision?"&driveRevision="+encodeURIComponent(study.driveRevision):"")+
    (row?.line!==undefined?"&sourceLine="+row.line+"&sourceOffset="+(row.offset??0):"");
  return <main className="page" style={{maxWidth:900,margin:"2rem auto",padding:"1rem"}}>
    <a href={"/read/"+encodeURIComponent(doc)}>← Quay lại PDF</a>
    <h1>{kind==="summary"?"Tóm tắt tài liệu":"Ôn tập từ tài liệu"}</h1>
    <p className="quiet">Học liệu AI thử nghiệm, chưa được chuyên gia thẩm định. Đối chiếu với PDF gốc.</p>
    {study?.providerIdentityHold&&study.state!=="stopped"&&<p role="status">Margin đã ngừng gửi yêu cầu mới vì tên model phản hồi khác cấu hình đã lưu. Các yêu cầu đã gửi vẫn được theo dõi. Xem Journal để đối soát trước khi mở lượt mới.</p>}
    {message&&<p role="alert">{message}</p>}
    {study?.readOnly&&<p>Bản lưu cũ chỉ đọc. <a href={"/study?id="+encodeURIComponent(doc)+"&kind="+kind+"&protocol="+encodeURIComponent(protocol)}>Mở lượt hiện tại</a></p>}
    {study?.legacy?.map(row=><p key={row.id}><a href={"/study?id="+encodeURIComponent(doc)+"&kind="+row.kind+"&protocol="+encodeURIComponent(protocol)+"&legacy="+row.id}>Bản lưu {row.kind} · {new Date(row.created).toLocaleString()}</a></p>)}
    {study?.versions?.map(row=>row.id===study.id?null:<p key={row.id}><a href={"/study?id="+encodeURIComponent(doc)+"&kind="+row.kind+"&protocol="+encodeURIComponent(protocol)+"&op="+encodeURIComponent(row.id)}>Lượt {row.kind} · {new Date(row.created).toLocaleString()}</a></p>)}
    {protocol&&study?.id&&!study.readOnly&&!study.canStop&&<button disabled={pending} onClick={()=>{
      setCreating(!creating);setNonce("");setPreview(null);setEdits([]);
    }}>{creating?"Hủy tạo mới":"Tạo lượt mới"}</button>}
    {protocol&&(study?.state==="new"||creating)&&<section>
      <button disabled={pending} onClick={()=>void inspect()}>Kiểm tra phân mục và nguồn PDF</button>
      {preview&&<>
        <p>{preview.independent} đoạn độc lập. {kind==="quiz"?"Trần "+preview.target+" câu theo nguồn và độ dài.":""}</p>
        {kind==="quiz"&&!preview.clinical&&<label>Số câu hỏi <input type="number" min={1} max={preview.target} value={limit??""} onChange={e=>setLimit(+e.target.value)}/></label>}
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
    {(study?.state==="new"||study?.canAddQuiz||creating)&&<button onClick={()=>void start(protocol&&study?.canAddQuiz&&!creating?"extend":"begin")} disabled={pending||!!(preview?.warnings.length&&!preview.advisory)||!!edits.length&&!preview} className="primary">
      {pending?"Đang chuẩn bị học liệu":protocol&&study?.canAddQuiz&&!creating?"Thêm trắc nghiệm từ tài liệu này":kind==="summary"?"Tạo tóm tắt":"Tạo trắc nghiệm"}</button>}
    {study?.state==="running"&&<p role="status">Đã xử lý {done}/{total} tác vụ. Có thể mở lại trang để xem tiến độ.</p>}
    {!!study?.delivery&&study.state==="running"&&inFlight.length>0&&
      <p className="quiet">Đang chờ phản hồi cho {inFlight.length} tác vụ · {[...new Set(inFlight.map(t=>t.phase))].join(", ")}</p>}
    {!!study?.delivery&&seconds!==null&&seconds>=0&&<p>Thời gian xử lý · {Math.floor(seconds/60)} phút {seconds%60} giây</p>}
    {!!study?.delivery&&!!gaps.length&&!study.readOnly&&<details onToggle={e=>{
      if(e.currentTarget.open)void journal(true);
    }}>
      <summary>Vì sao còn thiếu học liệu? ({gaps.length} tác vụ)</summary>
      {gapReport?.id===study.id&&gapReport ? gapReport.lines.map(line=><p key={line}>{line}</p>):<p>Đang đọc Journal…</p>}
    </details>}
    {study?.quality && study.quality.allocation.target>0 && <section aria-label="Tiến độ câu hỏi">
      {study.delivery?<p>Đã nhận {study.delivery.received}, đã lưu {study.delivery.saved}, hiển thị {study.delivery.visible} câu.
        Có câu cho {study.delivery.visibleAssigned}/{study.delivery.assigned} vị trí được giao. Chấm được {study.delivery.gradable} câu.
        {study.delivery.extra>0&&<> Câu ngoài vị trí được giao: {study.delivery.extra}.</>}</p>:
        study.mechanical?<p>Đã lưu {study.quality.published}/{study.quality.allocation.target} câu. Đang xử lý {study.quality.pending}, cần sửa định dạng {study.quality.repair}, chưa có câu {study.quality.held}.</p>:
        <p>Duyệt tự động {study.quality.approved}/{study.quality.allocation.target} câu. Đang xử lý {study.quality.pending}, cần sửa {study.quality.repair}, chờ duyệt {study.quality.review}, hệ thống chưa duyệt {study.quality.held}.</p>}
      {!!study.reviewHeld && <p>Có thể mở {study.questions?.length??0} câu. Tạm giữ {study.reviewHeld} câu sau đối chiếu nguồn.</p>}
      <ul>{study.quality.roles.filter(role=>role.target>0).map(role=><li key={role.role}>{role.role} · {study.mechanical?role.published:role.approved}/{role.target}</li>)}</ul>
    </section>}
    {!!study?.delivery?.modelNotConfirmed&&<p role="status">Một số phản hồi có tên model chưa xác minh được. Xem chi tiết trong Journal.</p>}
    {study?.studyProducts?.summary==="pending"&&view==="summary"&&<p>Tóm tắt đang được xử lý.</p>}
    {study?.studyProducts?.summary==="held"&&view==="summary"&&<p>Tóm tắt cần đối soát. Xem Journal để biết bước còn thiếu.</p>}
    {study?.studyProducts?.summary==="partial"&&view==="summary"&&<p>Đã lưu các phần tóm tắt có căn cứ. Xem Journal để biết phần chưa hoàn thành.</p>}
    {study?.canStop&&<button onClick={()=>void start("stop")} disabled={pending}>Dừng lượt tạo học liệu</button>}
    {study?.state==="stopped"&&<p role="status">Đã dừng lượt xử lý. Journal giữ các kết quả đã ghi nhận.</p>}
    {study?.state==="held"&&<p role="status">Lượt xử lý cần đối soát. Mở Journal để xem trạng thái từng tác vụ.</p>}
    {study?.state==="partial"&&<p role="status">Đã lưu bộ câu hỏi một phần. Xem Journal để biết các công đoạn còn thiếu.</p>}
    {study?.canContinue&&<button disabled={pending} onClick={()=>void start("continue")}>Tiếp tục phần bị chặn</button>}
    {study?.canCompactSummary&&<button disabled={pending} onClick={()=>void start("continue")}>Hoàn tất tóm tắt toàn sách chưa gửi</button>}
    {study?.id&&<nav className="toolbar">
      <button aria-pressed={view==="summary"} onClick={()=>setView("summary")}>Tóm tắt</button>
      {!!study.questions&&<button aria-pressed={view==="quiz"} onClick={()=>setView("quiz")}>Quiz · {study.questions.length}</button>}
      {!!study.questions&&<button aria-pressed={view==="history"} onClick={()=>setView("history")}>Lịch sử</button>}
      {!study.readOnly&&<button onClick={()=>void journal()}>Tải Journal</button>}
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
    {view==="quiz"&&question&&<section>
      <select aria-label="Chọn câu" value={index} disabled={pending} onChange={e=>move(Number(e.target.value))}>
        {study!.questions!.map((x,i)=><option key={x.id} value={i}>Câu {i+1} · {x.role}{x.extra?" · Ngoài kế hoạch":""}</option>)}
      </select>
      <h2>{question.stem}</h2>
      {question.hasSource===false&&<p>Chưa xác định được đầy đủ liên kết nguồn.</p>}
      {question.gradable===false?<p>Chưa chấm được câu này vì khóa đáp án thiếu hoặc có nhiều bản khác nhau.</p>:
        <p>{question.format==="single_best"?"Chọn một phương án":question.format==="select_n"?"Chọn đúng "+question.count+" phương án":"Chọn tất cả phương án đúng"}</p>}
      <div className="quiz-options">{question.options.map(o=><label className={"quiz-option"+(reply?.key.includes(o.id)?" correct":"")} key={o.id}>
        <input type={question.format==="single_best"?"radio":"checkbox"} name="study-answer" checked={picked.includes(o.id)}
          disabled={pending||!!reply||study?.readOnly||question.gradable===false} onChange={()=>{setAttempt("");setPicked(question.format==="single_best"?[o.id]:
            picked.includes(o.id)?picked.filter(x=>x!==o.id):[...picked,o.id]);}}/>
        <span>{o.text}</span></label>)}</div>
      {reply?<div role="status" className="answer-explanation"><p>{reply.score?"Khớp khóa":"Chưa khớp khóa"}</p><p>{reply.explanation}</p>
        {question.options.map((option,number)=>{
          const review=reply.reviews?.find(item=>item.id===option.id);
          return review&&<details key={option.id}><summary>Phương án {number+1} · {reply.key.includes(option.id)?"Đúng":"Sai"}</summary>
            <p>{review.rationale}</p>
            {reply.sources.filter(anchor=>review.sources.includes(anchor.id)).map(anchor=><p key={anchor.id}><a href={sourceLink(anchor.page,anchor)} target="_blank" rel="noreferrer">Trang {anchor.page}</a> · {review.proofs?.find(proof=>proof.source===anchor.id)?.quote??anchor.text}</p>)}
          </details>;
        })}
        <details><summary>Căn cứ trong PDF</summary>{reply.sources.map(a=><p key={a.id}><a href={sourceLink(a.page,a)} target="_blank" rel="noreferrer">Trang {a.page}</a> · {a.headings.join(" / ")} · {a.text}</p>)}</details>
      </div>:!study?.readOnly&&question.gradable!==false&&<button onClick={()=>void grade()} disabled={pending||!picked.length||(question.count!==null&&picked.length!==question.count)}>Chấm điểm</button>}
      {question.gradable===false&&<div>
        {question.explanation&&<p>{question.explanation}</p>}
        {question.rationales?.map(info=><p key={info.id}>Phương án {question.options.findIndex(option=>option.id===info.id)+1} · {info.rationale}</p>)}
        {question.pages?.map(page=><a key={page} href={sourceLink(page)} target="_blank" rel="noreferrer">Trang {page} </a>)}
      </div>}
      <button disabled={pending||index+1>=study!.questions!.length} onClick={()=>move(index+1)}>Câu tiếp theo</button>
    </section>}
    {view==="history"&&<section>{(study?.history??[]).map((a,i)=><p key={i}>{new Date(a.at).toLocaleString()} · {a.question} · {a.score}/1</p>)}</section>}
  </main>;
}
