import { createHash } from "node:crypto";
import { sourceEvidence } from "../shared/source-evidence";
import type { QuizQuestionV2 } from "../shared/types";

// This language preserves source operands. It does not prove arbitrary prose,
// discover repair targets, or authorize a model-labelled medical relation.
export const SOURCE_CLAUSE_REVISION = "source-clause-1";
export type SourceClauseSpan = { start: number; end: number; page?: number };
export type SourceClauseStatement = {
  id: string;
  kind: "state" | "trend" | "criteria" | "uncertainty";
  text: string;
  evidenceIds: string[];
  spans: SourceClauseSpan[];
  condition?: string;
  subject?: string;
  direction?: "tăng" | "giảm";
  directionStart?: number;
  directionEnd?: number;
  // A recognized preceding restriction is part of this capsule, not a new
  // condition invented by the model. Consumers cannot drop it when shortening.
  requiredContext?: string;
  scope?: string;
  members?: Array<{ id: string; text: string }>;
};
export type SourceClauseCatalog = {
  revision: string; sourceHash: string; catalogHash: string; statements: SourceClauseStatement[];
};
export type SourceClauseTarget = {
  id: string;
  questionIndex: number;
  field: "question" | "option" | "optionExplanation" | "explanation";
  optionIndex?: number;
  // Application-owned, complete sentence range. The model cannot choose offsets.
  span?: { start: number; end: number };
  evidenceIds: string[];
  // Optional tighter allowlist supplied by the application binding analysis.
  statementIds?: string[];
};
export type SourceClauseOperation = "state" | "opposite_trend" | "criterion_question" | "criterion_member" | "deny_criterion";
export type SourceClausePlan = {
  revision: string; sourceHash: string; parentHash: string; targetsHash: string; catalogHash: string;
  edits: Array<{ targetId: string; statementId: string; operation: SourceClauseOperation; memberId?: string }>;
};
export class SourceClauseError extends Error {
  constructor(public readonly code: string) { super(code); this.name = "SourceClauseError"; }
}
function fail(code: string): never { throw new SourceClauseError(code); }
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value);
};
export const sourceClauseDigest = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
const display = (text: string) => text.replace(/\s+/gu, " ").trim();
// Only recognition keywords tolerate PDF-inserted spaces; captured operands
// retain every source character. This does not alias quantities or properties.
const keyword = (text: string) => [...text].filter((c) => !/\s/u.test(c)).join("\\s*");
const modal = new RegExp(["có thể", "có khả năng", "có xu hướng", "thường", "đôi khi", "không", "chưa", "trừ khi"]
  .map(keyword).join("|"), "iu");
function completeSentences(text: string) {
  const sentences: Array<{ text: string; start: number; end: number }> = [];
  let start = 0;
  for (const match of text.matchAll(/[.!?](?=\s|$)/gu)) {
    const end = match.index! + 1, prefix = text.slice(start, end);
    // A decimal point is not a terminal match. Dotted and recognized title
    // abbreviations are deliberately not split into a new proposition.
    if (match[0] === "." && /(?:\p{L}\.\p{L}\.|(?:^|\s)(?:Dr|Mr|Mrs|Ms|ThS|PGS|GS|TS|BS|vd)\.)$/u.test(prefix)) continue;
    const leading = prefix.length - prefix.trimStart().length;
    sentences.push({ text: prefix.trim(), start: start + leading, end }); start = end;
  }
  return sentences;
}
const heading = (line: string) => /^(?:\d{1,2}(?:\.\d{1,2}){0,3}[.)]?\s+\p{L}|(?:BÀI|CHƯƠNG|PHẦN)\s|Hình\s+\d)/iu.test(line)
  || line.length < 90 && /\p{L}/u.test(line) && line === line.toLocaleUpperCase();
type Block = { text: string; offsets: number[] };

// Never truncate a capsule to fit. Page furniture may interrupt an unfinished
// sentence, but a heading or source-window separator always closes the block.
function sourceBlocks(source: string): Block[] {
  const blocks: Block[] = []; let current: Block = { text: "", offsets: [] }, offset = 0;
  const flush = () => { if (current.text.trim()) blocks.push(current); current = { text: "", offsets: [] }; };
  for (const raw of source.split("\n")) {
    const line = raw.trim(), start = offset + raw.indexOf(line); offset += raw.length + 1;
    if (line.startsWith("[Đoạn nguồn khác") || heading(line)) { flush(); continue; }
    if (!line || /^Page \d+$/u.test(line)) {
      if (/[.!?]$/u.test(current.text.trim())) flush();
      continue;
    }
    if (current.text) { current.text += " "; current.offsets.push(start); }
    current.text += line;
    for (let i = 0; i < line.length; i++) current.offsets.push(start + i);
  }
  flush(); return blocks;
}

