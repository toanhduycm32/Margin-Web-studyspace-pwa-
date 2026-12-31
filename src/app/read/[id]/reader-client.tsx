"use client";
import { downloadRuntime, enableJournal, observe } from "@/lib/client/api";
import { submitOnce } from "@/lib/client/quiz-attempt";
import { driveSections, sectionInventory } from "@/lib/client/section-quiz";
import type { ClinicalEnrollment, Progress, SectionRequest } from "@/lib/shared/section-quiz";

import { vietnameseMessage } from "@/lib/shared/messages";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { api, ApiError, sessionLostEvent, checkConnection } from "@/lib/client/api";
import { finalizeRequest } from "@/lib/client/finalize-request";
import type { TextPage } from "@/lib/client/extract";
import { NEMOTRON_COMPACT_PLAN } from "@/lib/shared/limits";
import { selectWitnesses } from "@/lib/shared/academic-relations";
import { tabHeaders } from "@/lib/client/api";
import { correctOptionIds } from "@/lib/shared/quiz";
import { sameQuizRead, type QuizRead, type ArtifactRead, answered, practiceOrders, quizReadChanged, quizReadChangedMessage, quizReadHeader, type PracticeQuestion, type ReaderArtifact, type Review, type HistoryRow, type SegmentRef } from "@/lib/shared/quiz-view";
import { confirmsAttempt } from "@/lib/shared/quiz-attempt";

import { sectionWordTarget, STUDY_RULE_VERSION } from "@/lib/shared/study-rules";
import { ADAPTIVE_QUIZ_PROFILE, ASSESSMENT_WORK_VERSION, BOUNDED_QUIZ_PROFILE, isNemotronLearningPlan, NEMOTRON_QUIZ_COVERAGE_PLAN, NEMOTRON_QUIZ_REPAIR_PLAN, QUIZ_COVERAGE_CONTINUATION_STEPS, QUIZ_PLAN_REVISION, QUIZ_REPAIR_CONTINUATION_STEPS, SUMMARY_WORK_VERSION } from "@/lib/shared/limits";
import { displayQuestionExplanation, questionGroups } from "@/lib/shared/learning-navigation";
import { repairVietnameseWordMixups } from "@/lib/shared/medical-typography";
import { cursorReceipt, readStudySession, studySessionKey, writeStudySession } from "@/lib/client/study-session";
import { otherQuizGaps, quizPracticeNavigation } from "@/lib/client/quiz-practice-navigation";
import { completedPrefix, runDependentWorkPool } from "@/lib/client/work-pool";
import { extractStudyPages as extractTextPages, sourceWarnings, academicWitnesses, prepareStudySource, summaryBoundaryContext } from "@/lib/client/learning-source";
import { createQuizBudgetInput } from "@/lib/client/quiz-budget-source";
import { allocateQuizBudget, quizBudgetOperationId, quizBudgetOperationIdentity } from "@/lib/shared/quiz-budget";
import { ArtifactPageLabel, artifactSourceNavigation } from "@/lib/client/artifact-source";
import { learningRequest } from "@/lib/client/learning-request";
import { ProviderBackpressure } from "@/lib/client/provider-backpressure";
import { artifactResumeOperation, generationKey, generationStorage, rememberedGeneration, rememberGeneration, forgetGeneration, waitForReader } from "@/lib/client/generation-session";
import type { ChunkProgress, DocumentRecord, DriveFile, GenerationIntent, GenerationOperation, RecoverableGeneration, SignedMap, SummaryStudySection } from "@/lib/shared/types";
import PageSurface from "./page-surface";
import SummaryContent from "./summary-content";

type ArtifactItem = { id: string; kind: string; sourceMd5: string; createdAt: string; completion?: "complete" | "partial";
  resumeOperationId?: string };
type ReaderLearningResources = { incomplete?: boolean; artifacts: ArtifactItem[]; recoverable?: RecoverableGeneration[] };
type WorkerClock = { elapsedMs: number; observedAt: number };
type Running = { stage: string; done: number; total: number; detail?: string; committing?: boolean; paused?: boolean; workerClock?: WorkerClock };

const workRevision = (kind: "summary" | "quiz") => kind === "quiz" ? ASSESSMENT_WORK_VERSION : SUMMARY_WORK_VERSION;

