import type { BoundaryContext } from "./source-context";
import type { DocumentSection, QuizStudyGuide } from "./types";
import { BOUNDED_QUIZ_PROFILE } from "./limits";

export type QuizBudgetInput = {
  pageCount: number;
  book: boolean;
  sections: DocumentSection[];
  ranges: Array<{
    startPage: number;
    endPage: number;
    sectionIndex: number;
    sourceHash: string;
    parts?: number[];
    emptyPages: number[];
    excluded: boolean;
    educationalSignals: string[];
    clinicalSignals: number;
  }>;
};

export type QuizBudget = QuizBudgetInput & { version: 1; minimum: number; total: number; limits: number[];
  academic?: { clinicalTargets: number[]; uncoveredRanges: number[] } };

const MAX_SLOTS_PER_RANGE = 6;
export const MAX_BOOK_SLOTS = 300;
const MIN_BOOK_SLOTS = 50;
const MAX_SOURCE_PAGES = 5_000;
export const MAX_QUIZ_EDUCATIONAL_SIGNALS = 12;

export function quizBudgetSourceIdentity(text: string, boundary?: BoundaryContext, guide?: QuizStudyGuide): string {
  return JSON.stringify([text, boundary?.before?.page ?? null, boundary?.before?.text ?? null,
    boundary?.after?.page ?? null, boundary?.after?.text ?? null, guide?.objectives ?? [], guide?.patterns ?? []]);
}

export function quizBudgetOperationIdentity(nonce: string, documentId: string, sourceMd5: string, budget: QuizBudget): string {
  return JSON.stringify([BOUNDED_QUIZ_PROFILE, nonce, documentId, sourceMd5, budget]);
}

export function quizBudgetOperationId(hexDigest: string): string {
  return [hexDigest.slice(0, 8), hexDigest.slice(8, 12), hexDigest.slice(12, 16),
    hexDigest.slice(16, 20), hexDigest.slice(20, 32)].join("-");
}

function invalidBudget(): never {
  throw new Error("Kế hoạch phạm vi trắc nghiệm không khớp tài liệu.");
}

function canonicalSection(section: DocumentSection, startPage: number, pageCount: number): DocumentSection {
  if (!section || typeof section.id !== "string" || !section.id.trim() || section.id.length > 120 ||
      typeof section.title !== "string" || !section.title.trim() || section.title.length > 400 ||
      section.startPage !== startPage || !Number.isInteger(section.endPage) || section.endPage < startPage ||
      section.endPage > pageCount || !["outline", "heading", "inferred"].includes(section.source) ||
      (section.role !== undefined && section.role !== "instruction" && section.role !== "front_matter")) invalidBudget();
  const strings = (value: string[] | undefined) => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length > 32 || value.some((entry) =>
      typeof entry !== "string" || !entry.trim() || entry.length > 400)) invalidBudget();
    return [...value];
  };
  const objectives = strings(section.objectives);
  const headings = strings(section.headings);
  return { id: section.id, title: section.title, startPage, endPage: section.endPage, source: section.source,
    ...(section.role === undefined ? {} : { role: section.role }),
    ...(objectives === undefined ? {} : { objectives }), ...(headings === undefined ? {} : { headings }) };
}