export function createSourceClauseCatalog(source: string): SourceClauseCatalog {
  if (!source || source.length > 250_000) fail("InvalidSource");
  const anchors = sourceEvidence(source).anchors.filter((a) => !a.marker);
  const sourceHash = sourceClauseDigest(source), statements: SourceClauseStatement[] = [];
  const add = (block: Block, start: number, end: number, fields: Omit<SourceClauseStatement, "id" | "text" | "evidenceIds" | "spans">) => {
    const text = block.text.slice(start, end).trim();
    if (!text || text.length > 1_800 || !/[.!?]$/u.test(text)) return;
    const first = block.offsets[start], last = block.offsets[end - 1] + 1;
    const evidence = anchors.filter((a) => a.start < last && a.end > first);
    if (!evidence.length) return;
    const spans = evidence.map((a) => ({ start: Math.max(a.start, first), end: Math.min(a.end, last), ...(a.page ? { page: a.page } : {}) }));
    const value = { ...fields, text, evidenceIds: evidence.map((a) => a.id), spans };
    const id = `S${sourceClauseDigest([SOURCE_CLAUSE_REVISION, sourceHash, value]).slice(0, 24)}`;
    if (!statements.some((s) => s.id === id)) statements.push({ id, ...value });
  };
  const trend = new RegExp(`^(?:${keyword("Các nghiên cứu cho thấy rằng")}\\s+)?${keyword("khi")}\\s+(.+?)(?:\\s+${keyword("thì")}\\s+|,\\s*)(.+?)\\s+(${keyword("tăng")}|${keyword("giảm")})(?:\\s+(${keyword("cao")}|${keyword("thấp")}))?\\.$`, "iu");
  const criteria = new RegExp(`^(.+?${keyword("phân biệt")}\\s+.+?\\s+${keyword("ở")}\\s+.+?\\.)\\s+${keyword("Các triệu chứng để phân biệt")}\\s+.+?\\s+${keyword("là dựa vào")}\\s+(.+)\\.$`, "iu");
  const uncertain = new RegExp(`${keyword("có khả năng")}|${keyword("có thể")}`, "iu");
  const limitation = new RegExp(`^${keyword("Bằng chứng cho điều này")}[,\\s].*${keyword("chưa đầy đủ")}\\.$`, "iu");
  const restrictionLead = new RegExp(`^(?:${["Chỉ", "Đối với", "Trong phạm vi", "Với điều kiện"].map(keyword).join("|")})\\s+`, "iu");
  for (const block of sourceBlocks(source)) {
    const sentences = completeSentences(block.text);
    // Literal full blocks only. No claim of semantic closure for arbitrary
    // isolated sentences or incomplete/cross-reference fragments is made.
    if (block.text.length <= 1_800 && /^[\p{Lu}]/u.test(block.text) && /[.!?]$/u.test(block.text)
      && !/^(?:Đó|Đây|Nó|Chúng|Điều này|Các trường hợp này|Tuy nhiên)\b/iu.test(block.text)) {
      add(block, 0, block.text.length, { kind: "state" });
    }
    for (const [index, sentence] of sentences.entries()) {
      const match = trend.exec(sentence.text);
      if (match && !modal.test(sentence.text) && !/[;:]/u.test(match[1] + match[2])) {
        let first = index;
        while (first > 0 && restrictionLead.test(sentences[first - 1].text)) first--;
        const prefix = block.text.slice(sentences[first].start, sentence.start).trim();
        // An adjacent denial or uncertainty may govern the following statement.
        // Preserve literal state custody, but do not manufacture a nonmodal
        // positive/negative transform from that ambiguous sentence pair.
        const ambiguous = (index > 0 && modal.test(sentences[index - 1].text)) || modal.test(prefix);
        if (!ambiguous) {
          const direction = display(match[3]).replace(/\s/gu, "") as "tăng" | "giảm";
          const inSentence = sentence.text.lastIndexOf(match[3]);
          const directionStart = sentence.start - sentences[first].start + inSentence;
          add(block, sentences[first].start, sentence.end, { kind: "trend", condition: match[1], subject: match[2], direction,
            ...(prefix ? { requiredContext: prefix } : {}), directionStart,
            directionEnd: directionStart + match[3].length + (match[4] ? sentence.text.slice(inSentence + match[3].length).match(/^\s+/u)![0].length + match[4].length : 0) });
        }
      }
      const next = sentences[index + 1]; if (!next) continue;
      const pair = `${sentence.text} ${next.text}`, criterionMatch = criteria.exec(pair);
      if (criterionMatch && !modal.test(pair)) {
        const members = criterionMatch[2].split(/\s+và\s+/iu);
        // No arbitrary list parser: exactly two opaque, noncompound members.
        if (members.length === 2 && members.every((m) => m.length >= 5 && m.length <= 180 && !/[;:,]/u.test(m))) {
          add(block, sentence.start, next.end, { kind: "criteria", scope: criterionMatch[1],
            members: members.map((text, i) => ({ id: `M${i + 1}`, text })) });
        }
      }
      if (uncertain.test(sentence.text) && limitation.test(next.text)) add(block, sentence.start, next.end, { kind: "uncertainty" });
    }
  }
  const catalogHash = sourceClauseDigest([SOURCE_CLAUSE_REVISION, sourceHash, statements]);
  return { revision: SOURCE_CLAUSE_REVISION, sourceHash, catalogHash, statements };
}

