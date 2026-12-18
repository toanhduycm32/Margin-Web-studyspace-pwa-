"use client";

import { vietnameseMessage } from "@/lib/shared/messages";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { api, ApiError } from "@/lib/client/api";
import { finalizeRequest } from "@/lib/client/finalize-request";
import { extractTextPages, type TextPage } from "@/lib/client/extract";
import { NEMOTRON_COMPACT_PLAN } from "@/lib/shared/limits";
import { selectWitnesses } from "@/lib/shared/academic-relations";
import { tabHeaders } from "@/lib/client/api";
import { correctOptionIds, responseType } from "@/lib/shared/quiz";
import { newOptionOrders } from "@/lib/shared/attempt-order";
import { sectionWordTarget, STUDY_RULE_VERSION } from "@/lib/shared/study-rules";
import { ADAPTIVE_QUIZ_PROFILE, ASSESSMENT_WORK_VERSION, BOUNDED_QUIZ_PROFILE, isNemotronLearningPlan, NEMOTRON_QUIZ_COVERAGE_PLAN, NEMOTRON_QUIZ_REPAIR_PLAN, QUIZ_COVERAGE_CONTINUATION_STEPS, QUIZ_PLAN_REVISION, QUIZ_REPAIR_CONTINUATION_STEPS, SUMMARY_WORK_VERSION } from "@/lib/shared/limits";
import { displayQuestionExplanation, questionGroups } from "@/lib/shared/learning-navigation";
import { repairVietnameseWordMixups } from "@/lib/shared/medical-typography";
import { readStudySession, studySessionKey, writeStudySession } from "@/lib/client/study-session";
import { otherQuizGaps, quizPracticeNavigation } from "@/lib/client/quiz-practice-navigation";
import { completedPrefix, runDependentWorkPool } from "@/lib/client/work-pool";
import { academicWitnesses, prepareStudySource, summaryBoundaryContext } from "@/lib/client/learning-source";
import { createQuizBudgetInput } from "@/lib/client/quiz-budget-source";
import { allocateQuizBudget, quizBudgetOperationId, quizBudgetOperationIdentity } from "@/lib/shared/quiz-budget";
import { ArtifactPageLabel, artifactSourceNavigation } from "@/lib/client/artifact-source";
import { learningRequest } from "@/lib/client/learning-request";
import { ProviderBackpressure } from "@/lib/client/provider-backpressure";
import { artifactResumeOperation, generationKey, generationStorage, rememberedGeneration, rememberGeneration, forgetGeneration, waitForReader } from "@/lib/client/generation-session";
import type { ArtifactRecord, AttemptRecord, ChunkProgress, DocumentRecord, DriveFile, GenerationIntent, GenerationOperation, QuizQuestion, RecoverableGeneration, SignedMap, SummaryStudySection } from "@/lib/shared/types";
import PageSurface from "./page-surface";
import SummaryContent from "./summary-content";

type ArtifactItem = { id: string; kind: string; sourceMd5: string; createdAt: string; completion?: "complete" | "partial";
  resumeOperationId?: string };
type ReaderLearningResources = { artifacts: ArtifactItem[]; recoverable?: RecoverableGeneration[] };
type Running = { stage: string; done: number; total: number; detail?: string; committing?: boolean; paused?: boolean };

const workRevision = (kind: "summary" | "quiz") => kind === "quiz" ? ASSESSMENT_WORK_VERSION : SUMMARY_WORK_VERSION;