function canonicalInput(input: QuizBudgetInput): QuizBudgetInput {
  if (!input || typeof input.book !== "boolean" || !Number.isInteger(input.pageCount) ||
      input.pageCount < 1 || input.pageCount > MAX_SOURCE_PAGES || !Array.isArray(input.sections) ||
      !input.sections.length || input.sections.length > input.pageCount || !Array.isArray(input.ranges) ||
      !input.ranges.length || input.ranges.length > input.pageCount) invalidBudget();

  const sections: DocumentSection[] = [];
  const sectionIds = new Set<string>();
  let next = 1;
  for (const candidate of input.sections) {
    const section = canonicalSection(candidate, next, input.pageCount);
    if (sectionIds.has(section.id)) invalidBudget();
    sectionIds.add(section.id);
    sections.push(section);
    next = section.endPage + 1;
  }
  if (next !== input.pageCount + 1) invalidBudget();

  const ranges: QuizBudgetInput["ranges"] = [];
  next = 1;
  for (const range of input.ranges) {
    if (!range || !Number.isInteger(range.sectionIndex) || range.sectionIndex < 0 ||
        range.sectionIndex >= sections.length || range.startPage !== next || !Number.isInteger(range.endPage) ||
        range.endPage < next || typeof range.sourceHash !== "string" || !/^[0-9a-f]{64}$/u.test(range.sourceHash) ||
        typeof range.excluded !== "boolean" || !Array.isArray(range.emptyPages) ||
        range.emptyPages.length > range.endPage - next + 1 || range.emptyPages.some((page) =>
          !Number.isInteger(page) || page < next || page > range.endPage) ||
        !Array.isArray(range.educationalSignals) || range.educationalSignals.length > MAX_QUIZ_EDUCATIONAL_SIGNALS ||
        range.educationalSignals.some((signal) => typeof signal !== "string" || !signal.trim() || signal.length > 80 ||
          /[\u0000-\u001f]/u.test(signal)) || !Number.isInteger(range.clinicalSignals) ||
        range.clinicalSignals < 0 || range.clinicalSignals > 8 || (range.excluded &&
          (range.educationalSignals.length > 0 || range.clinicalSignals > 0))) invalidBudget();
    const section = sections[range.sectionIndex];
    const emptyPages = [...new Set<number>(range.emptyPages)].sort((a, b) => a - b);
    if (next < section.startPage || range.endPage > section.endPage ||
        (!range.excluded && (section.role === "front_matter" || emptyPages.length === range.endPage - next + 1))) invalidBudget();
    if (range.parts !== undefined && (!Array.isArray(range.parts) || range.parts.length !== 2 ||
        !Number.isInteger(range.parts[0]) || range.parts[0] < next || range.parts[0] >= range.endPage ||
        range.parts[1] !== range.endPage || range.excluded || emptyPages.length)) invalidBudget();
    ranges.push({ startPage: next, endPage: range.endPage, sectionIndex: range.sectionIndex,
      sourceHash: range.sourceHash, emptyPages, excluded: range.excluded,
      ...(range.parts ? { parts: [...range.parts] } : {}),
      educationalSignals: [...new Set<string>(range.educationalSignals.map((signal) =>
        signal.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase()))].sort(),
      clinicalSignals: range.clinicalSignals });
    next = range.endPage + 1;
  }
  if (next !== input.pageCount + 1) invalidBudget();
  return { pageCount: input.pageCount, book: input.book, sections, ranges };
}