function fieldText(question: QuizQuestionV2, target: SourceClauseTarget): string {
  if (target.field === "question" || target.field === "explanation") {
    if (target.optionIndex !== undefined) fail("UnexpectedOptionIndex");
    return question[target.field];
  }
  if (!Number.isInteger(target.optionIndex) || target.optionIndex! < 0 || target.optionIndex! >= question.options.length) fail("InvalidOptionIndex");
  return (target.field === "option" ? question.options : question.optionExplanations)[target.optionIndex!];
}
function validateTargets(parent: QuizQuestionV2[], targets: SourceClauseTarget[]) {
  if (!parent.length || !targets.length || targets.length > 80) fail("InvalidTargets");
  const ids = new Set<string>(), ranges = new Map<string, Array<[number, number]>>();
  for (const target of targets) {
    if (!/^[\w-]{1,80}$/u.test(target.id) || ids.has(target.id)) fail("InvalidTargetId"); ids.add(target.id);
    if (!Number.isInteger(target.questionIndex) || !parent[target.questionIndex]) fail("InvalidQuestionIndex");
    if (!["question", "option", "optionExplanation", "explanation"].includes(target.field)) fail("InvalidField");
    if (!Array.isArray(target.evidenceIds) || !target.evidenceIds.length || new Set(target.evidenceIds).size !== target.evidenceIds.length) fail("InvalidTargetEvidence");
    if (target.statementIds && (!target.statementIds.length || new Set(target.statementIds).size !== target.statementIds.length)) fail("InvalidStatementAllowlist");
    const text = fieldText(parent[target.questionIndex], target);
    if (target.field === "question" && target.span) fail("PartialTaskRepair");
    const { start, end } = target.span ?? { start: 0, end: text.length };
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > text.length || start >= end) fail("InvalidTargetSpan");
    // Do not replace one half of a compound sentence and preserve its conclusion.
    if (start && !/[.!?][\s]*$/u.test(text.slice(0, start)) || end < text.length && !/[.!?]$/u.test(text.slice(start, end))) fail("PartialSentenceTarget");
    const key = `${target.questionIndex}:${target.field}:${target.optionIndex ?? ""}`;
    const previous = ranges.get(key) ?? [];
    if (previous.some(([a, b]) => start < b && end > a)) fail("OverlappingTargets");
    previous.push([start, end]); ranges.set(key, previous);
  }
}
export function sourceClauseRepairIdentity(source: string, parent: QuizQuestionV2[], targets: SourceClauseTarget[]) {
  validateTargets(parent, targets);
  const { revision, sourceHash, catalogHash } = createSourceClauseCatalog(source);
  return { revision, sourceHash, catalogHash, parentHash: sourceClauseDigest(parent), targetsHash: sourceClauseDigest(targets) };
}
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : fail("InvalidPlan");
const exactKeys = (value: Record<string, unknown>, required: string[], optional: string[] = []) => {
  if (required.some((k) => !(k in value)) || Object.keys(value).some((k) => !required.includes(k) && !optional.includes(k))) fail("UnexpectedPlanField");
};

function render(statement: SourceClauseStatement, operation: SourceClauseOperation, memberId?: string): { text: string; truth: boolean | null } {
  if (operation !== "criterion_member" && operation !== "deny_criterion" && memberId !== undefined) fail("UnexpectedMember");
  if (operation === "state") return { text: statement.text, truth: true };
  if (operation === "opposite_trend") {
    if (statement.kind !== "trend" || statement.directionStart === undefined || statement.directionEnd === undefined) fail("IneligibleOperation");
    return { text: statement.text.slice(0, statement.directionStart) + (statement.direction === "tăng" ? "giảm" : "tăng") + statement.text.slice(statement.directionEnd), truth: false };
  }
  if (statement.kind !== "criteria" || !statement.scope || !statement.members) fail("IneligibleOperation");
  if (operation === "criterion_question") return { text: `${statement.scope} Những tiêu chí nào được nguồn nêu để phân biệt hai tình trạng trong phạm vi này?`, truth: null };
  const member = statement.members.find((m) => m.id === memberId); if (!member) fail("InvalidMember");
  if (operation === "criterion_member") return { text: `${member.text} là một tiêu chí được nêu trong phạm vi trên.`, truth: true };
  if (operation === "deny_criterion") return { text: `${member.text} không phải là tiêu chí được nêu trong phạm vi trên.`, truth: false };
  return fail("UnknownOperation");
}