function ProcessingElapsed({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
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
  const recoverableRef = useRef<RecoverableGeneration[]>([]);
  const [active, setActive] = useState<ArtifactRecord | null>(null);
  const [answers, setAnswers] = useState<number[][]>([]);
  const [optionOrders, setOptionOrders] = useState<number[][]>([]);
  const [quizPage, setQuizPage] = useState(0);
  const [subtopic, setSubtopic] = useState("");
  const [panelWidth, setPanelWidth] = useState(46);
  const [expanded, setExpanded] = useState(false);
  const [submitted, setSubmitted] = useState<AttemptRecord | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [previousAttempt, setPreviousAttempt] = useState<AttemptRecord | null>(null);



  const [running, setRunning] = useState<Running | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [resumable, setResumable] = useState<Set<string>>(new Set());
  const expiredOperations = useRef(new Set<string>());
  const contentRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const processingStartedRef = useRef(0);
  const activeIdRef = useRef<string | null>(null);
  const resourceRequestRef = useRef(0);
  const submittingRef = useRef(false);
  const accountRef = useRef("");
  const positionRef = useRef({ page: 1, offset: 0 });
  const layoutPositionRef = useRef<{ page: number; offset: number } | null>(null);
  const measuredWidthRef = useRef(760);
  const preparedRef = useRef<{ key: string; pdf: PDFDocumentProxy; pages: TextPage[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const account = await api<{ email: string }>("/api/auth/me");
        if (cancelled) return;
        const [document, saved] = await Promise.all([
          api<{ record: DocumentRecord; file: DriveFile; changed: boolean }>(`/api/library/${encodeURIComponent(id)}`),
          api<ReaderLearningResources>(`/api/library/${encodeURIComponent(id)}/artifacts`),
        ]);
        if (cancelled) return;
        setRecord(document.record); setFile(document.file); setArtifacts(saved.artifacts);
        recoverableRef.current = saved.recoverable || [];
        setCurrentPage(document.record.progress.page);
        positionRef.current = { page: document.record.progress.page, offset: document.record.progress.offset };
        if (document.changed) setNotice("PDF đã thay đổi trong Drive. Học liệu cũ thuộc phiên bản trước của tài liệu.");
        if (!cancelled) accountRef.current = account.email;
        if (!cancelled && document.file.md5Checksum) setResumable(new Set((["summary", "quiz"] as const).filter((kind) =>
          rememberedGeneration(generationKey(account.email, workRevision(kind),
            id, document.file.md5Checksum!, kind), ...generationStorage()) ||
          recoverableRef.current.some((item) => item.kind === kind && item.sourceMd5 === document.file.md5Checksum) || saved.artifacts.some((item) =>
            item.kind === kind && item.sourceMd5 === document.file.md5Checksum && item.resumeOperationId))));
      } catch (caught) { if (!cancelled) setError(caught instanceof Error ? caught.message : "Could not open this PDF."); }
    }
    void load();
    return () => { cancelled = true; abortRef.current?.abort(); };
  }, [id]);

  useEffect(() => {
    if (active?.kind === "quiz" && accountRef.current && optionOrders.length) {
      writeStudySession(studySessionKey(accountRef.current, id, active.id), { answers, orders: optionOrders, group: quizPage, subtopic });
    }
  }, [active?.id, answers, optionOrders, quizPage, subtopic, id]);

  useEffect(() => {
    if (!sheetOpen) return;
    const mobile = window.matchMedia("(max-width: 999px)");
    const previous = document.body.style.overflow;
    const update = () => { document.body.style.overflow = mobile.matches ? "hidden" : previous; };
    update(); mobile.addEventListener("change", update);
    return () => { mobile.removeEventListener("change", update); document.body.style.overflow = previous; };
  }, [sheetOpen]);

  useEffect(() => {
    if (!file) return;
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
            abortRef.current?.abort();
            preparedRef.current = null;
            setError(failure.message); setPdf(null); void task?.destroy();
          }
        });
        const loaded = await task.promise;
        if (cancelled) { await loaded.destroy(); return; }
        setPdf(loaded);
      } catch (caught) { if (!cancelled) setError(rangeFailure ? (rangeFailure as Error).message :
        caught instanceof Error ? caught.message : "PDF could not be rendered."); }
    }
    void open();
    return () => { cancelled = true; void task?.destroy(); };
  }, [file, id]);

  useEffect(() => {
    if (!contentRef.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const nextWidth = Math.max(280, Math.min(850, entry.contentRect.width));
      if (Math.abs(nextWidth - measuredWidthRef.current) < 0.5) return;
      layoutPositionRef.current ||= { ...positionRef.current };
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
    const restore = setTimeout(() => {
      const target = document.getElementById(`pdf-page-${Math.min(pdf.numPages, positionRef.current.page)}`);
      if (target) window.scrollTo({ top: target.getBoundingClientRect().top + window.scrollY +
        target.clientHeight * positionRef.current.offset - Math.min(window.innerHeight * 0.42, window.innerHeight - 50), behavior: "instant" });
    }, 200);
    return () => { clearTimeout(restore); observer.disconnect(); };
  }, [pdf]);

  useEffect(() => {
    if (!pdf || !record) return;
    let raf = 0;
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const save = () => {
      void api(`/api/library/${encodeURIComponent(id)}`, {
        method: "PATCH", body: JSON.stringify(positionRef.current), keepalive: true,
      }).catch(() => {});
    };
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (layoutPositionRef.current) return;
        const area = contentRef.current?.getBoundingClientRect();
        const element = document.elementFromPoint(area ? area.left + area.width / 2 : window.innerWidth / 2, Math.min(window.innerHeight * 0.42, window.innerHeight - 50))
          ?.closest<HTMLElement>("[data-reader-page]");
        if (!element) return;
        const page = Number(element.dataset.readerPage);
        const rect = element.getBoundingClientRect();
        if (!Number.isInteger(page)) return;
        const offset = Math.max(0, Math.min(1, (window.innerHeight * 0.42 - rect.top) / Math.max(1, rect.height)));
        positionRef.current = { page, offset };
        setCurrentPage(page);
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(save, 1200);
      });
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") save(); };
    window.addEventListener("scroll", update, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("scroll", update); document.removeEventListener("visibilitychange", onVisibility);
      cancelAnimationFrame(raf); if (saveTimer) clearTimeout(saveTimer); save();
    };
  }, [pdf, record?.sourceId, id]);

  async function refreshArtifacts() {
    const result = await api<ReaderLearningResources>(`/api/library/${encodeURIComponent(id)}/artifacts`);
    setArtifacts(result.artifacts);
    recoverableRef.current = result.recoverable || [];
  }

  function recoverableOperation(kind: "quiz" | "summary", sourceMd5: string) {
    return recoverableRef.current.find((item) => item.kind === kind && item.sourceMd5 === sourceMd5 &&
      !expiredOperations.current.has(item.id))?.id;
  }

  async function openArtifact(artifactId: string) {
    const requestId = ++resourceRequestRef.current;
    setError("");
    try {
      const result = await api<{ artifact: ArtifactRecord }>(`/api/artifacts/${artifactId}`);
      if (requestId !== resourceRequestRef.current) return;
      activeIdRef.current = result.artifact.id;
      setPreviousAttempt(null);
      const quiz = result.artifact.kind === "quiz" ? (result.artifact.payload as { questions: QuizQuestion[] }).questions : [];
      const restored = accountRef.current && quiz.length ? readStudySession(studySessionKey(accountRef.current, id, result.artifact.id), quiz.map((q) => q.options.length)) : null;
      setActive(result.artifact); setSubmitted(null); setAnswers(restored?.answers || []);
      setQuizPage(Math.min(restored?.group || 0, Math.max(0, questionGroups(quiz, result.artifact.sections).length - 1)));
      setSubtopic(restored?.subtopic || ""); setSheetOpen(true);
      setOptionOrders(restored?.orders || newOptionOrders(quiz));
      if (result.artifact.kind === "quiz") {
        const attempts = await api<{ attempts: AttemptRecord[] }>(`/api/artifacts/${artifactId}/attempts`);
        if (requestId !== resourceRequestRef.current || activeIdRef.current !== artifactId) return;
        setPreviousAttempt(attempts.attempts[0] || null);
      } else setPreviousAttempt(null);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not open saved resource."); }
  }

  const knowledgePath = "/api/library/" + encodeURIComponent(id) + "/knowledge";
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
      const study = await prepareStudySource(pdf, pages, { kind: "summary", executionPlan: NEMOTRON_COMPACT_PLAN, sourceFormat: "layout-v2" });
      setRunning({ stage: "Đang lưu ghi chú riêng vào Drive", done: 0, total: 1 });
      const selection = selectWitnesses(study.materials?.pages ?? study.pages, study.sections);
      const response = await fetch(knowledgePath, { method: "POST", signal: controller.signal,
        headers: { ...tabHeaders(), "Content-Type": "application/json" }, body: JSON.stringify({ sourceMd5: file.md5Checksum, selection, export: true }) });
      if (!response.ok) throw new Error((await response.json()).error || "Chưa thể tải ghi chú.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "Margin-" + file.md5Checksum.slice(0, 12) + ".md";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setNotice("Đã lưu ghi chú trên Drive và yêu cầu tải bản Markdown. Kiểm tra các ý đã chọn với trang gốc.");
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Chưa thể tải ghi chú.");
    } finally { abortRef.current = null; setRunning(null); }
  }

  async function run(kind: "summary" | "quiz", intent: GenerationIntent, targetOperationId?: string) {
    if (!pdf || !file?.md5Checksum || abortRef.current) return;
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
    const signed: SignedMap[] = [];
    setError(""); setNotice(""); setSheetOpen(true);
    setRunning({ stage: "Đang chuẩn bị tài liệu", done: 0, total: 1 });
    try {
      const [config, account] = await Promise.all([api<{ missing: string[]; aiWorkers: number; boundedQuiz?: boolean; academicQuiz?: boolean; academicSummary?: boolean; verifiedSummary?: boolean; knowledge?: boolean }>("/api/config"), api<{ email: string }>("/api/auth/me")]);
      if (config.missing.includes("NVIDIA_API_KEY")) throw new Error("Add NVIDIA_API_KEY to .env.local before using AI.");
      setRunning({ stage: "Đang đọc toàn bộ tài liệu", done: 0, total: pdf.numPages });
      const preparedKey = `${account.email}:${id}:${file.md5Checksum}:${STUDY_RULE_VERSION}`;
      if (preparedRef.current?.key !== preparedKey || preparedRef.current.pdf !== pdf) {
        preparedRef.current = null;
        const pages = await extractTextPages(pdf, (done, total) => setRunning({ stage: "Đang đọc toàn bộ tài liệu", done, total }), controller.signal);
        preparedRef.current = { key: preparedKey, pdf, pages };
      }
      const { pages } = preparedRef.current;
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
      if (initial) {
        setRunning({ stage: "Đang lập phạm vi và ngân sách câu hỏi", done: 0, total: 1 });
        budgetSource = await createQuizBudgetInput(initial.pages, initial.semanticPlan.coverage, initial.sections, initial.materials?.guides, config.academicQuiz);
        budgetNonce = operationId;
        const identity = quizBudgetOperationIdentity(budgetNonce, id, file.md5Checksum, allocateQuizBudget(budgetSource, config.academicQuiz));
        const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
        operationId = quizBudgetOperationId(Array.from(new Uint8Array(hash), (value) => value.toString(16).padStart(2, "0")).join(""));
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
      const opened = await api<{ artifact?: ArtifactRecord; operation?: GenerationOperation; dailyCallLimit?: number }>("/api/ai/begin", { method: "POST", signal: controller.signal,
        body: JSON.stringify({ id: operationId, documentId: id, sourceMd5: file.md5Checksum, kind, intent,
          ...(intent === "fresh" ? { sourceFormat: "layout-v2" } : {}),
          ...(kind === "quiz" ? { quizProfile: freshBounded || intent === "resume" ? BOUNDED_QUIZ_PROFILE : ADAPTIVE_QUIZ_PROFILE } : {}),
          budgetSource, budgetNonce, knowledgeId }) });
      if (opened.artifact) {
        forgetGeneration(operationKey, ...generationStorage(), operationId, true);
        setResumable((old) => { const next = new Set(old); if (!rememberedGeneration(operationKey, ...generationStorage())) next.delete(kind); return next; });
        await openArtifact(opened.artifact.id);
        await refreshArtifacts().catch(() => {});
        setNotice("Đã mở học liệu đã lưu vào Google Drive.");
        void api("/api/ai/cleanup", { method: "POST", body: JSON.stringify({ artifactId: opened.artifact.id,
          operationId, documentId: id, sourceMd5: file.md5Checksum }) }).catch(() => {});
        return;
      }
      if (!opened.operation || (intent === "fresh" && opened.operation.sourceFormat !== "layout-v2"))
        throw new Error("Phiên bản xử lý tài liệu đã thay đổi. Hãy tải lại Margin.");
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
      const pool = await runDependentWorkPool<string | SignedMap>(jobs,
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
        const response = await learningStep<SignedMap>("/api/ai/chunk", { ...chunkBodies[index], semanticRef, resumeId }, chunk.section.title);
        if (!response.map || typeof response.signature !== "string")
          throw new Error("Phần học liệu trả về thiếu xác nhận đã lưu.");
        return response;
      }, (jobIndex) => { if (jobIndex < semanticTotal) semanticDone++; else chunkDone++; updateProgress(); }, controller.signal,
      (error, jobIndex) => jobIndex < semanticTotal && error instanceof ApiError &&
        ["RESTART_SECTION", "GENERATION_REVIEW_REQUIRED"].includes(error.code || ""));
      signed.push(...completedPrefix(pool.results.slice(semanticTotal) as Array<SignedMap | undefined>));
      if (pool.error) throw pool.error;
      await waitUntilReady();
      setRunning({ stage: kind === "summary" ? "Đang lưu tóm tắt" : "Đang lưu trắc nghiệm",
        done: totalSteps, total: totalSteps, committing: true });
      const result = await api<{ artifact: ArtifactRecord }>("/api/ai/finalize", await finalizeRequest({
        kind, operationId, documentId: id, sourceMd5: file.md5Checksum, requestedCount,
        summaryProfile: profile, evidenceMode, ...contracts, maps: signed }));
      if (!result.artifact.resumable) {
        expiredOperations.current.add(operationId);
        forgetGeneration(operationKey, ...generationStorage(), operationId, result.artifact.completion === "complete");
        setResumable((old) => { const next = new Set(old); if (!rememberedGeneration(operationKey, ...generationStorage())) next.delete(kind); return next; });
      }
      resourceRequestRef.current++;
      activeIdRef.current = result.artifact.id;
      setActive(result.artifact); setAnswers([]); setSubmitted(null); setPreviousAttempt(null); setQuizPage(0);
      setOptionOrders(result.artifact.kind === "quiz" ? newOptionOrders((result.artifact.payload as { questions: QuizQuestion[] }).questions) : []);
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
      if (!controller.signal.aborted && operationId && signed.length > 0 && signed.length < totalChunks &&
          !(caught instanceof ApiError && caught.code === "GENERATION_SUPERSEDED")) {
        try {
          const partial = await api<{ artifact: ArtifactRecord }>("/api/ai/finalize", await finalizeRequest({
            kind, operationId, documentId: id, sourceMd5: file.md5Checksum,
            requestedCount, summaryProfile: profile, evidenceMode, ...contracts, maps: signed, partial: true }));
          resourceRequestRef.current++;
          activeIdRef.current = partial.artifact.id;
          setActive(partial.artifact); setAnswers([]); setSubmitted(null); setPreviousAttempt(null); setQuizPage(0);
          setOptionOrders(partial.artifact.kind === "quiz" ?
            newOptionOrders((partial.artifact.payload as { questions: QuizQuestion[] }).questions) : []);
          await refreshArtifacts().catch(() => {});
          setNotice(`Đã lưu ${signed.length}/${totalChunks} phần tạo được vào Drive. Bạn có thể tiếp tục để hoàn thành tài liệu.`);
        } catch { /* Keep the original error and signed segment checkpoints for retry. */ }
      }
      if (operationKey && caught instanceof ApiError &&
          ["GENERATION_SUPERSEDED", "GENERATION_EXPIRED", "GENERATION_NOT_RECOVERABLE"].includes(caught.code || "")) {
        expiredOperations.current.add(operationId);
        forgetGeneration(operationKey, ...generationStorage(), operationId);
        setResumable((old) => { const next = new Set(old); if (!rememberedGeneration(operationKey, ...generationStorage())) next.delete(kind); return next; });
      }
      setError(controller.signal.aborted ? "Đã dừng. Bản hiện hành vẫn được giữ; bạn có thể tiếp tục phần đang tạo." :
      caught instanceof Error ? caught.message : "Whole-PDF processing failed."); }
    finally { abortRef.current = null; setRunning(null); }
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

  async function submitQuiz() {
    if (!active || active.kind !== "quiz" || submittingRef.current) return;
    const questions = (active.payload as { questions: QuizQuestion[] }).questions;
    const missing = questions.findIndex((question, index) => !answers[index]?.length ||
      responseType(question) === "select_n" && answers[index].length !== (question as { selectionCount: number }).selectionCount);
    if (missing >= 0) { setQuizPage(Math.max(0, questionGroups(questions, active.sections).findIndex((group) => group.indices.includes(missing)))); setSubtopic(""); setError(`Trả lời câu ${missing + 1} trước khi nộp bài.`); return; }
    setError("");
    submittingRef.current = true;
    setIsSubmitting(true);
    try {
      const result = await api<{ attempt: AttemptRecord }>(`/api/artifacts/${active.id}/attempts`, {
        method: "POST", body: JSON.stringify({ answers }),
      });
      if (activeIdRef.current === result.attempt.artifactId) {
        setAnswers(result.attempt.answers.map((answer) => Array.isArray(answer) ? answer : [answer]));
        setSubmitted(result.attempt); setPreviousAttempt(result.attempt);
      }
    } catch (caught) { if (activeIdRef.current === active.id) setError(caught instanceof Error ? caught.message : "Could not save quiz attempt."); }
    finally { submittingRef.current = false; setIsSubmitting(false); }
  }

  if (!record || !file) return <main className="reader-loading"><button className="text-link" onClick={() => router.push("/")}>← Thư viện</button><h1>{error ? vietnameseMessage(error) : "Đang mở PDF…"}</h1></main>;
  const activeResumeOperation = artifactResumeOperation(active, artifacts, file.md5Checksum);
  const educationalCoverage = active?.kind === "quiz" ? active.educationalCoverage : undefined;
  const supportingGaps = otherQuizGaps(active);
  const usesExternalEvidence = active?.evidenceMode === "research" && !educationalCoverage;
  const questions = active?.kind === "quiz" ? (active.payload as { questions: QuizQuestion[] }).questions : [];
  const olderArtifacts = artifacts.filter((item, index) => artifacts.findIndex((candidate) =>
    candidate.kind === item.kind && candidate.completion === item.completion) !== index);
  const { groups, group, groupTopics, selectedTopic, visibleItems } =
    quizPracticeNavigation(questions, questionGroups(questions, active?.sections), quizPage, subtopic, !!submitted);
  const quizPageCount = groups.length;
  const answeredCount = questions.filter((question, index) => (answers[index] || []).length > 0 &&
    (responseType(question) !== "select_n" || (answers[index] || []).length === ("selectionCount" in question ? question.selectionCount : 1))).length;
  const chooseAnswer = (question: QuizQuestion, questionIndex: number, optionIndex: number) => {
    if (submittingRef.current) return;
    setAnswers((old) => {
      const next = [...old];
      if (responseType(question) === "single_best") next[questionIndex] = [optionIndex];
      else {
        const selected = next[questionIndex] || [];
        if (selected.includes(optionIndex)) next[questionIndex] = selected.filter((id) => id !== optionIndex);
        else if (responseType(question) !== "select_n" || selected.length < ("selectionCount" in question ? question.selectionCount! : 1)) {
          next[questionIndex] = [...selected, optionIndex].sort((a, b) => a - b);
        }
      }
      return next;
    });
  };

  const jumpToPage = (page: number, behavior: ScrollBehavior = "smooth") => {
    if (window.matchMedia("(max-width: 999px)").matches) setSheetOpen(false);
    document.getElementById(`pdf-page-${page}`)?.scrollIntoView({ behavior, block: "start" });
  };
  const { matches: sourceNavigationAvailable, openSourcePage } =
    artifactSourceNavigation(active?.sourceMd5, file.md5Checksum, pdf?.numPages, jumpToPage);
  const resizePanel = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  return <div className={`reader-shell ${sheetOpen ? "study-open" : ""} ${expanded ? "study-expanded" : ""}`} style={{ "--study-width": `${panelWidth}%` } as React.CSSProperties}><header className="reader-top"><button className="reader-back" onClick={() => router.push("/")} aria-label="Về thư viện">← <span>Thư viện</span></button><div className="reader-name" title={file.name}>{file.name}</div><div className="reader-top-actions">{pdf ? <PagePosition page={currentPage} total={pdf.numPages} onJump={(page) => jumpToPage(page, "instant")} /> : <span className="current-page">{currentPage}</span>}<button className="reader-study" onClick={() => setSheetOpen(true)}>✦ <span>Học tập</span></button></div></header>
    {notice && <div className="reader-alert notice" role="status">{notice}<button onClick={() => setNotice("")} aria-label="Đóng thông báo">×</button></div>}
    {error && !sheetOpen && <div className="reader-alert error" role="alert">{vietnameseMessage(error)}<button onClick={() => setError("")} aria-label="Đóng thông báo lỗi">×</button></div>}
    {!pdf ? <div className="reader-loading-inline">{error ? <button className="button secondary" onClick={() => window.location.reload()}>Thử mở lại PDF</button> : "Đang mở bản PDF gốc…"}</div> : <main className="pdf-flow" ref={contentRef}>{Array.from({ length: pdf.numPages }, (_, index) => <PageSurface key={index + 1} pdf={pdf} number={index + 1} width={width} active={near.has(index + 1)} />)}</main>}
    {sheetOpen && <><button className="sheet-backdrop" aria-label="Đóng bảng học tập" onClick={() => setSheetOpen(false)} /><aside className="study-sheet" aria-label="Học liệu của tài liệu">
      <button className="panel-resize" role="separator" aria-label="Đổi độ rộng bảng học tập" aria-orientation="vertical" aria-valuemin={34} aria-valuemax={65} aria-valuenow={panelWidth}
        onPointerDown={resizePanel} onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setPanelWidth(Math.max(34, Math.min(65, (1 - e.clientX / window.innerWidth) * 100))); }}
        onPointerUp={(e) => e.currentTarget.releasePointerCapture(e.pointerId)} onKeyDown={(e) => { if (["ArrowLeft", "ArrowRight"].includes(e.key)) { e.preventDefault(); setPanelWidth((v) => Math.max(34, Math.min(65, v + (e.key === "ArrowLeft" ? 2 : -2)))); } }} />
      <div className="sheet-header"><div><span className="eyebrow">TÀI LIỆU NÀY</span><h2>{active ? active.kind === "summary" ? "Tóm tắt" : "Trắc nghiệm" : "Học cùng tài liệu"}</h2></div><div className="panel-controls"><button className="panel-expand" aria-label={expanded ? "Thu gọn học liệu" : "Mở rộng học liệu"} onClick={() => setExpanded(!expanded)}>{expanded ? "↙" : "↗"}</button><button className="sheet-close" aria-label="Trở lại PDF" onClick={() => setSheetOpen(false)}>×</button></div></div>
      {!!artifacts.length && <nav className="resource-tabs" aria-label="Đổi học liệu">{(["summary", "quiz"] as const).map((kind) => { const saved = artifacts.find((a) => a.kind === kind); return saved && <button key={kind} aria-current={active?.kind === kind ? "page" : undefined} onClick={() => active?.id !== saved.id && void openArtifact(saved.id)}>{kind === "summary" ? "Tóm tắt" : "Câu hỏi theo bài"}</button>; })}</nav>}
      <div className="sheet-body">
      {error && <div className="alert error" role="alert">{vietnameseMessage(error)}<button onClick={() => setError("")} aria-label="Đóng thông báo lỗi">×</button></div>}
      {running && <div className="processing"><div className="processing-symbol">✦</div><h3>{running.paused ? "Tạm nghỉ — trở lại Margin và kết nối mạng để tiếp tục" : running.stage}</h3>{running.detail && <p>{running.detail}</p>}<ProcessingElapsed startedAt={processingStartedRef.current} /><p>{running.stage === "Đang đọc toàn bộ tài liệu" ? `${running.done}/${running.total} trang` : `${running.done}/${running.total} phần đã hoàn tất`}</p><div className="progress-track"><div style={{ width: `${Math.round(running.done / Math.max(1, running.total) * 100)}%` }} /></div><p className="quiet">Bạn có thể đóng bảng này để đọc tiếp. Khi chuyển ứng dụng, khóa máy hoặc mất mạng, việc tạo có thể tạm dừng. Mở lại Margin trên trình duyệt này và chọn Tiếp tục để dùng các bước đã lưu vào Drive.</p><button className="text-link" disabled={running.committing} onClick={() => abortRef.current?.abort()}>{running.committing ? "Đang xác nhận lưu vào Drive…" : "Dừng xử lý"}</button></div>}{active ? <>
        <button className="text-link back-to-tools" onClick={() => { resourceRequestRef.current++; activeIdRef.current = null; setActive(null); setAnswers([]); setSubmitted(null); }}>← Học liệu của tài liệu</button>
        <p className="resource-meta">Đã tạo {humanDate(active.createdAt)} · {active.readablePages}/{active.pageCount} trang trích xuất được văn bản{!sourceNavigationAvailable ? " · Phiên bản PDF trước" : ""}</p>
        {!sourceNavigationAvailable && <p className="quiet">Dẫn chứng thuộc phiên bản PDF đã dùng khi tạo học liệu. Bạn vẫn có thể xem các trích đoạn đã lưu.</p>}
        {educationalCoverage && <div className={educationalCoverage.status === "incomplete" ? "coverage-warning" : "resource-meta"}>
          <p>Đã xử lý đến trang {active.coveredThroughPage ?? active.pageCount}/{active.pageCount} và lưu {questions.length} câu.</p>
          {active.assessmentReview && <p>
            Đã lưu {active.assessmentReview.theory} câu lý thuyết và {active.assessmentReview.clinical} câu lâm sàng.
            {active.assessmentReview.clinicalTarget > 0 && <> Kế hoạch dự kiến {active.assessmentReview.clinicalTarget} ca có dữ kiện phân biệt.</>}
            {active.assessmentReview.unresolved.length > 0 && <> Còn {active.assessmentReview.unresolved.length} vấn đề cần đối chiếu.</>}
          </p>}
          {active.assessmentReview && <details><summary>Quá trình kiểm tra</summary>
            <p>Đã soạn {active.assessmentReview.drafted} bản nháp qua các lượt. Có {active.assessmentReview.withheld} lượt chưa qua kiểm tra. Trong bộ đã lưu, {active.assessmentReview.repaired} câu đã được sửa và kiểm lại.</p>
          </details>}
          {!!active.assessmentReview?.unresolved.length && <details><summary>Điểm cần đối chiếu</summary>
            <ul>{active.assessmentReview.unresolved.map((item, index) => <li key={index}>{item}</li>)}</ul>
          </details>}
          {educationalCoverage.budget ? <p>{educationalCoverage.covered}/{educationalCoverage.budget.allocated} suất đã có câu đạt.
            Đã lập phạm vi cho {educationalCoverage.budget.inspectedPages} trang.
            {educationalCoverage.budget.selectedPages !== undefined && <> Đã chọn {educationalCoverage.budget.selectedPages} trang đọc được trong {educationalCoverage.budget.selectedRanges} nhóm.
              Còn {educationalCoverage.budget.unscheduledSlots} suất chưa xác định mục tiêu.</>}
            {" "}Có {educationalCoverage.budget.unselectedRanges} phần học ngoài phạm vi ngân hàng.</p> :
            <p>{educationalCoverage.covered}/{educationalCoverage.planned} mục tiêu đã có câu đánh giá. Bản này không áp dụng ngân sách 50–300 câu cho cả sách.</p>}
          {educationalCoverage.status === "incomplete" && <p>{activeResumeOperation
            ? "Bạn có thể tiếp tục bổ sung phần còn thiếu."
            : "Bản này còn một số phần chưa hoàn tất. Bạn vẫn có thể làm các câu đã lưu và xem lại nguồn."}</p>}
          {!!educationalCoverage.remaining.length && <details><summary>Mục tiêu trọng tâm còn thiếu</summary><ul>
            {educationalCoverage.remaining.map(({ id, concept, objective }) => <li key={id}>{objective || concept}</li>)}
          </ul></details>}
          {!!supportingGaps.length && <details><summary>Mục tiêu bổ trợ chưa có câu hỏi · {supportingGaps.length}</summary><ul>
            {supportingGaps.map(({ id, concept, objective }) => <li key={id}>{objective || concept}</li>)}
          </ul></details>}
          {activeResumeOperation && <button className="text-link" disabled={!!running || !pdf}
            onClick={() => void run(active.kind, "resume", activeResumeOperation)}>Tiếp tục mục tiêu còn thiếu</button>}
        </div>}
        {!educationalCoverage && active.completion === "partial" && <div className="coverage-warning">{active.kind === "quiz" ?
          `Đã xử lý ${active.coveredThroughPage || active.pageCount}/${active.pageCount} trang và tạo ${(active.payload as { questions: QuizQuestion[] }).questions.length} câu (mục tiêu gợi ý: ${active.requestedQuestionCount || "không đặt"}). Các câu đã lưu có thể sử dụng; xem lưu ý về nguồn bên dưới. ` :
          `Đã xử lý ${active.coveredThroughPage || active.pageCount}/${active.pageCount} trang; một số phần chưa tạo được tóm tắt. `}Bản hoàn chỉnh trước đó, nếu có, vẫn được giữ trong Drive.
          {activeResumeOperation && <button className="text-link" disabled={!!running || !pdf}
            onClick={() => void run(active.kind, "resume", activeResumeOperation)}>Tiếp tục phần còn thiếu</button>}</div>}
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
        {!usesExternalEvidence && !active.professionalNotes?.length && <p className="resource-meta">{active.kind === "quiz"
          ? "Câu hỏi chọn lọc từ PDF; không thay thế việc đọc toàn bộ tài liệu."
          : "Tóm tắt từ văn bản PDF; chưa đối chiếu nguồn ngoài."}</p>}
        {usesExternalEvidence && (active.evidenceReferences?.length
          ? <details className="coverage-warning"><summary><strong>Nguồn bổ sung đã cung cấp · {active.evidenceReferences.length}</strong></summary><p>Các nguồn này có vai trò khác nhau và không tự xác minh từng câu hỏi: {active.evidenceReferences.map((reference, index) =>
            <span key={reference.url}>{index ? "; " : ""}<a href={reference.url} target="_blank" rel="noopener noreferrer">{reference.title} ({reference.year})</a>{reference.kind === "assessment_pattern" ? " — cách cấu tạo câu, không là chứng cứ đáp án" : reference.kind === "case_report" ? " — ca bệnh riêng lẻ" : reference.kind === "curated_guideline_note" ? ` — ghi chú đối chiếu ${reference.reviewedAt || "đã tuyển chọn"}` : " — tóm lược nghiên cứu"}</span>)}</p></details>
          : <p className="coverage-warning">Chưa lấy được nguồn ngoài phù hợp. Học liệu này chỉ dựa trên PDF.</p>)}
        {active.kind === "summary" && <p className="resource-meta">{active.academicReview
          ? `Đã đối chiếu ${active.academicReview.considered} ý được chọn. Còn ${active.academicReview.unresolved} ý chưa xác nhận và ${active.academicReview.unreviewed} phần chưa có mục tiêu đối chiếu.`
          : "Số trang đã xử lý không cho biết mọi ý quan trọng đã được tóm tắt."}</p>}
        {active.emptyPages.length > 0 && <p className="coverage-warning">Không trích xuất được chữ ở {active.emptyPages.length} trang. Hình ảnh, sơ đồ và bản quét chưa được diễn giải.</p>}
        {active.kind === "quiz" && active.sections && active.assessedSectionIds && active.assessedSectionIds.length < active.sections.filter((section) => section.role !== "front_matter").length &&
          <p className="coverage-warning">Bộ câu hỏi đánh giá {active.assessedSectionIds.length}/{active.sections.filter((section) => section.role !== "front_matter").length} phần học tập đã nhận diện. Chưa đánh giá đủ các phần còn lại.</p>}
        {!!active.planningLimitations?.length && <details className="coverage-warning"><summary><strong>{active.kind === "summary" ? "Lưu ý về nguồn PDF" : "Lưu ý về nguồn và số câu"} · {[...new Set(active.planningLimitations)].length}</strong></summary><ul>{[...new Set(active.planningLimitations)].map((item, index) => <li key={index}>{item}</li>)}</ul></details>}{active.kind === "summary" ? <SummaryContent
          {...(active.payload as { text: string; studySections?: SummaryStudySection[] })}
          sections={active.sections} onOpenPage={openSourcePage} /> : <div className="quiz-body">{previousAttempt && !submitted && <p className="previous-attempt">Lần làm trước: {previousAttempt.score}/{previousAttempt.questionCount} · {humanDate(previousAttempt.createdAt)}</p>}
          {submitted && <div className="quiz-score"><strong>{submitted.score}/{submitted.questionCount}</strong><span>câu trả lời đúng</span></div>}
          <p className="resource-meta">Đã trả lời {answeredCount}/{questions.length} câu</p>
          {!!groups.length && <div className="lesson-navigation"><label>Bài đang học<select value={quizPage} onChange={(e) => { setQuizPage(Number(e.target.value)); setSubtopic(""); }}>{groups.map((g, i) => <option value={i} key={g.id}>{g.title} · {g.indices.filter((index) => !!answers[index]?.length).length}/{g.indices.length} câu</option>)}</select></label>
            {!!groupTopics.length && <label>Đề mục<select value={selectedTopic} onChange={(e) => setSubtopic(e.target.value)}><option value="">Tất cả đề mục</option>{groupTopics.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}
            {openSourcePage && <button className="text-link" onClick={() => openSourcePage(group.startPage)}>Đọc bài trong PDF · trang {group.startPage} ↗</button>}</div>}
          {visibleItems.map(({ index, topic }) => {
            const question = questions[index];
            const selected = answers[index] || [];
            const correct = correctOptionIds(question);
            const format = responseType(question);
            const isCorrect = selected.length === correct.length && selected.every((id) => correct.includes(id));
            const displayOrder = optionOrders[index] || question.options.map((_, optionIndex) => optionIndex);
            const sourceLocations = "sourceLocations" in question && question.sourceLocations?.length
              ? question.sourceLocations : [{ startPage: question.startPage, endPage: question.endPage, excerpt: question.sourceExcerpt }];
            return <section className="quiz-question" key={"id" in question ? question.id : index}>
              <div className="question-kicker">CÂU {index + 1}/{questions.length} · <ArtifactPageLabel header
                startPage={question.startPage} endPage={question.endPage} onOpenPage={openSourcePage} />
                {"grounding" in question && question.grounding === "clinical_research" ? " · CA LÂM SÀNG THAM KHẢO" : ""}</div>
              {topic && <p className="question-topic">{topic}</p>}
              {"clinicalCase" in question && question.clinicalCase && <div className="clinical-case"><strong>Tình huống giả định</strong><p>{repairVietnameseWordMixups(question.clinicalCase)}</p></div>}
              <h3>{repairVietnameseWordMixups(question.question)}</h3>
              <p className="question-instruction">{format === "single_best" ? "Chọn một đáp án đúng nhất." : format === "select_n"
                ? `Chọn đúng ${"selectionCount" in question ? question.selectionCount : correct.length} đáp án.`
                : "Chọn tất cả đáp án đúng."}</p>
              <div className="quiz-options">{displayOrder.map((optionIndex, displayIndex) => <label key={optionIndex}
                className={`quiz-option ${selected.includes(optionIndex) ? "chosen" : ""} ${submitted && correct.includes(optionIndex) ? "correct" : ""} ${submitted && selected.includes(optionIndex) && !correct.includes(optionIndex) ? "incorrect" : ""}`}>
                <input type={format === "single_best" ? "radio" : "checkbox"} name={`question-${index}`}
                  checked={selected.includes(optionIndex)} disabled={!!submitted || isSubmitting}
                  onChange={() => chooseAnswer(question, index, optionIndex)} />
                <span className="option-letter">{String.fromCharCode(65 + displayIndex)}</span>
                <span>{repairVietnameseWordMixups(question.options[optionIndex])}{submitted && "optionExplanations" in question && <small className="option-feedback"><strong>{correct.includes(optionIndex) ? selected.includes(optionIndex) ? "Đã chọn đúng. " : "Bỏ sót đáp án đúng. " : selected.includes(optionIndex) ? "Đã chọn đáp án sai. " : "Đã loại đúng. "}</strong>{displayQuestionExplanation(question.optionExplanations[optionIndex])}</small>}</span>
              </label>)}</div>
              {submitted && <div className="answer-explanation"><strong>{isCorrect ? "Chính xác" :
                `Đáp án đúng: ${correct.map((id) => String.fromCharCode(65 + displayOrder.indexOf(id))).join(", ")}`}</strong>
                <p>{displayQuestionExplanation(question.explanation)}</p><details className="question-sources"><summary>Đối chiếu với PDF · {sourceLocations.length} vị trí</summary>
                  {openSourcePage && <p className="quiet">Mở trang PDF để đọc đầy đủ ngữ cảnh.</p>}
                  {sourceLocations.map((location, locationIndex) => <div className="question-source" key={`${location.startPage}-${locationIndex}`}>
                    {"role" in location && location.role === "related" && <span className="quiet">Đọc thêm · </span>}
                    <ArtifactPageLabel startPage={location.startPage} endPage={location.endPage} onOpenPage={openSourcePage} />
                    <blockquote>{location.excerpt}</blockquote>
                  </div>)}
                </details>{"externalSources" in question && question.externalSources?.length ? <details className="question-sources"><summary>Nguồn chuyên môn · {question.externalSources.length}</summary><p className="quiet">{active.assessmentReview ? "Phần đối chiếu ghi rõ nguồn riêng và giới hạn áp dụng." : "Nguồn ca dùng để dựng tình huống học tập. Đáp án vẫn cần được đối chiếu với PDF."}</p>{question.professionalCheck && <><p><span className="quiet">Đối chiếu đã thẩm định cho phần tài liệu này. </span>{question.professionalCheck.contribution}</p><blockquote>{question.professionalCheck.support}</blockquote></>}{question.externalSources.map((source, sourceIndex) => <p key={`${source.url}-${sourceIndex}`}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title} ({source.year}) ↗</a>{source.license ? ` · ${source.license}` : ""}</p>)}</details> : null}{"assessmentMethodSources" in question && question.assessmentMethodSources?.length ? <details className="question-sources"><summary>Nguồn phương pháp AI ghi nhận</summary><p className="quiet">Các nguồn này gợi ý cách đặt câu hỏi. Mức độ áp dụng chưa được xác minh. Hãy đối chiếu đáp án với PDF.</p>{question.assessmentMethodSources.map((source, sourceIndex) => <p key={`${source.url}-${sourceIndex}`}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title} ({source.year}) ↗</a></p>)}</details> : null}</div>}
            </section>;
          })}
          {quizPageCount > 1 && <div className="quiz-pagination"><button className="button secondary" onClick={() => { setQuizPage((page) => Math.max(0, page - 1)); setSubtopic(""); }} disabled={quizPage === 0}>← Bài trước</button><span>{quizPage + 1} / {quizPageCount} bài</span><button className="button secondary" onClick={() => { setQuizPage((page) => Math.min(quizPageCount - 1, page + 1)); setSubtopic(""); }} disabled={quizPage >= quizPageCount - 1}>Bài tiếp →</button></div>}
          {!submitted ? <button className="button primary full" disabled={isSubmitting} onClick={() => void submitQuiz()}>{isSubmitting ? "Đang lưu bài làm vào Drive…" : `Nộp bộ câu hỏi · ${answeredCount}/${questions.length}`}</button> : <button className="button secondary full" onClick={() => { setAnswers([]); setSubmitted(null); setQuizPage(0); setSubtopic(""); setOptionOrders(newOptionOrders(questions, optionOrders)); }}>Làm lại</button>}
        </div>}
      </> : <><p className="sheet-intro">Học từ toàn bộ tài liệu. Nội dung, độ dài và số câu hỏi được phân bổ theo kiến thức trong PDF.</p><div className="study-actions">{(["summary", "quiz"] as const).map((kind) => {
          const saved = artifacts.find((item) => item.kind === kind && item.completion !== "partial") ||
            artifacts.find((item) => item.kind === kind);
          const partial = artifacts.find((item) => item.kind === kind && item.completion === "partial" && item.id !== saved?.id);
          return <div className="resource-action" key={kind}><button className="study-action" disabled={!pdf || !!running && !saved}
            onClick={() => saved ? void openArtifact(saved.id) : void run(kind, resumable.has(kind) ? "resume" : "fresh")}><span className="action-glyph">{kind === "summary" ? "≡" : "?"}</span><span><strong>{saved?.completion === "partial" ? "Xem phần đã tạo" : kind === "summary" ? saved ? "Xem tóm tắt" : resumable.has(kind) ? "Tiếp tục tóm tắt" : "Tóm tắt tài liệu" : saved ? "Làm trắc nghiệm" : resumable.has(kind) ? "Tiếp tục trắc nghiệm" : "Tạo trắc nghiệm"}</strong><small>{saved ? `${humanDate(saved.createdAt)}${saved.sourceMd5 !== file.md5Checksum ? " · Phiên bản PDF trước" : ""}` : kind === "summary" ? "Giải thích theo từng bài và đề mục" : "Lý thuyết và vận dụng có chứng cứ"}</small></span><b>→</b></button>
            {partial && <button className="text-link regenerate" onClick={() => void openArtifact(partial.id)}>Xem bản một phần</button>}
            {saved && resumable.has(kind) && <button className="text-link regenerate" disabled={!!running || !pdf}
              onClick={() => void run(kind, "resume")}>Tiếp tục phần đang tạo</button>}
            {(saved || resumable.has(kind)) && <button className="text-link regenerate" disabled={!!running || !pdf}
              onClick={() => void run(kind, "fresh")}>{kind === "summary" ? "Tạo tóm tắt mới" : "Tạo trắc nghiệm mới"}</button>}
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