export function allocateQuizBudget(input: QuizBudgetInput, academic = false): QuizBudget {
  const source = canonicalInput(input);
  const minimum = source.book ? MIN_BOOK_SLOTS : 0;
  const maximum = source.book ? MAX_BOOK_SLOTS : MIN_BOOK_SLOTS - 1;
  const seen = new Set<string>();
  const sectionOwners = new Map<number, number>();
  const sectionSlots = source.sections.map(() => 0);
  const limits = source.ranges.map(() => 0);
  const applied = new Set(source.ranges.filter(r => r.clinicalSignals >= 2).map(r => r.sectionIndex));
  const demand = source.ranges.map((range) => {
    const signals = range.educationalSignals.filter((signal) => !seen.has(signal));
    for (const signal of signals) seen.add(signal);
    // Distinguish the value of a decision from the number of independently testable decisions.
    const weight = signals.reduce((sum, signal) => sum + (signal.startsWith("t:") ? 0.6 : 1), 0);
    const importance = signals.reduce((best, s) => Math.max(best,
      /^d:(?:mechanism|objective|exception|contrast|classification|pulp-pattern|drill-rate|periodontal|kinetics):/u.test(s)
        ? 8 : s.startsWith("d:") ? 2 : 0), 0);
    const clinical = signals.length ? Math.min(3, range.clinicalSignals) : 0;
    const objective = signals.some(s => s.startsWith("d:objective:"));
    const essential = objective || clinical >= 2 || signals.some(s => /^d:(?:exception|contrast|mechanism):/u.test(s));
    const supporting = academic && applied.has(range.sectionIndex) && !essential && !clinical;
    const skills = new Set(signals.filter(s => s.startsWith("d:")).map(s => s.split(":")[1]));
    // A long run of labels does not earn the same capacity as distinct decisions.
    // The source owner still gets a first seat even in an introductory section.
    const breadthLimit = supporting ? 2 : 2 + Math.min(3, skills.size) + Number(objective || clinical >= 2);
    const capacity = Math.min(academic ? breadthLimit : MAX_SLOTS_PER_RANGE, Math.ceil(weight / 2 + clinical / 3));
    const priority = weight + clinical + importance + (academic ? (objective ? 10 : 0) + clinical * 3 : 0);
    return { capacity, priority, skills, essential, clinical, sectionIndex: range.sectionIndex };
  });
  for (const [index, range] of demand.entries()) {
    const best = sectionOwners.get(range.sectionIndex);
    if (range.capacity && (best === undefined || range.priority > demand[best].priority))
      sectionOwners.set(range.sectionIndex, index);
  }
  const owners = [...sectionOwners.values()].sort((a, b) => demand[b].priority - demand[a].priority || a - b);
  let total = 0;
  for (const owner of owners.slice(0, maximum)) {
    limits[owner]++;
    sectionSlots[demand[owner].sectionIndex]++;
    total++;
  }
  // Reserve breadth before spending a second slot on any one passage.
  if (academic) {
    const essential = demand.map((range, i) => ({ ...range, i }))
      .filter(r => r.essential && r.capacity && !limits[r.i])
      .sort((a, b) => b.priority - a.priority || a.i - b.i);
    for (const range of essential.slice(0, maximum - total)) {
      limits[range.i]++;
      sectionSlots[range.sectionIndex]++;
      total++;
    }
  }
  // A separate range incurs planning and review even for a single slot. When oversubscribed,
  // open a new batch for uncovered decisions or if existing high-value material runs out.
  // The caps are never raised to fill the book. Saved operations use their original limits.
  const consolidate = source.book && demand.some(r => r.skills.size) &&
    demand.reduce((sum, r) => sum + r.capacity, 0) > maximum;
  const represented = source.sections.map(() => new Set<string>());
  for (const [i, n] of limits.entries()) {
    if (n) for (const skill of demand[i].skills) represented[demand[i].sectionIndex].add(skill);
  }
  while (total < maximum) {
    let best = -1;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const [index, range] of demand.entries()) {
      if (limits[index] >= range.capacity) continue;
      const novelty = consolidate && [...range.skills].some(skill => !represented[range.sectionIndex].has(skill));
      const startup = !consolidate || limits[index] ? 1 : novelty ? 2 : 7;
      const breadth = Math.sqrt(sectionSlots[range.sectionIndex] + 1);
      const score = range.priority / ((limits[index] + 1) * breadth * startup);
      if (score <= bestScore) continue;
      best = index;
      bestScore = score;
    }
    if (best === -1) break;
    limits[best]++;
    for (const skill of demand[best].skills) represented[demand[best].sectionIndex].add(skill);
    sectionSlots[demand[best].sectionIndex]++;
    total++;
  }
  const budget: QuizBudget = { ...source, version: 1, minimum, total, limits };
  if (academic) {
    const clinicalTargets = limits.map(() => 0);
    const uncoveredRanges = demand.flatMap((r, i) => r.essential && r.capacity && !limits[i] ? [i] : []);
    // Aim for comparable representation where decision-changing evidence exists.
    // Spread cases across the eligible ranges before assigning additional cases.
    const opportunities = demand.flatMap((range, i) => {
      const retainTheory = limits[i] > 1 && range.skills.size > 1;
      const eligible = range.clinical >= 2 ? limits[i] - Number(retainTheory) :
        range.clinical && applied.has(range.sectionIndex) ? Math.min(1, limits[i]) : 0;
      return Array.from({ length: eligible }, (_, round) => ({ i, round, priority: range.priority }));
    }).sort((a, b) => a.round - b.round || b.priority - a.priority || a.i - b.i);
    for (const { i } of opportunities.slice(0, Math.round(total / 2))) clinicalTargets[i]++;
    budget.academic = { clinicalTargets, uncoveredRanges };
  }
  return budget;
}