export function compileSourceClauseRepair(source: string, parent: QuizQuestionV2[], targets: SourceClauseTarget[], input: unknown) {
  const identity = sourceClauseRepairIdentity(source, parent, targets), catalog = createSourceClauseCatalog(source), plan = record(input);
  exactKeys(plan, [...Object.keys(identity), "edits"]);
  if (Object.entries(identity).some(([key, value]) => plan[key] !== value)) fail("StaleRepairIdentity");
  if (!Array.isArray(plan.edits) || plan.edits.length !== targets.length) fail("IncompleteTargetCoverage");
  const used = new Set<string>();
  const patches = plan.edits.map((unknownEdit) => {
    const edit = record(unknownEdit); exactKeys(edit, ["targetId", "statementId", "operation"], ["memberId"]);
    if (typeof edit.targetId !== "string" || used.has(edit.targetId)) fail("DuplicateTarget"); used.add(edit.targetId);
    const target = targets.find((t) => t.id === edit.targetId), statement = catalog.statements.find((s) => s.id === edit.statementId);
    if (!target || !statement) fail("UnknownTargetOrStatement");
    // Eligibility is application-owned; a model cannot substitute another E ID.
    if (!target.evidenceIds.some((id) => statement.evidenceIds.includes(id))) fail("UnrelatedSource");
    if (target.statementIds && !target.statementIds.includes(statement.id)) fail("IneligibleStatement");
    const knownIds = new Set(sourceEvidence(source).anchors.filter((a) => !a.marker).map((a) => a.id));
    if (target.evidenceIds.some((id) => !knownIds.has(id))) fail("UnknownTargetEvidence");
    const rendered = render(statement, edit.operation as SourceClauseOperation, edit.memberId as string | undefined);
    const question = parent[target.questionIndex];
    if (target.field === "option") {
      if (target.span) fail("PartialOptionRepair");
      if (rendered.truth === null || question.correctOptionIds.includes(target.optionIndex!) !== rendered.truth) fail("WouldChangeAnswerKey");
    } else if (edit.operation === "opposite_trend" || edit.operation === "deny_criterion") fail("FalseTeachingForbidden");
    if (edit.operation === "criterion_question" && target.field !== "question") fail("WrongOperationField");
    return { target, statement, operation: edit.operation as SourceClauseOperation, text: rendered.text };
  });
  for (const patch of patches) {
    if (patch.operation !== "criterion_member" && patch.operation !== "deny_criterion") continue;
    const scopedStem = patches.find((p) => p.target.questionIndex === patch.target.questionIndex && p.target.field === "question" && p.operation === "criterion_question" && p.statement.id === patch.statement.id);
    // A substring in an arbitrary old stem is not proof of applicable scope.
    if (!scopedStem) fail("UnboundCriterionScope");
  }
  const questions = parent.slice();
  for (const index of new Set(patches.map((p) => p.target.questionIndex))) questions[index] = structuredClone(parent[index]);
  // Descending original offsets allow disjoint repairs without drift.
  for (const patch of [...patches].sort((a, b) => (b.target.span?.start ?? 0) - (a.target.span?.start ?? 0))) {
    const question = questions[patch.target.questionIndex], original = fieldText(question, patch.target);
    const { start, end } = patch.target.span ?? { start: 0, end: original.length };
    const text = original.slice(0, start) + patch.text + original.slice(end);
    if (patch.target.field === "question" || patch.target.field === "explanation") question[patch.target.field] = text;
    else (patch.target.field === "option" ? question.options : question.optionExplanations)[patch.target.optionIndex!] = text;
  }
  for (const index of new Set(patches.map((p) => p.target.questionIndex))) {
    const normalized = questions[index].options.map((text) => display(text).toLocaleLowerCase());
    if (new Set(normalized).size !== normalized.length) fail("DuplicateRenderedOptions");
  }
  return { questions, identity, resultHash: sourceClauseDigest(questions),
    proofs: patches.map(({ target, statement, operation, text }) => ({ targetId: target.id, questionIndex: target.questionIndex,
      statementId: statement.id, operation, outputHash: sourceClauseDigest(text), evidenceIds: statement.evidenceIds,
      sourceSpans: statement.spans.map((span) => ({ ...span, text: source.slice(span.start, span.end) })) })),
    evidenceScope: "admitted-source-transformations-only" as const };
}