function ProcessingElapsed({ startedAt, workerClock }: { startedAt: number; workerClock?: WorkerClock }) {
  const [clock, setClock] = useState({ wall: startedAt, monotonic: 0 });
  useEffect(() => {
    const updateClock = () => setClock({ wall: Date.now(), monotonic: performance.now() });
    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, []);
  const elapsed = workerClock
    ? workerClock.elapsedMs + Math.max(0, clock.monotonic - workerClock.observedAt)
    : clock.wall - startedAt;
  const seconds = Math.max(0, Math.floor(elapsed / 1000));
  return <p className="processing-elapsed">Thời gian lượt này: {Math.floor(seconds / 60)} phút {seconds % 60} giây</p>;
}

function humanDate(value: string) {
  return new Intl.DateTimeFormat("vi-VN", { dateStyle: "medium" }).format(new Date(value));
}

function PagePosition({ page, total, onJump }: { page: number; total: number; onJump: (page: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  return <form className="current-page page-position" onSubmit={(event) => {
    event.preventDefault();
    const destination = Number(draft ?? page);
    if (!Number.isInteger(destination) || destination < 1 || destination > total) return;
    onJump(destination); setDraft(null); input.current?.blur();
  }}>
    <input ref={input} type="number" inputMode="numeric" enterKeyHint="go" min={1} max={total} step={1} required
      aria-label={`Đi tới trang PDF, từ 1 đến ${total}`} title="Nhập số trang rồi nhấn Enter" value={draft ?? page}
      onFocus={(event) => { setDraft(String(page)); event.currentTarget.select(); }}
      onChange={(event) => setDraft(event.target.value)} onBlur={() => setDraft(null)}
      onKeyDown={(event) => { if (event.key === "Escape") { setDraft(null); event.currentTarget.blur(); } }} />
    <span aria-hidden="true">/ {total}</span>
  </form>;
}

export default function ReaderClient({ id }: { id: string }) {
  const router = useRouter();
  const [record, setRecord] = useState<DocumentRecord | null>(null);
  const [file, setFile] = useState<DriveFile | null>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [width, setWidth] = useState(760);
  const [near, setNear] = useState<Set<number>>(new Set([1, 2]));
  const [currentPage, setCurrentPage] = useState(1);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [artifacts, setArtifacts] = useState<ArtifactItem[]>([]);
  const [learning,setLearning]=useState<"loading"|"ready"|"incomplete"|"failed">("loading");
  const [configured,setConfigured]=useState(false);
  const [configError,setConfigError]=useState(false);
  const [positionMessage,setPositionMessage]=useState("");
  const recoverableRef = useRef<RecoverableGeneration[]>([]);
  const [active, setActive] = useState<ReaderArtifact | null>(null);
  const [historyOnly,setHistoryOnly]=useState(false);
  const [answers, setAnswers] = useState<number[][]>([]);
  const [optionOrders, setOptionOrders] = useState<number[][]>([]);
  const [quizPage, setQuizPage] = useState(0);
  const [subtopic, setSubtopic] = useState("");
  const [panelWidth, setPanelWidth] = useState(46);
  const [expanded, setExpanded] = useState(false);
  const [review,setReview] = useState<Review|null>(null);
  const submitted = review?.attempt;
  const [history,setHistory] = useState<HistoryRow[]>([]);
  const [detailId,setDetailId] = useState("");
  const [reviewPage,setReviewPage] = useState(0);
  const [reviewTopic,setReviewTopic] = useState("");
  const actionRef = useRef(0);
  const [isSubmitting, setIsSubmitting] = useState(false);


  const [running, setRunning] = useState<Running | null>(null);
  const [error, setError] = useState("");
  const [sourceIssues,setSourceIssues]=useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [resumable, setResumable] = useState<Set<string>>(new Set());
  const expiredOperations = useRef(new Set<string>());
  const contentRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const processingStartedRef = useRef(0);
  const activeIdRef = useRef<string | null>(null);
  const quizReadRef = useRef<string | undefined>(undefined);
  const resourceRequestRef = useRef(0);
  const [workerRun, setWorkerRun] = useState<string | null>(null);
  const stopWork = useRef<(() => void) | null>(null);
  const submittingRef = useRef(false);
  const accountRef = useRef("");
  const [intentId, setIntentId] = useState("");
  const [locked, setLocked] = useState(false);
  const [anchor, setAnchor] = useState<{ page: number; offset: number; scope:string; focus: Element | null } | null>(null);
  const connectionRef=useRef("");
  const clinicalEnrollmentRef=useRef<ClinicalEnrollment | undefined>(undefined);
  const returning = useRef(false);
  const navigation = useRef(0);
  const saveTarget = useRef<(() => void) | null>(null);
  const [journalReady,setJournalReady]=useState(false);
  const [privateStudy,setPrivateStudy]=useState(false);
  const [catalogProtocol,setCatalogProtocol]=useState("");
  const [catalogReady,setCatalogReady]=useState(false);
  const [sourceFocus,setSourceFocus]=useState("");
  const [autonomousStudy,setAutonomousStudy]=useState(false);
  const readOnce=useRef(false);
  const readerEpoch=useRef(0);
  const withdrawn=useRef(false);
  function withdraw(message:string) {
    if(withdrawn.current)return;
    withdrawn.current=true;
    readerEpoch.current++;
    navigation.current++;
    abortRef.current?.abort();
    preparedRef.current=null;
    clinicalEnrollmentRef.current=undefined;
    accountRef.current="";connectionRef.current="";
    recoverableRef.current=[];
    invalidateQuizRead();
    setAnchor(null); setWorkerRun(null); setRunning(null);
    setSourceIssues([]);setArtifacts([]); setResumable(new Set());
    setRecord(null); setFile(null); setPdf(null);
    setNotice("");setError(message);
  }
  const invalidAccess=(error:unknown)=>error instanceof ApiError &&
    (error.code===quizReadChanged || [401,403,404,409,412].includes(error.status));
  async function confirmSource(source:DriveFile) {
    const epoch=readerEpoch.current;
    if(withdrawn.current)throw Error("Phiên đọc đã kết thúc.");
    try {
      const current=await api<{file:DriveFile}>("/api/library/"+encodeURIComponent(id));
      if(epoch!==readerEpoch.current) throw Error("Phiên đọc đã kết thúc.");
      if(!source.version || current.file.id!==source.id || current.file.version!==source.version ||
          current.file.md5Checksum!==source.md5Checksum)throw new ApiError(412,"PDF đã đổi. Hãy mở lại tài liệu.");
    } catch(error) {
      if(epoch===readerEpoch.current && invalidAccess(error))withdraw("Không còn xác nhận được phiên bản PDF. Hãy mở lại tài liệu.");
      throw error;
    }
  }
  const onPaint=useCallback(()=>{
    if (!readOnce.current && journalReady && file?.id===id && file.version && file.md5Checksum) {
      readOnce.current=true;
      observe("read");
    }
  },[id,file,journalReady]);
  const positionRef = useRef({ page: 1, offset: 0 });
  const layoutPositionRef = useRef<{ page: number; offset: number } | null>(null);
  const measuredWidthRef = useRef(760);
  const preparedRef = useRef<{ key: string; pdf: PDFDocumentProxy; pages: TextPage[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    withdrawn.current=false;
    const lost=()=>{cancelled=true;withdraw("Phiên Google đã đổi. Hãy mở lại thư viện.");};
    window.addEventListener(sessionLostEvent,lost);
    clinicalEnrollmentRef.current=undefined;
    async function load() {
      try {
        const account = await api<{ email:string; connectedAt:string }>("/api/auth/me");
        if(cancelled)return;
        readOnce.current=false;
        connectionRef.current=JSON.stringify([account.email,account.connectedAt]);
        setAnchor(null); returning.current=false;
        // Opening a PDF depends only on authenticated metadata and source access.
        setLearning("loading");setConfigured(false);setConfigError(false);setPositionMessage("");setArtifacts([]);recoverableRef.current=[];
        const document=await api<{record:DocumentRecord; file:DriveFile; changed:boolean; quizEnrollment?:ClinicalEnrollment}>(`/api/library/${encodeURIComponent(id)}`);
        if (cancelled) return;
        await checkConnection(connectionRef.current);
        if(cancelled)return;
        clinicalEnrollmentRef.current=document.quizEnrollment;
        setRecord(document.record); setFile(document.file);
        void api<{journal?:boolean;privateStudy?:boolean;autonomousStudy?:boolean;catalogProtocol?:string;catalogReady?:boolean}>("/api/config").then(async config=>{
          if(cancelled||withdrawn.current)return;
          setPrivateStudy(config.privateStudy===true);
          setAutonomousStudy(config.autonomousStudy===true||!!config.catalogProtocol);
          setCatalogProtocol(config.catalogProtocol??"");
          setCatalogReady(config.catalogReady===true);
          setConfigured(true);
          const ok=config.journal&&await enableJournal(connectionRef.current,id).then(()=>true,()=>false);
          if(!cancelled&&!withdrawn.current)setJournalReady(!!ok);
        }).catch(()=>{if(!cancelled)setConfigError(true)});
        const prior = document.record.progress;
        const same = (prior.sourceMd5 || document.record.importedMd5) === document.file.md5Checksum &&
          (!prior.revision || prior.revision === document.file.version);
        positionRef.current = same ? { page: prior.page, offset: prior.offset } : { page: 1, offset: 0 };
        const sourceLink = new URLSearchParams(window.location.search);
        const sourcePage = Number(sourceLink.get("sourcePage"));
        const revision=sourceLink.get("driveRevision");
        if (Number.isSafeInteger(sourcePage) && sourcePage>0 && sourceLink.get("sourceRevision")===document.file.md5Checksum &&
          (!revision||revision===document.file.version)){
          const fraction=Number(sourceLink.get("sourceOffset"));
          positionRef.current = { page: sourcePage, offset:Number.isFinite(fraction)&&fraction>=0&&fraction<=1?fraction:0 };
          const line=Number(sourceLink.get("sourceLine"));
          if(revision&&sourceLink.has("sourceLine")&&Number.isSafeInteger(line)&&line>=0)
            setSourceFocus("Nguồn trang "+sourcePage+" · dòng trích xuất "+(line+1));
        }else if(sourcePage)setNotice("Nguồn đã đổi. Hãy mở lại học liệu của đúng phiên bản.");
        setCurrentPage(positionRef.current.page);
        if (document.changed) setNotice("PDF đã thay đổi trong Drive. Học liệu cũ thuộc phiên bản trước của tài liệu.");
        if (!cancelled) accountRef.current = account.email;
        void refreshArtifacts(document.file.md5Checksum).catch(()=>{});
      } catch (caught) { if (!cancelled) setError(caught instanceof Error ? caught.message : "Could not open this PDF."); }
    }
    void load();
    return () => { window.removeEventListener(sessionLostEvent,lost); cancelled = true; readerEpoch.current++; navigation.current++; resourceRequestRef.current++; actionRef.current++; abortRef.current?.abort(); };
  }, [id]);

  useEffect(() => {
    if (!historyOnly && active?.kind === "quiz" && connectionRef.current && optionOrders.length && activeIdRef.current===active.id) {
      if (!writeStudySession(studySessionKey(connectionRef.current, id, active.id + ":" + active.sourceMd5),
        { answers, orders: optionOrders, group: quizPage, subtopic, intent: intentId, locked }))
        setNotice("Chưa lưu được nháp trên trình duyệt. Giữ tab này mở.");
    }
  }, [active?.id, historyOnly, answers, optionOrders, quizPage, subtopic, id, intentId, locked]);

  useEffect(() => {
    if (!sheetOpen) return;
    const mobile = window.matchMedia("(max-width: 999px)");
    const previous = document.body.style.overflow;
    const update = () => { document.body.style.overflow = mobile.matches ? "hidden" : previous; };
    update(); mobile.addEventListener("change", update);
    return () => { mobile.removeEventListener("change", update); document.body.style.overflow = previous; };
  }, [sheetOpen]);

  useEffect(() => {
    if (!file||file.id!==id) return;
    const source = file;
    let cancelled = false;
    let task: { promise: Promise<PDFDocumentProxy>; destroy: () => Promise<void> } | null = null;
    let rangeFailure: Error | null = null;
    async function open() {
      try {
        const { openDrivePdf } = await import("@/lib/client/pdf-range");
        if (cancelled) return;
        task = openDrivePdf(id, source, (failure) => {
          rangeFailure = failure;
          if (!cancelled) {
            withdraw(failure.message);
          }
        });
        const loaded = await task.promise;
        if (cancelled) { await loaded.destroy(); return; }
        await confirmSource(source);
        if(!cancelled && !withdrawn.current)setPdf(loaded);
      } catch (caught) { if (!cancelled) setError(rangeFailure ? (rangeFailure as Error).message :
        caught instanceof Error ? caught.message : "PDF could not be rendered."); }
    }
    const check=()=>{if(!cancelled)void confirmSource(source).catch(()=>{});};
    window.addEventListener("focus",check);
    window.addEventListener("pageshow",check);
    void open();
    return () => {
      cancelled = true;
      window.removeEventListener("focus",check);window.removeEventListener("pageshow",check);
      void task?.destroy();
    };
  }, [file, id]);

  useEffect(() => {
    if (!contentRef.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const nextWidth = Math.max(280, Math.min(850, entry.contentRect.width));
      if(returning.current)layoutPositionRef.current=null;
      if (Math.abs(nextWidth - measuredWidthRef.current) < 0.5) return;
      if(!returning.current)layoutPositionRef.current ||= { ...positionRef.current };
      measuredWidthRef.current = nextWidth;
      setWidth(nextWidth);
    });
    observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [pdf]);

  useLayoutEffect(() => {
    const position = layoutPositionRef.current;
    if (!pdf || !position) return;
    // Layout changes every page's height. Restore the same page-relative reading
    // point after React has resized the surfaces, before accepting scroll updates.
    const restore = () => {
      if(returning.current || position!==layoutPositionRef.current)return;
      const target = document.getElementById(`pdf-page-${position.page}`);
      if (target) window.scrollTo({ top: target.getBoundingClientRect().top + window.scrollY +
        target.clientHeight * position.offset - Math.min(window.innerHeight * 0.42, window.innerHeight - 50), behavior: "instant" });
    };
    restore();
    const frame = requestAnimationFrame(() => { restore(); layoutPositionRef.current = null; });
    return () => cancelAnimationFrame(frame);
  }, [width, pdf]);

  useEffect(() => {
    if (!pdf) return;
    const observer = new IntersectionObserver((entries) => {
      setNear((old) => {
        const next = new Set(old);
        let changed = false;
        for (const entry of entries) {
          const number = Number((entry.target as HTMLElement).dataset.readerPage);
          if (entry.isIntersecting && !next.has(number)) { next.add(number); changed = true; }
          if (!entry.isIntersecting && next.delete(number)) changed = true;
        }
        return changed ? next : old;
      });
    }, { rootMargin: "900px 0px" });
    document.querySelectorAll("[data-reader-page]").forEach((element) => observer.observe(element));
    const initial=navigation.current;
    const restore = setTimeout(() => {
      if(initial!==navigation.current || returning.current)return;
      const target = document.getElementById(`pdf-page-${Math.min(pdf.numPages, positionRef.current.page)}`);
      if (target) window.scrollTo({ top: target.getBoundingClientRect().top + window.scrollY +
        target.clientHeight * positionRef.current.offset - Math.min(window.innerHeight * 0.42, window.innerHeight - 50), behavior: "instant" });
    }, 200);
    return () => { clearTimeout(restore); observer.disconnect(); };
  }, [pdf]);

  useEffect(() => {
    if (!pdf || !record || file?.id!==id) return;
    let raf = 0;
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    let version = record.progress.version ?? 0;
    const connection=connectionRef.current;
    let writing=false,dirty=false,disposed=false;
    let queued:typeof positionRef.current|undefined;
    const path = "/api/library/" + encodeURIComponent(id);
    const save = async (position=positionRef.current):Promise<void> => {
      if (new URLSearchParams(window.location.search).has("sourcePage")) return;
      if (withdrawn.current || !dirty || !file?.version || returning.current) return;
      if(!connection||connectionRef.current!==connection)return;
      if (writing) { queued={...position}; return; }
      let acknowledged=false;
      const op = crypto.randomUUID();
      const snapshot = { ...position, op, version, sourceMd5: file.md5Checksum, revision: file.version };
      writing = true; dirty=false;
      try {
        const { progress } = await api<{ progress: DocumentRecord["progress"] }>(path, {
          method: "PATCH", body: JSON.stringify(snapshot), keepalive: true,
        }).catch(async error => {
          if(disposed||withdrawn.current||invalidAccess(error)&&(error as ApiError).status!==409)throw error;
          const result=await api<{record:DocumentRecord;file:DriveFile}>(path);
          if(result.file.id!==id||result.file.version!==snapshot.revision||result.file.md5Checksum!==snapshot.sourceMd5)
            throw new ApiError(412,"PDF đã đổi.");
          await checkConnection(connectionRef.current);
          return {progress:result.record.progress};
        });
        const receipt=cursorReceipt(snapshot,progress);
        version=receipt.version;
        acknowledged=receipt.own;
        if(!receipt.own)dirty=false;
        if(!disposed)setPositionMessage(receipt.own?"":"Vị trí đã đổi ở thẻ khác. Cuộn tiếp để lưu vị trí mới từ thẻ này.");
      } catch (error) {
        if(!disposed && invalidAccess(error) && (error as ApiError).status!==409)withdraw("Không còn xác nhận được phiên bản PDF. Hãy mở lại tài liệu.");
        else if(!disposed)setPositionMessage("Chưa lưu được vị trí. Cuộn tiếp để thử lưu vị trí mới.");
      } finally {
        writing = false;
        const next=queued;
        queued=undefined;
        // A queued movement may outlive this view. Only advance from our
        // exact ACK, using the original document and a rechecked connection.
        if(next&&acknowledged){
          if(disposed){
            try{await checkConnection(connection);await save(next)}catch{/* Session changed. */}
          }else void save();
        }
      }
    };
    saveTarget.current=()=>{dirty=true;if(saveTimer)clearTimeout(saveTimer); void save();};
    let sequence=0;
    const measure = () => {
      raf=0;
      if (sequence!==navigation.current || returning.current || layoutPositionRef.current) return;
      const area = contentRef.current?.getBoundingClientRect();
      const element = document.elementFromPoint(area ? area.left + area.width / 2 : window.innerWidth / 2, Math.min(window.innerHeight * 0.42, window.innerHeight - 50))
        ?.closest<HTMLElement>("[data-reader-page]");
      if (!element) return;
      const page = Number(element.dataset.readerPage);
      const rect = element.getBoundingClientRect();
      if (!Number.isInteger(page)) return;
      const offset = Math.max(0, Math.min(1, (window.innerHeight * 0.42 - rect.top) / Math.max(1, rect.height)));
      if(positionRef.current.page===page&&positionRef.current.offset===offset)return;
      dirty=true;
      positionRef.current = { page, offset };
      setCurrentPage(page);
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 1200);
    };
    const update=()=>{
      sequence=navigation.current;
      cancelAnimationFrame(raf);
      raf=requestAnimationFrame(measure);
    };
    const flush=()=>{
      if(raf){cancelAnimationFrame(raf);measure()}
      if(saveTimer)clearTimeout(saveTimer);
      void save();
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener("pagehide",flush);
    window.addEventListener("scroll", update, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed=true; saveTarget.current=null;
      window.removeEventListener("pagehide",flush);
      window.removeEventListener("scroll", update); document.removeEventListener("visibilitychange", onVisibility);
      cancelAnimationFrame(raf); if (saveTimer) clearTimeout(saveTimer); save();
    };
  }, [pdf, record?.sourceId, id,file?.version,file?.md5Checksum]);

  async function refreshArtifacts(md5=file?.md5Checksum) {
    const epoch=readerEpoch.current;
    const current=()=>!withdrawn.current&&readerEpoch.current===epoch;
    try{
      const saved=await api<ReaderLearningResources>(`/api/library/${encodeURIComponent(id)}/artifacts`);
      if(!current())return;
      await checkConnection(connectionRef.current);
      if(!current())return;
      setArtifacts(saved.artifacts);
      recoverableRef.current=saved.recoverable??[];
      setLearning(saved.incomplete?"incomplete":"ready");
      if(current()&&md5)setResumable(new Set((["summary","quiz"] as const).filter(kind=>
        rememberedGeneration(generationKey(accountRef.current,workRevision(kind),id,md5,kind),...generationStorage())||
        recoverableRef.current.some(item=>item.kind===kind&&item.sourceMd5===md5)||
        saved.artifacts.some(item=>item.kind===kind&&item.sourceMd5===md5&&item.resumeOperationId))));
    }catch(error){
      if(current())setLearning("failed");
      throw error;
    }
  }

  function recoverableOperation(kind: "quiz" | "summary", sourceMd5: string) {
    return recoverableRef.current.find((item) => item.kind === kind && item.sourceMd5 === sourceMd5 &&
      !expiredOperations.current.has(item.id))?.id;
  }

  function invalidateQuizRead() {
    resourceRequestRef.current++;
    actionRef.current++;
    activeIdRef.current = null;
    quizReadRef.current = undefined;
    submittingRef.current = false;
    setIsSubmitting(false);
    setHistoryOnly(false);setSheetOpen(false);setAnchor(null);
    setAnswers([]);setOptionOrders([]);setIntentId("");setLocked(false);setSubtopic("");
    setActive(null);
    setHistory([]);
    setDetailId("");
    setReview(null);
    setError(quizReadChangedMessage);
  }

  async function openArtifact(artifactId: string, expected?: ReaderArtifact, operation?: string) {
    if(withdrawn.current)return;
    const requestId = ++resourceRequestRef.current;
    actionRef.current++; submittingRef.current=false;setIsSubmitting(false);
    setError("");
    try {
      const result = await api<ArtifactRead>(`/api/artifacts/${artifactId}`);
      if (requestId !== resourceRequestRef.current) return;
      if (expected && operation) {
        if(expected.kind==="quiz" && expected.section && expected.generation?.operationId!==operation)
          throw Error("Sai lượt tạo câu hỏi.");
        if (result.artifact.kind !== expected.kind || (expected.kind === "quiz" && (!expected.stamp ||
          expected.view!=="practice-v1" || expected.revision && expected.revision!==file?.version)) ||
          result.artifact.documentId !== id || result.artifact.sourceMd5 !== file?.md5Checksum ||

          expected.generation && result.artifact.generation?.operationId !== operation ||
          JSON.stringify(expected) !== JSON.stringify(result.artifact)) throw Error("Chưa mở được đúng bản đã lưu.");
        }
      const account=await api<{email:string;connectedAt:string}>("/api/auth/me");
      if(requestId!==resourceRequestRef.current || connectionRef.current!==JSON.stringify([account.email,account.connectedAt]))return;
      if (result.artifact.id !== artifactId || result.artifact.documentId !== id ||
          result.artifact.kind==="quiz" && (!result.artifact.stamp || result.artifact.view!=="practice-v1")) throw Error("Sai học liệu.");
      const readContext = result.artifact.kind === "quiz" ? result.readContext : undefined;
      const historical=result.historyOnly===true;
      if(result.artifact.kind==="quiz" && result.artifact.section &&
          (!readContext || typeof result.historyOnly!=="boolean" || !result.artifact.revision ||
            historical && !!expected || !historical && (result.artifact.revision!==file?.version ||
              result.artifact.sourceMd5!==file?.md5Checksum))) {
        invalidateQuizRead();return;
      }
      setHistoryOnly(historical);setAnchor(null);
      quizReadRef.current = readContext;
      activeIdRef.current = result.artifact.id; observe("reopen");
      setHistory([]); setDetailId("");setReview(null);
      const quiz = result.artifact.kind === "quiz" ? result.artifact.payload.questions : [];

      const counts = quiz.map(q=>q.options.length);
      const restored = !historical && connectionRef.current && quiz.length ?
        readStudySession(studySessionKey(connectionRef.current,id,result.artifact.id+":"+result.artifact.sourceMd5),counts) ??
        (readContext ? null : readStudySession(studySessionKey(accountRef.current,id,result.artifact.id+":"+result.artifact.sourceMd5),counts) ??
          readStudySession(studySessionKey(accountRef.current,id,result.artifact.id),counts)) : null;
      setIntentId(historical ? "" : restored?.intent || crypto.randomUUID()); setLocked(!!restored?.locked);
      setActive(result.artifact); setReview(null); setAnswers(restored?.answers || []);
      setQuizPage(Math.min(restored?.group || 0, Math.max(0, (result.artifact.kind==="quiz" ? result.artifact.groups.length : 0) - 1)));
      setSubtopic(restored?.subtopic || ""); setSheetOpen(true);
      setOptionOrders(restored?.orders.map((row,i)=>quiz[i].shuffle?row:quiz[i].options.map((_,j)=>j)) || practiceOrders(quiz));
      if (result.artifact.kind === "quiz") {
        try {
          const attempts = await api<{attempts:HistoryRow[]} & QuizRead>(`/api/artifacts/${artifactId}/attempts`,
            {headers:readContext ? {[quizReadHeader]:readContext} : {}});
          if (requestId !== resourceRequestRef.current || activeIdRef.current !== artifactId) return;
          if (!sameQuizRead(attempts,readContext,historical)) { invalidateQuizRead(); return; }
          setHistory(rows=>[...rows,...attempts.attempts.filter(row=>!rows.some(saved=>saved.id===row.id))]);
        } catch (error) {
          if (requestId !== resourceRequestRef.current || activeIdRef.current !== artifactId) return;
          if (invalidAccess(error)) {
            invalidateQuizRead();
            return;
          }
          setError("Đã mở câu hỏi. Chưa tải được lịch sử, hãy mở lại bộ này để thử lại.");
          return "history";
        }
      }

      return "active";
    } catch (caught) {
      if(requestId!==resourceRequestRef.current)return;
      if(invalidAccess(caught)) invalidateQuizRead();
      setError(caught instanceof Error ? caught.message : "Chưa mở được học liệu.");
    }
  }

  const knowledgePath = "/api/library/" + encodeURIComponent(id) + "/knowledge";
  async function downloadQuizJournal(operationId: string, sourceMd5: string) {
    const query = new URLSearchParams({ documentId:id, operationId, sourceMd5 });
    setError("");
    try {
      const context=quizReadRef.current,opening=resourceRequestRef.current;
      if(historyOnly || !context || active?.kind!=="quiz")return;
      const {readContext,historyOnly:archived,...journal}=await api<QuizRead & Record<string,unknown>>(
        "/api/ai/section-quiz/journal?"+query,{headers:{"X-Margin-Bank":active.id,"X-Margin-View":active.stamp,[quizReadHeader]:context}});
      if(opening!==resourceRequestRef.current)return;
      if(!sameQuizRead({readContext,historyOnly:archived},context)){invalidateQuizRead();return;}
      const url = URL.createObjectURL(new Blob([JSON.stringify(journal,null,2)],{type:"application/json"}));
      const link = document.createElement("a");
      link.href = url;
      link.download = "Margin-Quiz-Journal-" + operationId.slice(0,8) + ".json";
      document.body.appendChild(link);
      link.click(); observe("export");
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url),60_000);
    } catch (error) {
      if(invalidAccess(error))invalidateQuizRead();
      else setError(error instanceof Error ? error.message : "Chưa thể tải nhật ký tạo Quiz.");
    }
  }

  async function downloadKnowledge() {
    if (!pdf || !file?.md5Checksum || abortRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;
    processingStartedRef.current = Date.now();
    setError(""); setNotice("");
    setRunning({ stage: "Đang đọc toàn bộ tài liệu", done: 0, total: pdf.numPages });
    try {
      const pages = await extractTextPages(pdf, (done, total) =>
        setRunning({ stage: "Đang đọc toàn bộ tài liệu", done, total }), controller.signal);
      setSourceIssues(sourceWarnings(pages));
      const study = await prepareStudySource(pdf, pages, { kind: "summary", executionPlan: NEMOTRON_COMPACT_PLAN, sourceFormat: "layout-v2" });
      setRunning({ stage: "Đang lưu ghi chú riêng vào Drive", done: 0, total: 1 });
      const selection = selectWitnesses(study.materials?.pages ?? study.pages, study.sections);
      await confirmSource(file);
      const response = await fetch(knowledgePath, { method: "POST", signal: controller.signal,
        headers: { ...tabHeaders(), "Content-Type": "application/json" }, body: JSON.stringify({ sourceMd5: file.md5Checksum, selection, export: true }) });
      if (!response.ok) throw new Error((await response.json()).error || "Chưa thể tải ghi chú.");
      const content=await response.blob();
      await confirmSource(file);controller.signal.throwIfAborted();
      const url = URL.createObjectURL(content);
      const link = document.createElement("a");
      link.href = url;
      link.download = "Margin-" + file.md5Checksum.slice(0, 12) + ".md";
      document.body.appendChild(link);
      link.click(); observe("export");
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setNotice("Đã lưu ghi chú trên Drive và yêu cầu tải bản Markdown. Kiểm tra các ý đã chọn với trang gốc.");
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Chưa thể tải ghi chú.");
    } finally { abortRef.current = null; setRunning(null); }
  }

  async function run(kind: "summary" | "quiz", intent: GenerationIntent, targetOperationId?: string) {
    if (!pdf || !file?.md5Checksum || abortRef.current) return;
    setWorkerRun(null);
    const controller = new AbortController(); abortRef.current = controller;
    processingStartedRef.current = Date.now();
    const requestedCount = 0;
    const profile = kind === "summary" ? "medical" as const : undefined;
    const evidenceMode = kind === "quiz" ? "research" as const : "pdf" as const;
    const contracts = kind === "quiz" ? { assessmentWorkVersion: ASSESSMENT_WORK_VERSION } :
      { summaryWorkVersion: SUMMARY_WORK_VERSION };
    let operationKey = "";
    let operationId = "";
    let totalChunks = 0;
    const signed: (SignedMap|SegmentRef)[] = [];
    setError(""); setNotice(""); setSheetOpen(true);
    setRunning({ stage: "Đang chuẩn bị tài liệu", done: 0, total: 1 });
    try {
      const [config, account] = await Promise.all([api<{ missing: string[]; aiWorkers: number; worker?: string; workerCapability?:string; boundedQuiz?: boolean; sectionQuiz?: boolean; academicQuiz?: boolean; academicSummary?: boolean; verifiedSummary?: boolean; knowledge?: boolean }>("/api/config"), api<{ email: string }>("/api/auth/me")]);

      if (kind === "quiz" && intent === "fresh" && config.worker &&
        (config.worker !== "section-v2/sqlite-1/roles-2/parser-2/policy-2" || config.workerCapability!=="section-local/sqlite-3/quiz-7/parser-3"))
        throw Error("Chưa có worker cục bộ tương thích. Kiểm tra máy chủ trước khi tạo Quiz.");
      if (config.missing.includes("NVIDIA_API_KEY")) throw new Error("Add NVIDIA_API_KEY to .env.local before using AI.");
      setRunning({ stage: "Đang đọc toàn bộ tài liệu", done: 0, total: pdf.numPages });
      const preparedKey=JSON.stringify([connectionRef.current,id,file.md5Checksum,file.version,STUDY_RULE_VERSION]);
      if (preparedRef.current?.key !== preparedKey || preparedRef.current.pdf !== pdf) {
        preparedRef.current = null;
        const pages = await extractTextPages(pdf, (done, total) => setRunning({ stage: "Đang đọc toàn bộ tài liệu", done, total }), controller.signal);
        setSourceIssues(sourceWarnings(pages));
        preparedRef.current = { key: preparedKey, pdf, pages };
      }
      const { pages } = preparedRef.current;
      await confirmSource(file);
      controller.signal.throwIfAborted();
      operationKey = generationKey(account.email, workRevision(kind), id, file.md5Checksum, kind);
      const remembered = rememberedGeneration(operationKey, ...generationStorage());
      const savedOperation = artifacts.find((item) => item.kind === kind && item.sourceMd5 === file.md5Checksum &&
        item.resumeOperationId && !expiredOperations.current.has(item.resumeOperationId))?.resumeOperationId;
      const previousOperation = targetOperationId || remembered || recoverableOperation(kind, file.md5Checksum) || savedOperation;
      if (intent === "resume" && !previousOperation) {
        setResumable((old) => { const next = new Set(old); next.delete(kind); return next; });
        setNotice("Không còn lượt đang dở cho tài liệu này. Bạn có thể bắt đầu lượt tạo mới.");
        return;
      }
      const continuing = intent === "resume" ? previousOperation : undefined;
      const freshBounded = kind === "quiz" && intent === "fresh" && config.boundedQuiz;
      const clinicalEnrollment = kind==="quiz" && intent==="fresh" ? clinicalEnrollmentRef.current : undefined;
      if (clinicalEnrollment && (!freshBounded || !config.academicQuiz || !config.sectionQuiz || !config.worker))
        throw Error("Cấu hình của lượt đã thẩm định đã thay đổi. Hãy mở lại tài liệu.");
      const resumeId = continuing ? crypto.randomUUID() : undefined;
      operationId = continuing || crypto.randomUUID();
      console.info("ai_source_ready", { operationId, kind, intent, pages: pdf.numPages,
        elapsedMs: Date.now() - processingStartedRef.current });
      if (!freshBounded) {
        rememberGeneration(operationKey, operationId, ...generationStorage());
        setResumable((old) => new Set(old).add(kind));
      }
      const waitUntilReady = async () => {
        await waitForReader(controller.signal, () => setRunning((old) => old && ({ ...old, paused: true })));
        // Keep the actual work stage while hidden, then restore it immediately.
        // A long resumed request must not continue to look paused until it ends.
        setRunning((old) => old?.paused ? { ...old, paused: false } : old);
      };
      await waitUntilReady();
      const initial = freshBounded ? await prepareStudySource(pdf, pages, { kind: "quiz", sourceFormat: "layout-v2",
        executionPlan: NEMOTRON_QUIZ_COVERAGE_PLAN, quizProfile: BOUNDED_QUIZ_PROFILE }) : undefined;
      let budgetSource;
      let budgetNonce;
      let candidate:Awaited<ReturnType<typeof sectionInventory>> | undefined;
      if (initial) {
        setRunning({ stage: "Đang lập phạm vi và ngân sách câu hỏi", done: 0, total: 1 });
        budgetSource = await createQuizBudgetInput(initial.pages, initial.semanticPlan.coverage, initial.sections, initial.materials?.guides, config.academicQuiz);
        budgetNonce = clinicalEnrollment?.nonce ?? operationId;
        const budget = allocateQuizBudget(budgetSource,config.academicQuiz);
        if (config.worker && config.sectionQuiz && budget.academic?.clinicalTargets.some(Boolean) && !clinicalEnrollment?.appraisal)
          throw Error("Chưa thể tạo trắc nghiệm vì thiếu hồ sơ thẩm định lâm sàng hợp lệ. Hãy mở lại tài liệu sau khi hồ sơ được xác nhận.");
        const identity = quizBudgetOperationIdentity(budgetNonce,id,file.md5Checksum,budget);
        const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
        operationId = quizBudgetOperationId(Array.from(new Uint8Array(hash), (value) => value.toString(16).padStart(2, "0")).join(""));
        candidate = config.sectionQuiz ? await sectionInventory(id,file.md5Checksum,allocateQuizBudget(budgetSource,true),initial.inventoryPages) : undefined;
        if (clinicalEnrollment && (operationId!==clinicalEnrollment.operationId || candidate?.contract.inventory!==clinicalEnrollment.inventory ||
          !budget.academic?.clinicalTargets.some(Boolean))) throw Error("Ngân sách hoặc nội dung đã khác lượt được thẩm định. Chưa bàn giao cho worker.");
        if (controller.signal.aborted) return;
        rememberGeneration(operationKey, operationId, ...generationStorage());
        setResumable((old) => new Set(old).add(kind));
      }
      let knowledgeId: string | undefined;
      if (intent === "fresh" && config.knowledge && (freshBounded || kind === "summary" && config.verifiedSummary)) {
        const study = initial ?? await prepareStudySource(pdf, pages, { kind, sourceFormat: "layout-v2", executionPlan: NEMOTRON_COMPACT_PLAN });
        const selection = (kind === "quiz" ? config.academicQuiz : config.academicSummary) ?
          academicWitnesses(study) : selectWitnesses(study.materials?.pages ?? study.pages, study.sections);
        if (selection.witnesses.length) {
          setRunning({ stage: "Đang đối chiếu ghi chú theo chương", done: 0, total: 1 });
          knowledgeId = (await api<{ id: string }>(knowledgePath, { method: "POST", signal: controller.signal,
            body: JSON.stringify({ sourceMd5: file.md5Checksum, selection }) })).id;
        }
      }
      const activate = async (artifact: ReaderArtifact) => {
        const status = await openArtifact(artifact.id,artifact,operationId);
        if (!status) throw Error("Đã lưu nhưng chưa mở được đúng ngân hàng. Chọn tiếp tục để thử lại.");
        forgetGeneration(operationKey,...generationStorage(),operationId,true);
        expiredOperations.current.add(operationId);
        const refreshed = await refreshArtifacts().then(() => true,() => false);
        if (activeIdRef.current !== artifact.id) return;
        setResumable(old => {
          const next = new Set(old);
          if (!recoverableOperation(kind,file.md5Checksum!) && !rememberedGeneration(operationKey,...generationStorage())) next.delete(kind);
          return next;
        });
        setNotice(refreshed ? "Đã mở đúng bộ câu hỏi đã lưu." : "Đã mở bộ câu hỏi. Hãy tải lại danh sách.");
      };
      await confirmSource(file);controller.signal.throwIfAborted();
      const opened = await api<{ artifact?: ReaderArtifact; operation?: GenerationOperation; dailyCallLimit?: number }>("/api/ai/begin", { method: "POST", signal: controller.signal,
        body: JSON.stringify({ id: operationId, documentId: id, sourceMd5: file.md5Checksum, kind, intent,
          ...(intent === "fresh" ? { sourceFormat: "layout-v2" } : {}),
          ...(kind === "quiz" ? { quizProfile: freshBounded || intent === "resume" ? BOUNDED_QUIZ_PROFILE : ADAPTIVE_QUIZ_PROFILE } : {}),
          budgetSource, budgetNonce, knowledgeId, sectionQuiz:candidate ? {...candidate.contract,version:config.worker ? "section-v2" : "section-v1",revision:file.version,
            ...(clinicalEnrollment ? {expectedAppraisal:clinicalEnrollment.appraisal} : {})} : undefined }) });
      if(opened.operation?.id===operationId || opened.artifact?.generation?.operationId===operationId)
        observe("run_link",operationId);
      if (clinicalEnrollment && (opened.operation?.id!==clinicalEnrollment.operationId ||
          opened.operation.sectionQuiz?.clinicalAppraisal!==clinicalEnrollment.appraisal)) throw Error("Máy chủ chưa xác nhận đúng hồ sơ đã thẩm định.");
      if (opened.artifact?.kind==="quiz" && opened.artifact.section) { await activate(opened.artifact); return; }
      if (opened.artifact) {
        if (!await openArtifact(opened.artifact.id, opened.artifact, operationId)) throw Error("Chưa mở được học liệu. Chọn tiếp tục.");
        forgetGeneration(operationKey, ...generationStorage(), operationId, true);
        setResumable((old) => { const next = new Set(old); if (!rememberedGeneration(operationKey, ...generationStorage())) next.delete(kind); return next; });
        await refreshArtifacts().catch(() => {});
        setNotice("Đã mở học liệu đã lưu vào Google Drive.");
        void api("/api/ai/cleanup", { method: "POST", body: JSON.stringify({ artifactId: opened.artifact.id,
          operationId, documentId: id, sourceMd5: file.md5Checksum }) }).catch(() => {});
        return;
      }
      if (!opened.operation || (intent === "fresh" && opened.operation.sourceFormat !== "layout-v2"))
        throw new Error("Phiên bản xử lý tài liệu đã thay đổi. Hãy tải lại Margin.");
      if (candidate && !opened.operation.sectionQuiz) throw Error("Máy chủ chưa nhận phiên bản theo mục.");
      if (opened.operation.sectionQuiz && opened.operation.quizBudget) {
        const source = candidate || await sectionInventory(id,file.md5Checksum,opened.operation.quizBudget,
          (await prepareStudySource(pdf,pages,opened.operation)).inventoryPages);
        if (file.version !== opened.operation.sectionQuiz.revision || source.contract.inventory !== opened.operation.sectionQuiz.inventory) throw Error("Nguồn đã đổi. Không ghi đè phần đã lưu.");
        const scope = { kind:"quiz",mode:opened.operation.sectionQuiz.version,operationId,documentId:id,sourceMd5:file.md5Checksum } as const;
        const send = (action: SectionRequest["action"],shard?: SectionRequest["shard"]) => api<Progress>("/api/ai/chunk",
          { method:"POST",signal:action === "cancel" ? undefined : controller.signal,body:JSON.stringify({...scope,action,shard}) });
        if (scope.mode === "section-v2") {
          if(config.workerCapability!=="section-local/sqlite-3/quiz-7/parser-3") throw Error("Chưa xác minh được dịch vụ tạo câu hỏi. Đã giữ tiến độ.");
          setWorkerRun(operationId);
          const command = (action:string) => api<{ state:string; worker?:boolean; publishing?:boolean; unknown:number; inFlight:number; fence:number; cursor:number; elapsedMs:number; dailyQuota?:{resetAt:number;resumable:boolean} }>("/api/ai/section-quiz/handoff",
            { method:"POST", body:JSON.stringify({...scope,action,commandId:crypto.randomUUID()}) });
          stopWork.current = () => {
            stopWork.current=null;
            setNotice("Đang chờ xác nhận lệnh dừng.");
            const turn=resourceRequestRef.current,start=processingStartedRef.current;
            void command("cancel").then(r => {
              if(start===processingStartedRef.current && turn===resourceRequestRef.current && (!abortRef.current || abortRef.current===controller))
                setNotice(r.unknown || r.inFlight ? "Đang đối soát các lượt gửi." : r.state==="cancelled"?"Đã xác nhận dừng.":
                  r.state==="published"?"Đã có bản lưu. Mở lại để đối chiếu.":"Đang đối soát lệnh dừng và các lượt gửi.");
            }, () => {if(start===processingStartedRef.current && turn===resourceRequestRef.current)setError("Chưa xác nhận dừng. Kiểm tra nhật ký.");});
          };
          let p = await send("status");
          for (const shard of source.ranges) {
            if (p.received.includes(shard.index)) continue;
            setRunning({ stage:"Chưa bàn giao đủ nguồn · giữ tab mở", done:p.received.length,total:source.ranges.length });
            p = await send("ingest",shard);
          }
          controller.signal.throwIfAborted();
          let job = await command(intent === "resume" ? "resume" : "handoff");
          const processing = () => job.dailyQuota?.resumable!==false && (job.state === "queued" || job.state === "running");
          const quotaHint = () => {
            if (!job.dailyQuota) return "";
            const time = new Date(job.dailyQuota.resetAt).toLocaleString("vi-VN");
            return job.dailyQuota.resumable ? "Đợi hạn mức mở lại lúc " + time + "." :
              "Hạn mức mở lại lúc " + time + ", sau thời hạn của lượt này. Margin đã giữ tiến độ.";
          };
          const publishing = () => job.state === "sealed" && job.publishing === true && !job.unknown && !job.inFlight;
          controller.signal.throwIfAborted();
          let workerClock: WorkerClock | undefined;
          while (processing() || publishing()) {
            controller.signal.throwIfAborted();
            if (job.worker === false) throw Error("Worker đang tạm dừng. Khởi động lại để tiếp tục.");
            if (Number.isFinite(job.elapsedMs) && job.elapsedMs >= 0) {
              const observedAt = performance.now();
              const projected = workerClock ? workerClock.elapsedMs + observedAt - workerClock.observedAt : 0;
              workerClock = { elapsedMs: Math.max(job.elapsedMs, projected), observedAt };
            }
            setRunning(publishing()
              ? {stage:"Đang lưu bộ câu hỏi", done:p.done, total:p.total,workerClock}
              : {stage:p.stage, done:p.done, total:p.total,workerClock,
                detail:quotaHint() || p.blocked || (p.nextAt ? "Đợi hạn mức" : "Đã bàn giao. Có thể đóng tab khi dịch vụ cục bộ còn chạy.")});
            await new Promise(resolve => setTimeout(resolve,3000));
            controller.signal.throwIfAborted();
            const next=await command("status");
            if(next.fence<job.fence || next.cursor<job.cursor)throw Error("Cần kiểm tra lại nhật ký.");
            job=next;
            controller.signal.throwIfAborted();
            if (processing()) p = await send("status");
          }
          if(job.unknown || job.inFlight)throw Error("Chưa xác nhận kết quả gửi. Hãy kiểm tra nhật ký trước khi tiếp tục.");
          if (job.state !== "published") throw Error(quotaHint() || p.blocked || "Đang giữ tiến độ. Xem nhật ký trước khi tiếp tục.");
          setRunning({stage:"Đã xác nhận lưu. Đang mở lại bộ câu hỏi",done:p.done,total:p.total,committing:true});
          const saved = await api<{artifact?:ReaderArtifact}>("/api/ai/begin",{ method:"POST",signal:controller.signal,
            body:JSON.stringify({ id:operationId, kind, documentId:id, sourceMd5:file.md5Checksum, intent:"resume" }) });
          if (saved.artifact?.kind!=="quiz" || !saved.artifact.section) throw Error("Chưa mở được bản đã lưu.");
          await activate(saved.artifact);
          return;
        }
        const cancel = () => { void send("cancel").catch(() => {}); };
        controller.signal.addEventListener("abort",cancel,{once:true});
        try {
          const manifest = await driveSections(source.ranges,config.aiWorkers,controller.signal,waitUntilReady,send,p => {
            const labels: Record<string,string> = { queued:"đang chờ",streaming:"đang nhận",stalled:"chưa có phản hồi",
              throttled:"đang chờ hạn mức",unknown:"chưa đối soát",exhausted:"cần chia nhỏ",cancelled:"đã dừng" };
            const sample = p.tasks.slice(0,4).map(t => t.stage+" · "+(labels[t.state] || t.state)).join(" / ");
            setRunning({stage:p.stage,done:p.done,total:p.total,detail:p.blocked ||
              (p.nextAt ? "Chờ tới "+new Date(p.nextAt).toLocaleTimeString() : sample)});
          });
          setRunning({stage:"Đang lưu và mở lại bộ câu hỏi",done:1,total:1,committing:true});
          const result = await api<{artifact:ReaderArtifact}>("/api/ai/finalize",
            {method:"POST",signal:controller.signal,body:JSON.stringify({...scope,manifest})});
          await activate(result.artifact);
        } finally { controller.signal.removeEventListener("abort",cancel); }
        return;
      }
      const executionPlan = opened.operation.executionPlan;
      const combined = isNemotronLearningPlan(executionPlan);
      const coverageQuiz = kind === "quiz" && executionPlan === NEMOTRON_QUIZ_COVERAGE_PLAN;
      const budget = opened.operation.quizBudget;
      const { sections: plannedSections, materials: quizMaterials, semanticPlan } =
        initial ?? await prepareStudySource(pdf, pages, opened.operation);
      const chunks = semanticPlan.coverage;
      const workIndices = chunks.flatMap((_, index) => !budget || budget.limits[index] ? [index] : []);
      if (!semanticPlan.groups.length) throw new Error("Chưa tìm thấy đủ chữ trong phần học để tạo học liệu.");
      if (budget && (budget.ranges.length !== chunks.length || !workIndices.length))
        throw new Error("Phần nguồn chưa khớp ngân sách câu hỏi đã lưu. Mở lại tài liệu để tiếp tục.");
      if (!continuing && coverageQuiz && opened.dailyCallLimit !== undefined &&
          (budget ? workIndices.length : semanticPlan.groups.length) * (opened.operation?.academicProfile ? 9 : 5) > opened.dailyCallLimit) {
        setNotice(`${budget ? `Đã cấp ${budget.total} suất câu hỏi cho ${workIndices.length} phần học.` : `Tài liệu có ${semanticPlan.groups.length} phần học.`} Một lượt có thể vượt mức ${opened.dailyCallLimit} yêu cầu AI mỗi ngày (UTC). Margin lưu tiến độ để bạn có thể tiếp tục.`);
      }
      const sectionSizes = new Map(plannedSections.map((section) => [section.id,
        chunks.filter((chunk) => chunk.section?.id === section.id).reduce((sum, chunk) => sum + chunk.text.length, 0)]));
      const indexed = opened.operation?.understandingFormat === "source-spans-v1";
      const boundaries = new Map<number, ReturnType<typeof summaryBoundaryContext>>();
      totalChunks = workIndices.length;
      const chunkBodies = chunks.map((chunk, index) => {
        const sectionSize = sectionSizes.get(chunk.section!.id) || chunk.text.length;
        const wordTarget = profile ? Math.min(1800, Math.max(20, Math.round(sectionWordTarget(profile, sectionSize) * chunk.text.length / sectionSize))) : undefined;
        const boundaryContext = kind === "summary" || indexed || coverageQuiz
          ? summaryBoundaryContext(chunks, index, coverageQuiz) : undefined;
        if (indexed && chunk.groupIndex !== null && boundaryContext) boundaries.set(chunk.groupIndex, boundaryContext);
        const quizStudyGuide = chunk.groupIndex === null ? undefined : quizMaterials?.guides.get(chunk.section.id);
        return { kind, operationId, documentId: id, sourceMd5: file.md5Checksum,
          chunkIndex: index, chunkCount: chunks.length, startPage: chunk.startPage, endPage: chunk.endPage,
          pageCount: pdf.numPages, requestedCount, emptyPages: chunk.emptyPages, text: chunk.text,
          section: budget ? budget.sections[budget.ranges[index].sectionIndex] : chunk.section,
          excluded: chunk.excluded, summaryProfile: profile, wordTarget, evidenceMode,
          boundaryContext, ...(quizStudyGuide ? { quizStudyGuide } : {}),
          ...contracts };
      });
      const stage = !combined && intent === "resume" ? "Đang tiếp tục lượt cũ với MiniMax" :
        kind === "summary" ? "Đang đọc và tổng hợp từng phần" : "Đang đọc và tạo câu hỏi theo bài";
      const semanticTotal = combined ? 0 : semanticPlan.groups.length;
      const totalSteps = workIndices.length + semanticTotal;
      let semanticDone = 0, chunkDone = 0;
      const updateProgress = () => setRunning((old) => old && ({ ...old, stage,
        done: semanticDone + chunkDone, total: totalSteps }));
      setRunning({ stage, done: 0, total: totalSteps });
      const backpressure = new ProviderBackpressure(Math.min(6, Math.max(1, config.aiWorkers || 5)));
      const semanticRefs: string[] = [];
      async function requestLearning<T>(path: string, body: string): Promise<T> {
        const response = await learningRequest(backpressure, controller.signal, waitUntilReady,
          () => api<T>(path, { method: "POST", signal: controller.signal, body }),
          () => setRunning((old) => old && ({ ...old, detail: "NVIDIA đang giới hạn lượt gọi. Margin sẽ thử lại." })));
        setRunning((old) => old?.detail ? { ...old, detail: undefined } : old);
        return response;
      }
      async function learningStep<T extends object>(path: string, body: object, sectionTitle: string): Promise<T> {
        const payload = JSON.stringify(body);
        const academic = opened.operation?.academicProfile;
        let steps = academic ? (coverageQuiz ? 32 : 14) : coverageQuiz ? QUIZ_COVERAGE_CONTINUATION_STEPS :
          executionPlan === NEMOTRON_QUIZ_REPAIR_PLAN ? QUIZ_REPAIR_CONTINUATION_STEPS : 2;
        for (let step = 0; step < steps; step++) {
          const response = await requestLearning<T | ChunkProgress>(path, payload);
          if (!("pending" in response)) return response;
          if (coverageQuiz) steps = Math.max(steps, response.maxRequests ??
            QUIZ_COVERAGE_CONTINUATION_STEPS * (response.focusedTargets || 1));
          setRunning((old) => old && ({ ...old, stage: response.stage, detail: sectionTitle }));
        }
        throw new Error("Phần này chưa hoàn tất. Thử lại để tiếp tục các bước đã lưu.");
      }
      const balancedQuiz = opened.operation?.quizPlan === QUIZ_PLAN_REVISION;
      const jobs = [
        ...Array.from({ length: semanticTotal }, () => ({ dependencies: [] as number[], priority: 1, preparesSource: balancedQuiz })),
        ...workIndices.map((index) => {
          const chunk = chunks[index];
          return { dependencies: combined || chunk.groupIndex === null ? [] : [chunk.groupIndex], priority: chunk.excluded ? 2 : 0 };
        }),
      ];
      const pool = await runDependentWorkPool<string | SignedMap | SegmentRef>(jobs,
        () => backpressure.workerLimit, async (jobIndex) => {
        if (jobIndex < semanticTotal) {
          const group = semanticPlan.groups[jobIndex];
          const { ref } = await learningStep<{ ref: string }>("/api/ai/understand",
            { kind, operationId, documentId: id, sourceMd5: file.md5Checksum, groupIndex: jobIndex,
              section: group.section, startPage: group.startPage, endPage: group.endPage, text: group.text,
              boundaryContext: boundaries.get(jobIndex) }, group.section.title);
          if (typeof ref !== "string") throw new Error("Chưa xác nhận được bản hiểu tài liệu đã lưu.");
          semanticRefs[jobIndex] = ref;
          return ref;
        }
        const index = workIndices[jobIndex - semanticTotal];
        const chunk = chunks[index];
        const groupIndex = chunk.groupIndex;
        const semanticRef = groupIndex === null ? undefined : semanticRefs[groupIndex];
        const response = await learningStep<SignedMap|SegmentRef>("/api/ai/chunk", { ...chunkBodies[index], semanticRef, resumeId }, chunk.section.title);
        if (kind==="quiz" ? !("ref" in response) || response.index!==index : !("map" in response) || typeof response.signature !== "string")
          throw new Error("Phần học liệu trả về thiếu xác nhận đã lưu.");
        return response;
      }, (jobIndex) => { if (jobIndex < semanticTotal) semanticDone++; else chunkDone++; updateProgress(); }, controller.signal,
      (error, jobIndex) => jobIndex < semanticTotal && error instanceof ApiError &&
        ["RESTART_SECTION", "GENERATION_REVIEW_REQUIRED"].includes(error.code || ""));
      signed.push(...completedPrefix(pool.results.slice(semanticTotal) as Array<SignedMap | SegmentRef | undefined>));
      if (pool.error) throw pool.error;
      await waitUntilReady();
      setRunning({ stage: kind === "summary" ? "Đang lưu tóm tắt" : "Đang lưu trắc nghiệm",
        done: totalSteps, total: totalSteps, committing: true });
      await confirmSource(file);controller.signal.throwIfAborted();
      const result = await api<{ artifact: ReaderArtifact }>("/api/ai/finalize", await finalizeRequest({
        kind, operationId, documentId: id, sourceMd5: file.md5Checksum, requestedCount,
        summaryProfile: profile, evidenceMode, ...contracts, maps: signed }));
      if (!await openArtifact(result.artifact.id, result.artifact, operationId)) throw Error("Chưa mở được học liệu. Chọn tiếp tục.");
      if (!result.artifact.resumable) {
        expiredOperations.current.add(operationId);
        forgetGeneration(operationKey, ...generationStorage(), operationId, result.artifact.completion === "complete");
        setResumable((old) => { const next = new Set(old); if (!rememberedGeneration(operationKey, ...generationStorage())) next.delete(kind); return next; });
      }
      let refreshed = true;
      try { await refreshArtifacts(); } catch { refreshed = false; }
      setNotice(result.artifact.completion === "partial" ?
        result.artifact.resumable ? "Đã lưu phần học liệu tạo được vào Drive. Chọn Tiếp tục để bổ sung phần còn thiếu." :
          "Đã lưu phần học liệu dùng được vào Drive. Xem lưu ý bên dưới để biết phần nào còn thiếu." :
        refreshed ? `${kind === "summary" ? "Tóm tắt" : "Trắc nghiệm"} đã lưu vào Google Drive.` :
        "Đã lưu học liệu vào Drive. Mở lại PDF để cập nhật danh sách.");
      if (result.artifact.completion === "complete") void api("/api/ai/cleanup", { method: "POST",
        body: JSON.stringify({ artifactId: result.artifact.id, operationId, documentId: id,
          sourceMd5: file.md5Checksum }) }).catch(() => {});
    } catch (caught) {
      if (!controller.signal.aborted && !invalidAccess(caught) && operationId && signed.length > 0 && signed.length < totalChunks &&
          !(caught instanceof ApiError && caught.code === "GENERATION_SUPERSEDED")) {
        try {
          const partial = await api<{ artifact: ReaderArtifact }>("/api/ai/finalize", await finalizeRequest({
            kind, operationId, documentId: id, sourceMd5: file.md5Checksum,
            requestedCount, summaryProfile: profile, evidenceMode, ...contracts, maps: signed, partial: true }));
          if (!await openArtifact(partial.artifact.id, partial.artifact, operationId)) throw Error("Chưa mở được phần đã lưu.");
          await refreshArtifacts().catch(() => {});
          setNotice(`Đã lưu ${signed.length}/${totalChunks} phần tạo được vào Drive. Bạn có thể tiếp tục để hoàn thành tài liệu.`);
        } catch { setNotice("Chưa lưu được học liệu một phần. Hãy tiếp tục từ các bước đã xác nhận."); }
      }
      if (operationKey && caught instanceof ApiError &&
          ["GENERATION_SUPERSEDED", "GENERATION_EXPIRED", "GENERATION_NOT_RECOVERABLE"].includes(caught.code || "")) {
        expiredOperations.current.add(operationId);
        forgetGeneration(operationKey, ...generationStorage(), operationId);
        setResumable((old) => { const next = new Set(old); if (!rememberedGeneration(operationKey, ...generationStorage())) next.delete(kind); return next; });
      }
      if(withdrawn.current)return;
      setError(controller.signal.aborted ? "Đã ngừng chờ trên thiết bị này. Kiểm tra nhật ký để xác nhận trạng thái xử lý." :
      caught instanceof Error ? caught.message : "Whole-PDF processing failed."); }
    finally { stopWork.current = null; abortRef.current = null; setRunning(null); }
  }

  async function clearPendingQuizUnderstanding() {
    if (abortRef.current || !file?.md5Checksum) return;
    const controller = new AbortController();
    abortRef.current = controller;
    processingStartedRef.current = Date.now();
    setError(""); setNotice("");
    setRunning({ stage: "Đang dọn bản hiểu tạm của lượt trắc nghiệm", done: 0, total: 1, committing: true });
    try {
      const account = await api<{ email: string }>("/api/auth/me", { signal: controller.signal });
      const operationKey = generationKey(account.email, workRevision("quiz"), id, file.md5Checksum, "quiz");
      const operationId = rememberedGeneration(operationKey, ...generationStorage()) || recoverableOperation("quiz", file.md5Checksum) || artifacts.find((item) =>
        item.kind === "quiz" && item.sourceMd5 === file.md5Checksum && item.resumeOperationId &&
        !expiredOperations.current.has(item.resumeOperationId))?.resumeOperationId;
      if (!operationId) { setNotice("Không tìm thấy lượt trắc nghiệm đang dở của PDF này."); return; }
      const result = await api<{ deleted: number; remaining: number; failed: number }>("/api/ai/cleanup", {
        method: "POST", signal: controller.signal,
        body: JSON.stringify({ kind: "quiz-understanding", operationId, documentId: id, sourceMd5: file.md5Checksum }),
      });
      setNotice(result.remaining || result.failed ? `Đã dọn ${result.deleted} bản hiểu tạm. Drive còn ${result.remaining} bản cần giữ hoặc kiểm tra lại.` :
        result.deleted ? `Đã xóa ${result.deleted} bản hiểu tạm của lượt trước. Học liệu và các bước phục hồi vẫn được giữ.` :
          "Lượt này không còn bản hiểu tạm trên Drive.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Chưa xác nhận được việc dọn bản hiểu tạm.");
    } finally { abortRef.current = null; setRunning(null); }
  }

  async function showReview(attemptId:string) {
    if(active?.kind!=="quiz")return;
    const action=++actionRef.current, opening=resourceRequestRef.current;
    const current=()=>opening===resourceRequestRef.current && action===actionRef.current && activeIdRef.current===active.id;
    const readContext = quizReadRef.current;
    setDetailId(attemptId);setReview(null);setError("");
    try{
      const detail=await api<Review>("/api/artifacts/"+active.id+"/attempts?attemptId="+encodeURIComponent(attemptId),
        {headers:readContext ? {[quizReadHeader]:readContext} : {}});
      if(!current())return;
      if (!sameQuizRead(detail,readContext,historyOnly)) { invalidateQuizRead(); return; }
      if(detail.stamp!==active.stamp || detail.attempt.id!==attemptId || detail.attempt.artifactId!==active.id ||
        detail.questions.length!==active.payload.questions.length)throw Error();
      setReviewPage(0);setReviewTopic("");setReview(detail);
    }catch(error){
      if (!current()) return;
      if (invalidAccess(error)) {
        invalidateQuizRead();
      } else setError("Chưa tải được chi tiết. Thử lại bằng mã bài này.");
    }
    finally{if(current()){submittingRef.current=false;setIsSubmitting(false);}}
  }

  async function submitQuiz() {
    if (historyOnly || !active || active.kind !== "quiz" || submittingRef.current || activeIdRef.current!==active.id) return;
    const questions = active.payload.questions;
    const missing = questions.findIndex((q,index)=>!answered(q,answers[index]));
    if (missing >= 0) { setQuizPage(Math.max(0, active.groups.findIndex((group) => group.indices.includes(missing)))); setSubtopic(""); setError(`Trả lời câu ${missing + 1} trước khi nộp bài.`); return; }
    if (!locked && !window.confirm("Đã trả lời " + questions.length + " câu. Xác nhận nộp bài?")) return;
    const key = studySessionKey(connectionRef.current, id, active.id + ":" + active.sourceMd5);
    if (!intentId || !writeStudySession(key, { intent: intentId, locked: true, answers, orders: optionOrders, group: quizPage, subtopic })) {
      setError("Chưa lưu được mã lần nộp. Cho phép lưu nháp rồi thử lại."); return;
    }
    setError("");
    const action=++actionRef.current, opening=resourceRequestRef.current;
    const current=()=>opening===resourceRequestRef.current && action===actionRef.current && activeIdRef.current===active.id;
    const readContext = quizReadRef.current;
    submittingRef.current = true; setLocked(true); setIsSubmitting(true);
    try {
      if(!locked)observe("submit");
      const receipt=await submitOnce(active.id,intentId,answers,locked,readContext,async()=>{
        await checkConnection(connectionRef.current);
        if(!current())throw new ApiError(409,quizReadChangedMessage,quizReadChanged);
      });
      if (!current()) return;
      if (!confirmsAttempt(receipt,active.id,intentId,answers)) throw Error();
      observe("receipt");
      setHistory(old=>[receipt,...old.filter(row=>row.id!==receipt.id)]);
      await showReview(receipt.id);
    } catch (error) {
      if (!current()) return;
      if (error instanceof ApiError && error.status===404 && error.code==="ATTEMPT_PENDING")
        setError("Chưa thấy biên nhận. Hãy kiểm tra lại cùng mã, không nộp lại.");
      else if (invalidAccess(error)) invalidateQuizRead();
      else setError("Chưa xác nhận đã nộp. Chỉ tra lại biên nhận cùng mã.");
    } finally { if (current()) { submittingRef.current=false;setIsSubmitting(false); } }
  }

  if (!record || !file || file.id!==id) return <main className="reader-loading"><button className="text-link" onClick={() => router.push("/")}>← Thư viện</button><h1>{error ? vietnameseMessage(error) : "Đang mở PDF…"}</h1></main>;
  const activeResumeOperation = !historyOnly && artifactResumeOperation(active, artifacts, file.md5Checksum);
  const questions = active?.kind==="quiz" ? active.payload.questions : [];
  const pageIndex = review ? reviewPage : quizPage;
  const changePage = review ? setReviewPage : setQuizPage;
  const changeTopic = review ? setReviewTopic : setSubtopic;
  const shown = submitted ? submitted.answers.map(v=>Array.isArray(v)?v:[v]) : answers;

  const olderArtifacts = artifacts.filter((item, index) => artifacts.findIndex((candidate) =>
    candidate.kind === item.kind && candidate.completion === item.completion) !== index);
  const { groups, group, groupTopics, selectedTopic, visibleItems } =
    quizPracticeNavigation(questions,active?.kind==="quiz"?active.groups:[],pageIndex,review?reviewTopic:subtopic,!!review);
  const quizPageCount = groups.length;
  const answeredCount=questions.filter((q,i)=>answered(q,shown[i])).length;
  const chooseAnswer = (question: PracticeQuestion, questionIndex: number, optionIndex: number) => {
    if (historyOnly || locked || review || submittingRef.current || activeIdRef.current!==active?.id) return;
    setAnswers((old) => {
      const next = [...old];
      if (question.responseType === "single_best") next[questionIndex] = [optionIndex];
      else {
        const selected = next[questionIndex] || [];
        if (selected.includes(optionIndex)) next[questionIndex] = selected.filter((id) => id !== optionIndex);
        else if (question.responseType !== "select_n" || selected.length < ("selectionCount" in question ? question.selectionCount! : 1)) {
          next[questionIndex] = [...selected, optionIndex].sort((a, b) => a - b);
        }
      }
      return next;
    });
  };

  const jumpToPage = (page: number, behavior: ScrollBehavior = "smooth") => {
    navigation.current++; returning.current=false;
    if (window.matchMedia("(max-width: 999px)").matches) setSheetOpen(false);
    document.getElementById(`pdf-page-${page}`)?.scrollIntoView({ behavior, block: "start" });
  };
  const { matches: sourceNavigationAvailable, openSourcePage } =
    artifactSourceNavigation(historyOnly || active?.kind==="quiz" && active.revision && active.revision!==file.version ? undefined : active?.sourceMd5, file.md5Checksum, pdf?.numPages, page => {
      setAnchor(old => old ?? { ...positionRef.current, scope:JSON.stringify([connectionRef.current,id,file.md5Checksum,file.version,active?.id]), focus: document.activeElement });
      jumpToPage(page);
    });
  const resizePanel = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  return <div className={`reader-shell ${sheetOpen ? "study-open" : ""} ${expanded ? "study-expanded" : ""}`} style={{ "--study-width": `${panelWidth}%` } as React.CSSProperties}><header className="reader-top"><button className="reader-back" onClick={() => router.push("/")} aria-label="Về thư viện">← <span>Thư viện</span></button><div className="reader-name" title={file.name}>{file.name}</div><div className="reader-top-actions">{pdf ? <PagePosition page={currentPage} total={pdf.numPages} onJump={(page) => jumpToPage(page, "instant")} /> : <span className="current-page">{currentPage}</span>}<button className="reader-study" onClick={() => setSheetOpen(true)}>✦ <span>Học tập</span></button></div></header>
    {anchor && <button className="button secondary source-return" onClick={() => {
      if(anchor.scope!==JSON.stringify([connectionRef.current,id,file.md5Checksum,file.version,active?.id])){
        setAnchor(null);setNotice("Học liệu đã đổi. Hãy kiểm tra lại vị trí.");return;
      }
      const seq=++navigation.current;
      returning.current=true;
      layoutPositionRef.current=null;
      positionRef.current={page:anchor.page,offset:anchor.offset};
      setCurrentPage(anchor.page); setSheetOpen(true); setAnchor(null);
      let last="",tries=0;
      const restore=()=>{
        if(seq!==navigation.current)return;
        const target=document.getElementById("pdf-page-"+anchor.page);
        if(!target || ++tries>90){
          returning.current=false;
          setNotice("Chưa xác nhận vị trí đọc. Chọn lại trang để tiếp tục.");
          return;
        }
        const rect=target.getBoundingClientRect();
        const y=rect.top+window.scrollY+anchor.offset*rect.height-Math.min(window.innerHeight*.42,window.innerHeight-50);
        const top=Math.max(0,Math.min(y,document.documentElement.scrollHeight-window.innerHeight));
        const layout=[rect.height,rect.width,top].join("/");
        if(layout!==last || Math.abs(window.scrollY-top)>1 || rect.bottom<=0 || rect.top>=window.innerHeight){
          last=layout; window.scrollTo({top,behavior:"instant"});
          requestAnimationFrame(restore);return;
        }
        returning.current=false;
        saveTarget.current?.();
        if(anchor.focus instanceof HTMLElement && anchor.focus.isConnected)anchor.focus.focus({preventScroll:true});
        else document.querySelector<HTMLElement>(".sheet-header button")?.focus({preventScroll:true});
      };
      requestAnimationFrame(restore);
    }}>↩ Trở về trang {anchor.page}</button>}
    {positionMessage&&<div className="reader-alert notice" role="status">{positionMessage}<button aria-label="Đóng thông báo vị trí" onClick={()=>setPositionMessage("")}>×</button></div>}
    {sourceFocus&&<div className="reader-alert notice">{sourceFocus}<button onClick={()=>setSourceFocus("")}>×</button></div>}
    {notice && <div className="reader-alert notice" role="status">{notice}<button onClick={() => setNotice("")} aria-label="Đóng thông báo">×</button></div>}
    {error && !sheetOpen && <div className="reader-alert error" role="alert">{vietnameseMessage(error)}<button onClick={() => setError("")} aria-label="Đóng thông báo lỗi">×</button></div>}
    {!pdf ? <div className="reader-loading-inline">{error ? <button className="button secondary" onClick={() => window.location.reload()}>Thử mở lại PDF</button> : "Đang mở bản PDF gốc…"}</div> : <main className="pdf-flow" ref={contentRef}>{Array.from({ length: pdf.numPages }, (_, index) => <PageSurface key={index + 1} pdf={pdf} number={index + 1} width={width} onPaint={onPaint} active={near.has(index + 1)} />)}</main>}
    {sheetOpen && <><button className="sheet-backdrop" aria-label="Đóng bảng học tập" onClick={() => setSheetOpen(false)} /><aside className="study-sheet" aria-label="Học liệu của tài liệu">
      {privateStudy && <a className="resource-meta" href={"/private-study?id="+encodeURIComponent(id)}>Mở bản học thử riêng tư · Chưa thẩm định</a>}
      <button className="panel-resize" role="separator" aria-label="Đổi độ rộng bảng học tập" aria-orientation="vertical" aria-valuemin={34} aria-valuemax={65} aria-valuenow={panelWidth}
        onPointerDown={resizePanel} onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setPanelWidth(Math.max(34, Math.min(65, (1 - e.clientX / window.innerWidth) * 100))); }}
        onPointerUp={(e) => e.currentTarget.releasePointerCapture(e.pointerId)} onKeyDown={(e) => { if (["ArrowLeft", "ArrowRight"].includes(e.key)) { e.preventDefault(); setPanelWidth((v) => Math.max(34, Math.min(65, v + (e.key === "ArrowLeft" ? 2 : -2)))); } }} />
      <div className="sheet-header"><div><span className="eyebrow">TÀI LIỆU NÀY</span><h2>{active ? active.kind === "summary" ? "Tóm tắt" : "Trắc nghiệm" : "Học cùng tài liệu"}</h2></div><div className="panel-controls"><button className="panel-expand" aria-label={expanded ? "Thu gọn học liệu" : "Mở rộng học liệu"} onClick={() => setExpanded(!expanded)}>{expanded ? "↙" : "↗"}</button><button className="sheet-close" aria-label="Trở lại PDF" onClick={() => setSheetOpen(false)}>×</button></div></div>
      {configError&&<p role="alert">Chưa đọc được cấu hình học tập. Bạn vẫn có thể đọc PDF. <button onClick={()=>window.location.reload()}>Tải lại trang</button></p>}
      {learning==="loading"&&<p role="status">Đang đọc học liệu đã lưu…</p>}
      {(learning==="failed"||learning==="incomplete")&&<p role="alert">Chưa đọc đủ học liệu đã lưu. PDF vẫn mở được. <button onClick={()=>{setLearning("loading");void refreshArtifacts().catch(()=>{})}}>Thử lại học liệu</button></p>}
      {!!artifacts.length && <nav className="resource-tabs" aria-label="Đổi học liệu">{(["summary", "quiz"] as const).map((kind) => { const saved = artifacts.find((a) => a.kind === kind); return saved && <button key={kind} aria-current={active?.kind === kind ? "page" : undefined} onClick={() => active?.id !== saved.id && void openArtifact(saved.id)}>{kind === "summary" ? "Tóm tắt" : "Câu hỏi theo bài"}</button>; })}</nav>}
      <div className="sheet-body">
      {error && <div className="alert error" role="alert">{vietnameseMessage(error)}<button onClick={() => setError("")} aria-label="Đóng thông báo lỗi">×</button></div>}
      {sourceIssues.length>0 && <details className="coverage-warning"><summary>Giới hạn khi đọc chữ từ PDF</summary>
        {sourceIssues.map(issue=><p key={issue}>{issue}</p>)}</details>}
      {journalReady && !historyOnly && [...new Set([workerRun,active?.kind==="quiz" && active.section ? active.generation?.operationId : null,
        ...recoverableRef.current.filter(r=>r.kind==="quiz" && r.sourceMd5===file.md5Checksum).map(r=>r.id)])]
        .map(runId=>runId && <button key={runId} className="text-link" onClick={() => void downloadRuntime(new URLSearchParams({
          operationId:runId,documentId:id,sourceMd5:file.md5Checksum||""})).catch(()=>setError("Chưa tải được nhật ký."))}>
          Tải nhật ký xử lý · {runId.slice(0,8)}</button>)}
      {running && <div className="processing"><div className="processing-symbol">✦</div><h3>{running.paused ? "Tạm nghỉ — trở lại Margin và kết nối mạng để tiếp tục" : running.stage}</h3>{running.detail && <p>{running.detail}</p>}<ProcessingElapsed startedAt={processingStartedRef.current} workerClock={running.workerClock} /><p>{!running.total ? "Đang xác định số phần" : running.stage === "Đang đọc toàn bộ tài liệu" ? `${running.done}/${running.total} trang` : `${running.done}/${running.total} phần đã hoàn tất`}</p><div className="progress-track"><div style={{ width: `${Math.round(running.done / Math.max(1, running.total) * 100)}%` }} /></div><p className="quiet">Bạn có thể đóng bảng này để đọc tiếp. Khi chuyển ứng dụng, khóa máy hoặc mất mạng, việc tạo có thể tạm dừng. Mở lại Margin trên trình duyệt này và chọn Tiếp tục để dùng các bước đã lưu vào Drive.</p><button className="text-link" disabled={running.committing} onClick={() => { stopWork.current?.(); abortRef.current?.abort(); }}>{running.committing ? "Đang xác nhận lưu vào Drive…" : "Dừng xử lý"}</button></div>}{active ? <>
        <button className="text-link back-to-tools" onClick={() => { resourceRequestRef.current++; actionRef.current++; activeIdRef.current=null; quizReadRef.current=undefined; setAnchor(null);setHistoryOnly(false);setActive(null);setAnswers([]);setReview(null);setHistory([]); }}>← Học liệu của tài liệu</button>
        <p className="resource-meta">Đã tạo {humanDate(active.createdAt)} · {active.readablePages}/{active.pageCount} trang trích xuất được văn bản{!sourceNavigationAvailable ? " · Phiên bản PDF trước" : ""}</p>
        {!historyOnly && active.kind==="quiz" && active.section && active.stamp && active.generation && active.revision===file.version && sourceNavigationAvailable &&
          <button type="button" className="text-link" onClick={() => void downloadQuizJournal(active.generation!.operationId,active.sourceMd5)}>
            Tải nhật ký tạo Quiz
          </button>}
        {!sourceNavigationAvailable && <p className="quiet">Dẫn chứng thuộc phiên bản PDF đã dùng khi tạo học liệu. Bạn vẫn có thể xem các trích đoạn đã lưu.</p>}
        {active.kind==="quiz" && active.allocation && active.allocation.published<active.allocation.planned &&
          <p className="resource-meta">Đã lưu {active.allocation.published}/{active.allocation.planned} câu dự kiến sau khi gộp và đối chiếu các câu trùng.</p>}
        {active.completion==="partial" && <div className="coverage-warning">Đã xử lý đến trang {active.coveredThroughPage ?? active.pageCount}/{active.pageCount}. Bản học liệu này chưa đầy đủ.
          {!historyOnly && activeResumeOperation && <button className="text-link" disabled={!!running || !pdf} onClick={()=>void run(active.kind,"resume",activeResumeOperation)}>Tiếp tục</button>}</div>}
        {active.kind==="summary" && <>{/* Summary retains its separate evidence contract. */}
        {!!active.professionalNotes?.length && <details className="question-sources">
          <summary>Đối chiếu chuyên môn · {active.professionalNotes.length}</summary>
          {active.professionalNotes.map((note, index) => <div key={index}>
            <p><a href={note.url} target="_blank" rel="noopener noreferrer">{note.title} ({note.year}) ↗</a> · Trang PDF {note.startPage}–{note.endPage}</p>
            <p>{note.agreement === "conflicts" ? "Khác giáo trình" : note.agreement === "agrees" ? "Phù hợp với giáo trình" : "Bổ sung"} · {note.relationship}</p>
            <p className="quiet">{note.applicability} {note.limitation}</p>
            <p>Giáo trình</p><blockquote>{note.pdfQuote}</blockquote>
            <p>Nguồn chuyên môn [{note.id}]</p><blockquote>{note.support}</blockquote>
          </div>)}
        </details>}
        {!(active.evidenceMode === "research") && !active.professionalNotes?.length && <p className="resource-meta">{false
          ? "Câu hỏi chọn lọc từ PDF; không thay thế việc đọc toàn bộ tài liệu."
          : "Tóm tắt từ văn bản PDF; chưa đối chiếu nguồn ngoài."}</p>}
        {(active.evidenceMode === "research") && (active.evidenceReferences?.length
          ? <details className="coverage-warning"><summary><strong>Nguồn bổ sung đã cung cấp · {active.evidenceReferences.length}</strong></summary><p>Các nguồn này có vai trò khác nhau và không tự xác minh từng câu hỏi: {active.evidenceReferences.map((reference, index) =>
            <span key={reference.url}>{index ? "; " : ""}<a href={reference.url} target="_blank" rel="noopener noreferrer">{reference.title} ({reference.year})</a>{reference.kind === "assessment_pattern" ? " — cách cấu tạo câu, không là chứng cứ đáp án" : reference.kind === "case_report" ? " — ca bệnh riêng lẻ" : reference.kind === "curated_guideline_note" ? ` — ghi chú đối chiếu ${reference.reviewedAt || "đã tuyển chọn"}` : " — tóm lược nghiên cứu"}</span>)}</p></details>
          : <p className="coverage-warning">Chưa lấy được nguồn ngoài phù hợp. Học liệu này chỉ dựa trên PDF.</p>)}
        </>}


















        {active.kind === "summary" && <p className="resource-meta">{active.academicReview
          ? `Đã đối chiếu ${active.academicReview.considered} ý được chọn. Còn ${active.academicReview.unresolved} ý chưa xác nhận và ${active.academicReview.unreviewed} phần chưa có mục tiêu đối chiếu.`
          : "Số trang đã xử lý không cho biết mọi ý quan trọng đã được tóm tắt."}</p>}
        {active.emptyPages.length > 0 && <p className="coverage-warning">Không trích xuất được chữ ở {active.emptyPages.length} trang. Hình ảnh, sơ đồ và bản quét chưa được diễn giải.</p>}
        {active.kind==="summary" && !!active.planningLimitations?.length && <p className="coverage-warning">{active.planningLimitations.join(" ")}</p>}
        {active.kind === "summary" ? <SummaryContent
          {...(active.payload as { text: string; studySections?: SummaryStudySection[] })}
          sections={active.sections} onOpenPage={openSourcePage} /> : <div className="quiz-body">
          {historyOnly && <p className="quiet-banner">PDF đã đổi. Bạn chỉ có thể xem lại các bài đã nộp trên bản PDF trước.</p>}
          {history.length>0 && <details open={historyOnly}><summary>Lịch sử làm bài</summary>{history.map(row=><button className="text-link" key={row.id} disabled={isSubmitting} onClick={()=>void showReview(row.id)}>
            {humanDate(row.createdAt)} · {row.score}/{row.questionCount}</button>)}</details>}
          {detailId && !review && <button className="text-link" onClick={()=>void showReview(detailId)}>Tải lại chi tiết bài</button>}
          {review && !historyOnly && <button className="text-link" onClick={()=>{actionRef.current++;setDetailId("");setReview(null);}}>Trở về bài đang làm</button>}
          {(!historyOnly || review) && <>
          {submitted && <div className="quiz-score"><strong>{submitted.score}/{submitted.questionCount}</strong><span>câu trả lời đúng</span></div>}
          <p className="resource-meta">Đã trả lời {answeredCount}/{questions.length} câu</p>
          <progress aria-label="Số câu trả lời đầy đủ" max={questions.length || 1} value={answeredCount} />
          {!!groups.length && <div className="lesson-navigation"><label>Bài đang học<select value={pageIndex} onChange={(e) => { changePage(Number(e.target.value)); changeTopic(""); }}>{groups.map((g, i) => <option value={i} key={g.id}>{g.title} · {g.indices.filter((index) => answered(questions[index],shown[index])).length}/{g.indices.length} câu</option>)}</select></label>
            {!!groupTopics.length && <label>Đề mục<select value={selectedTopic} onChange={(e) => changeTopic(e.target.value)}><option value="">Tất cả đề mục</option>{groupTopics.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}
            {openSourcePage && <button className="text-link" onClick={() => openSourcePage(group.startPage)}>Đọc bài trong PDF · trang {group.startPage} ↗</button>}</div>}
          {visibleItems.map(({ index, topic }) => {
            const question = questions[index];
            const selected = shown[index] || [];
            const feedback = review?.questions[index];
            const correct = feedback ? correctOptionIds(feedback) : [];
            const format = question.responseType;
            const isCorrect = !!feedback && selected.length===correct.length && selected.every(v=>correct.includes(v));
            const original = question.options.map((_,i)=>i);
            const displayOrder = review && review.attempt.intent!==intentId ? original : optionOrders[index] || original;
            const sourceLocations = !feedback ? [] : "sourceLocations" in feedback && feedback.sourceLocations?.length ?
              feedback.sourceLocations : [{startPage:feedback.startPage,endPage:feedback.endPage,excerpt:feedback.sourceExcerpt}];
            return <section className="quiz-question" key={question.id}>



              <div className="question-kicker">CÂU {index + 1}/{questions.length} · <ArtifactPageLabel header
                startPage={question.startPage} endPage={question.endPage} onOpenPage={openSourcePage} />
                {question.clinicalCase ? " · CA LÂM SÀNG" : ""}</div>
              {topic && <p className="question-topic">{topic}</p>}
              {"clinicalCase" in question && question.clinicalCase && <div className="clinical-case"><strong>Tình huống giả định</strong><p>{repairVietnameseWordMixups(question.clinicalCase)}</p></div>}
              <h3>{repairVietnameseWordMixups(question.question)}</h3>
              <p className="question-instruction">{format === "single_best" ? "Chọn một đáp án đúng nhất." : format === "select_n"
                ? `Chọn đúng ${question.selectionCount} đáp án.`
                : "Chọn tất cả đáp án đúng."}</p>
              {!submitted && <p className="quiet">{selected.length ? "Đã chọn " + selected.length : "Chưa trả lời"}
                {!!selected.length && !locked && <button className="text-link" onClick={() => setAnswers(a => a.map((row, i) => i === index ? [] : row))}>Bỏ chọn</button>}</p>}
              <div className="quiz-options">{displayOrder.map((optionIndex, displayIndex) => <label key={optionIndex}
                className={`quiz-option ${selected.includes(optionIndex) ? "chosen" : ""} ${submitted && correct.includes(optionIndex) ? "correct" : ""} ${submitted && selected.includes(optionIndex) && !correct.includes(optionIndex) ? "incorrect" : ""}`}>
                <input type={format === "single_best" ? "radio" : "checkbox"} name={`question-${index}`}
                  checked={selected.includes(optionIndex)} disabled={historyOnly || !!submitted || locked || isSubmitting ||
                    format==="select_n" && selected.length>=question.selectionCount! && !selected.includes(optionIndex)}
                  onChange={() => chooseAnswer(question, index, optionIndex)} />
                <span className="option-letter">{String.fromCharCode(65 + displayIndex)}</span>
                <span>{repairVietnameseWordMixups(question.options[optionIndex])}{feedback && "optionExplanations" in feedback && <small className="option-feedback"><strong>{correct.includes(optionIndex) ? selected.includes(optionIndex) ? "Đã chọn đúng. " : "Bỏ sót đáp án đúng. " : selected.includes(optionIndex) ? "Đã chọn đáp án sai. " : "Đã loại đúng. "}</strong>{displayQuestionExplanation(feedback.optionExplanations[optionIndex])}</small>}</span>
              </label>)}</div>
              {feedback && <div className="answer-explanation"><strong>{isCorrect ? "Chính xác" :
                `Đáp án đúng: ${correct.map((id) => String.fromCharCode(65 + displayOrder.indexOf(id))).join(", ")}`}</strong>
                <p>{displayQuestionExplanation(feedback.explanation)}</p><details className="question-sources"><summary>Đối chiếu với PDF · {sourceLocations.length} vị trí</summary>
                  {openSourcePage && <p className="quiet">Mở trang PDF để đọc đầy đủ ngữ cảnh.</p>}
                  {sourceLocations.map((location, locationIndex) => <div className="question-source" key={`${location.startPage}-${locationIndex}`}>
                    {"optionIndices" in location && location.optionIndices?.length
                      ? <span className="quiet">Phương án {location.optionIndices.map(option => displayOrder.indexOf(option))
                        .filter(index => index >= 0).sort((a,b) => a-b).map(index => String.fromCharCode(65 + index)).join(", ")} · </span>
                      : "role" in location && location.role === "related" && <span className="quiet">Đọc thêm · </span>}
                    <ArtifactPageLabel startPage={location.startPage} endPage={location.endPage} onOpenPage={openSourcePage} />
                    <blockquote>{location.excerpt}</blockquote>
                  </div>)}
                </details>{"externalSources" in feedback && feedback.externalSources?.length ? <details className="question-sources"><summary>Nguồn chuyên môn · {feedback.externalSources.length}</summary><p className="quiet">{feedback.professionalCheck ? "Phần đối chiếu ghi rõ nguồn riêng và giới hạn áp dụng." : "Nguồn ca dùng để dựng tình huống học tập. Đáp án vẫn cần được đối chiếu với PDF."}</p>{feedback.professionalCheck && <><p><span className="quiet">Đối chiếu đã thẩm định cho phần tài liệu này. </span>{feedback.professionalCheck.contribution}</p><blockquote>{feedback.professionalCheck.support}</blockquote></>}{feedback.externalSources.map((source, sourceIndex) => <p key={`${source.url}-${sourceIndex}`}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title} ({source.year}) ↗</a>{source.license ? ` · ${source.license}` : ""}</p>)}</details> : null}{"assessmentMethodSources" in feedback && feedback.assessmentMethodSources?.length ? <details className="question-sources"><summary>Nguồn phương pháp AI ghi nhận</summary><p className="quiet">Các nguồn này gợi ý cách đặt câu hỏi. Mức độ áp dụng chưa được xác minh. Hãy đối chiếu đáp án với PDF.</p>{feedback.assessmentMethodSources.map((source, sourceIndex) => <p key={`${source.url}-${sourceIndex}`}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title} ({source.year}) ↗</a></p>)}</details> : null}</div>}
            </section>;
          })}
          {quizPageCount > 1 && <div className="quiz-pagination"><button className="button secondary" onClick={() => { changePage((page) => Math.max(0, page - 1)); changeTopic(""); }} disabled={pageIndex === 0}>← Bài trước</button><span>{pageIndex + 1} / {quizPageCount} bài</span><button className="button secondary" onClick={() => { changePage((page) => Math.min(quizPageCount - 1, page + 1)); changeTopic(""); }} disabled={pageIndex >= quizPageCount - 1}>Bài tiếp →</button></div>}
          {!historyOnly && (!submitted ? <button className="button primary full" disabled={isSubmitting} onClick={() => void submitQuiz()}>{isSubmitting ? "Đang lưu bài làm vào Drive…" : locked ? "Kiểm tra biên nhận" : `Nộp bộ câu hỏi · ${answeredCount}/${questions.length}`}</button> : <button className="button secondary full" onClick={() => { actionRef.current++; setDetailId(''); setIntentId(crypto.randomUUID()); setLocked(false); setAnswers([]); setReview(null); setQuizPage(0); setSubtopic(""); setOptionOrders(practiceOrders(questions, optionOrders)); }}>Làm lại</button>)}
          </>}
        </div>}
      </> : <><p className="sheet-intro">{!autonomousStudy&&"Chế độ có giới hạn cần giữ thẻ trình duyệt mở khi xử lý. "}Học từ toàn bộ tài liệu. Nội dung, độ dài và số câu hỏi được phân bổ theo kiến thức trong PDF.</p><div className="study-actions">{(["summary", "quiz"] as const).map((kind) => {
          const saved = artifacts.find((item) => item.kind === kind && item.completion !== "partial") ||
            artifacts.find((item) => item.kind === kind);
          const partial = artifacts.find((item) => item.kind === kind && item.completion === "partial" && item.id !== saved?.id);
          if(configError)return null;
          if(!configured)return <span key={kind}>{kind==="quiz"?"Đang chờ cấu hình học tập…":""}</span>;
          if (autonomousStudy) return <div className="resource-action" key={kind}>
            <a className="study-action" href={"/study?id="+encodeURIComponent(id)+"&kind="+kind+(catalogProtocol?"&protocol="+encodeURIComponent(catalogProtocol):"")}>
              <span className="action-glyph">{kind === "summary" ? "≡" : "?"}</span>
              <span><strong>{kind === "summary" ? "Tóm tắt tài liệu" : "Mở trắc nghiệm"}</strong>
                <small>{catalogProtocol&&!catalogReady?"Worker v7 chưa sẵn sàng":kind === "summary" ? "Đọc tóm tắt và nguồn" : "Tạo, tiếp tục hoặc mở Quiz"}</small></span><b>→</b>
            </a>
            {saved && <button className="text-link regenerate" onClick={()=>void openArtifact(saved.id)}>Mở bản đã lưu trước đây</button>}
          </div>;
          return <div className="resource-action" key={kind}><button className="study-action" disabled={!pdf || !saved&&(!!running||learning!=="ready")}
            onClick={() => saved ? void openArtifact(saved.id) : void run(kind, resumable.has(kind) ? "resume" : "fresh")}><span className="action-glyph">{kind === "summary" ? "≡" : "?"}</span><span><strong>{saved?.completion === "partial" ? "Xem phần đã tạo" : kind === "summary" ? saved ? "Xem tóm tắt" : resumable.has(kind) ? "Tiếp tục tóm tắt" : "Tóm tắt tài liệu" : saved ? "Làm trắc nghiệm" : resumable.has(kind) ? "Tiếp tục trắc nghiệm" : "Tạo trắc nghiệm"}</strong><small>{saved ? `${humanDate(saved.createdAt)}${saved.sourceMd5 !== file.md5Checksum ? " · Phiên bản PDF trước" : ""}` : kind === "summary" ? "Giải thích theo từng bài và đề mục" : "Lý thuyết và vận dụng có chứng cứ"}</small></span><b>→</b></button>
            {recoverableRef.current.filter(r => r.kind === kind && r.sourceMd5 === file.md5Checksum &&
              !expiredOperations.current.has(r.id)).map(r => <button className="text-link regenerate" key={r.id}
                disabled={!!running || !pdf} onClick={() => void run(kind,"resume",r.id)}>Tiếp tục lượt {r.id.slice(0,8)}</button>)}
            {partial && <button className="text-link regenerate" onClick={() => void openArtifact(partial.id)}>Xem bản một phần</button>}
            {saved && resumable.has(kind) && <button className="text-link regenerate" disabled={!!running || !pdf}
              onClick={() => void run(kind, "resume")}>Tiếp tục phần đang tạo</button>}
            {(saved || resumable.has(kind)) && <button className="text-link regenerate" disabled={!!running || !pdf}
              onClick={() => {if(window.confirm("Tạo học liệu mới từ PDF hiện tại? Các bản đã lưu sẽ được giữ lại."))void run(kind, "fresh");}}>{kind === "summary" ? "Tạo tóm tắt mới" : "Tạo trắc nghiệm mới"}</button>}
            {kind === "quiz" && resumable.has(kind) && <button className="text-link regenerate" disabled={!!running || !pdf}
              onClick={() => void clearPendingQuizUnderstanding()}>Xóa bản hiểu tạm của lượt dở</button>}
          </div>;
        })}</div>
        <button type="button" className="text-link" disabled={!!running} onClick={() => void downloadKnowledge()}>
          Lưu ghi chú vào Drive và tải Markdown
        </button>
        <p className="privacy-note">Ghi chú chọn lọc có thể liên kết các PDF khác trong thư viện riêng. Tệp tải xuống có thể chứa nội dung riêng tư. Không gọi AI khi xuất.</p>
        {olderArtifacts.length > 0 && <details className="resource-history-panel"><summary>Các bản học liệu trước · {olderArtifacts.length}</summary><div className="resource-history">{olderArtifacts.map((item) => <button key={item.id} className="text-link" onClick={() => void openArtifact(item.id)}>{item.kind === "summary" ? "Tóm tắt" : "Trắc nghiệm"} · {humanDate(item.createdAt)}{item.completion === "partial" ? " · một phần" : ""}</button>)}</div></details>}<p className="privacy-note">Bản hiện hành được giữ đến khi bản mới tạo và lưu thành công. Khi tạo học liệu, văn bản PDF được gửi đến NVIDIA. Không sử dụng hồ sơ có thông tin nhận diện người bệnh. Tài liệu scan và hình ảnh có thể chưa đọc được.</p></>}
    </div></aside></>}
  </div>;
}
