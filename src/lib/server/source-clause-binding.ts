import type { QuizQuestionV2 } from "../shared/types";
import { createSourceClauseCatalog, sourceClauseDigest, type SourceClauseCatalog,
  type SourceClauseStatement, type SourceClauseTarget } from "./source-clause-compiler";

/** A construction guard, not an entailment score or permission to publish a quiz.
 * It has no critic-valid input: generation, repair and replay use the same inventory.
 * Opaque operand equality is deliberately stricter than Vietnamese paraphrase.
 */
export const SOURCE_BINDING_REVISION = "source-binding-1";
export type BindingField = SourceClauseTarget["field"] | "clinicalCase";
export type BindingStatus = "bound" | "binding_required" | "not_applicable";
export type BindingConstruction = "comparison" | "trend" | "criteria" | "uncertainty";
export type BindingObservation = {
  construction: BindingConstruction;
  status: Exclude<BindingStatus, "not_applicable">;
  start: number; end: number;
  reason: string;
  statementIds: string[];
  sourceRelation?: "same_assertion" | "opposite_nonmodal_trend" | "opposite_evidence_status" | "scoped_criterion";
};
export type BindingFieldResult = {
  id: string; questionIndex: number; field: BindingField; optionIndex?: number;
  text: string; textHash: string; status: BindingStatus;
  observations: BindingObservation[];
};
type Sentence = { text: string; start: number; end: number };

// PDF whitespace is not a synonym map: every letter, number, unit, negation and
// punctuation mark survives. In particular, different measurement nouns differ.
const compact = (text: string) => text.normalize("NFC").toLocaleLowerCase("vi").replace(/\s+/gu, "");
const plain = (text: string) => text.replace(/\s+/gu, " ").trim();
const unique = <T>(values: T[]) => [...new Set(values)];
const endTrim = (text: string) => text.replace(/[.!?]+$/u, "").trim();
const words = (text: string) => plain(text).toLocaleLowerCase("vi").match(/[\p{L}\p{N}]+/gu) ?? [];
// Grammatical connectors only. This filter nominates candidates and is never
// used for proof/equality, so an omitted connector cannot change admitted facts.
const connectors = new Set(["và", "hoặc", "trong", "của", "các", "những", "một", "là", "có", "thể", "được", "đã", "khi", "thì", "ở", "với", "này", "đó", "cho", "để", "do", "theo"]);
const operands = (text: string) => unique(words(text).filter((word) => !connectors.has(word)));

function sentences(text: string): Sentence[] {
  const result: Sentence[] = []; let start = 0;
  for (const match of text.matchAll(/[.!?](?=\s|$)/gu)) {
    const end = match.index! + 1, part = text.slice(start, end);
    if (match[0] === "." && /(?:\p{L}\.\p{L}\.|(?:^|\s)(?:Dr|Mr|Mrs|Ms|ThS|PGS|GS|TS|BS|vd)\.)$/u.test(part)) continue;
    result.push({ text: part.trim(), start: start + part.length - part.trimStart().length, end }); start = end;
  }
  if (text.slice(start).trim()) result.push({ text: text.slice(start).trim(), start: start + text.slice(start).length - text.slice(start).trimStart().length, end: text.length });
  return result;
}

export function inventoryQuestionFields(questions: QuizQuestionV2[]): BindingFieldResult[] {
  const inventory: BindingFieldResult[] = [];
  for (const [questionIndex, question] of questions.entries()) {
    const add = (field: BindingField, text: string, optionIndex?: number) => inventory.push({
      id: `q${questionIndex}-${field}${optionIndex === undefined ? "" : `-${optionIndex}`}`,
      questionIndex, field, ...(optionIndex === undefined ? {} : { optionIndex }), text,
      textHash: sourceClauseDigest(text), status: "not_applicable", observations: [],
    });
    add("question", question.question);
    // Include empty present cases; an omitted case remains distinguishable.
    if (question.clinicalCase !== undefined) add("clinicalCase", question.clinicalCase);
    question.options.forEach((text, index) => add("option", text, index));
    question.optionExplanations.forEach((text, index) => add("optionExplanation", text, index));
    add("explanation", question.explanation);
  }
  return inventory;
}

/** Lexical adjacency only nominates source candidates for a held field. It can
 * never produce a bound result or turn word overlap into an entailment proof. */
function related(text: string, candidates: SourceClauseStatement[]): SourceClauseStatement[] {
  const tokens = words(text), pairs = new Set(tokens.slice(1).map((word, i) => `${tokens[i]} ${word}`));
  return candidates.filter((statement) => {
    const source = words(statement.subject ?? statement.text);
    return source.slice(1).some((word, i) => pairs.has(`${source[i]} ${word}`));
  });
}
function exactAssertions(sentence: Sentence, candidates: SourceClauseStatement[], context = sentence.text, scopedCriteria = false) {
  const assertion = compact(endTrim(sentence.text));
  // A literal sentence inside a longer state block can lose a preceding
  // condition. Require its complete capsule, except for the separately scoped
  // closed-criterion grammar whose population is already checked explicitly.
  return candidates.filter((statement) => (scopedCriteria && statement.kind === "criteria"
    || compact(context).includes(compact(statement.text)))
    && sentences(statement.text).some((part) => compact(endTrim(part.text)) === assertion));
}
function observation(sentence: Sentence, construction: BindingConstruction, supported: SourceClauseStatement[],
  candidates: SourceClauseStatement[], reason: string, sourceRelation: BindingObservation["sourceRelation"] = "same_assertion"): BindingObservation {
  return { construction, start: sentence.start, end: sentence.end,
    status: supported.length ? "bound" : "binding_required", reason: supported.length ? "Exact recognized construction and operands retained." : reason,
    statementIds: unique((supported.length ? supported : candidates).map((s) => s.id)),
    ...(supported.length ? { sourceRelation } : {}) };
}

function isComparison(text: string) {
  // A comparison task is not itself an asserted ordering/difference. An option
  // or explanation with an interrogative suffix is still inspected as a claim.
  return /(?<![\p{L}\p{N}])(?:khác nhau (?:về|ở)\s|(?:cao|thấp|dày|mỏng|lớn|nhỏ|nhiều|ít|dài|ngắn)\s+hơn\s|gấp\s+\d|so với\s)/iu.test(text);
}
const criterionTask = (text: string) => /(?:tiêu chí|triệu chứng|đặc điểm).{0,180}phân biệt|phân biệt.{0,180}(?:tiêu chí|triệu chứng|đặc điểm)/iu.test(plain(text));
const criterionAssertion = (text: string) => /(?:tiêu chí|triệu chứng).{0,120}(?:là|gồm|dựa vào|để phân biệt)|(?:dựa vào|sử dụng).{0,180}phân biệt|(?:không phải|là một).{0,20}tiêu chí/iu.test(plain(text));
function criteriaPopulation(statement: SourceClauseStatement): string | undefined {
  // The source catalog owns the closed list. Only its explicit population suffix
  // is used here; unrelated population-looking words cannot create a catalog.
  const suffix = statement.scope?.match(/\s+ở\s+(.+)\.$/iu)?.[1];
  return suffix && endTrim(suffix);
}
function scopePresent(statement: SourceClauseStatement, local: string, inherited: string) {
  const population = criteriaPopulation(statement);
  if (/(?:bất kể|không phân biệt|mọi|tất cả)\s/iu.test(`${local} ${inherited}`)) return false;
  if (!population) return false;
  const expected = compact(population), contexts = [compact(local), compact(inherited)];
  const occurrences = contexts.flatMap((context) => [...context.matchAll(new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "gu"))]
    .map((match) => context.slice(0, match.index)));
  // Matching the characters of a population inside its exclusion does not
  // establish that the question concerns that population.
  return occurrences.length > 0 && !occurrences.some((prefix) => /(?:không|chưa|ngoạitrừ|trừ)[^.!?]{0,60}$/iu.test(prefix));
}
function criterionCandidates(text: string, catalog: SourceClauseCatalog) {
  const candidates = catalog.statements.filter((s) => s.kind === "criteria");
  // A unique closed source capsule in this authorized window is a candidate,
  // not proof that an arbitrary claim is one of its members.
  return candidates.length === 1 ? candidates : related(text, candidates);
}
function comparedEntitiesPresent(statement: SourceClauseStatement, text: string) {
  const compared = statement.scope?.match(/phân biệt\s+(.+?)\s+ở\s/iu)?.[1];
  const entities = compared?.split(/\s+(?:và|với)\s+/iu);
  return entities?.length === 2 && entities.every((entity) => compact(text).includes(compact(entity)));
}
function associatedTrends(text: string, catalog: SourceClauseCatalog) {
  const authored = new Set(operands(text));
  return catalog.statements.filter((s) => {
    if (s.kind !== "trend" || !s.subject) return false;
    // A shared container alone (e.g. 'in fluid C') must not route every property
    // of that container into a different source measurement's grammar.
    const subject = operands(s.subject.split(/\s+(?:trong|ở)\s/iu)[0]);
    // Association can raise a hold; it never establishes operand equivalence.
    return subject.filter((word) => authored.has(word)).length >= Math.max(2, Math.ceil(subject.length / 2));
  });
}
function associatedUncertainty(text: string, catalog: SourceClauseCatalog) {
  const authored = new Set(operands(text));
  return catalog.statements.filter((s) => {
    if (s.kind !== "uncertainty") return false;
    const namedSubject = plain(s.text).match(/^(?:Mặc dù\s+)?(.+?)\s+(?:đã|có thể|có khả năng)\s/iu)?.[1];
    if (namedSubject && compact(text).includes(compact(namedSubject))) return true;
    const named = s.text.match(/\p{Lu}{2,}\p{L}*/gu) ?? [];
    if (named.some((name) => new RegExp(`(?<![\\p{L}\\p{N}])${name}(?![\\p{L}\\p{N}])`, "iu").test(text))) return true;
    const subject = operands(s.text);
    return subject.filter((word) => authored.has(word)).length >= Math.max(4, Math.ceil(Math.min(subject.length, 12) / 2));
  });
}

type Trend = { subject: string; direction: "tăng" | "giảm"; tail: string };
function authoredTrend(text: string): Trend | null {
  const match = endTrim(plain(text)).match(/^(.+?)\s+(tăng|giảm)(?:\s+(?:cao|thấp|lên|xuống))?(.*)$/iu);
  // The operator must be a property-change predicate, not the first word of a
  // compound verb or a causative verb taking another property as its object.
  if (!match || match[3].trim() && !/^(?:[,;]|\s+(?:khi|trong|và|đồng thời)\s)/iu.test(match[3])) return null;
  const subject = match[1].split(/[,;]|\s+thì\s+|\s+đồng thời\s+/iu).at(-1)!.trim();
  if (subject.length < 3) return null;
  return { subject, direction: match[2].toLocaleLowerCase("vi") as Trend["direction"], tail: match[3].trim() };
}
function hasSameModalProperty(trend: Trend, catalog: SourceClauseCatalog) {
  return catalog.statements.some((s) => sentences(s.text).some((part) => {
    if (!/(?:có thể|có khả năng)\s+(?:tăng|giảm)/iu.test(part.text)) return false;
    const parsed = authoredTrend(part.text.replace(/\s+(?:có thể|có khả năng)(?=\s+(?:tăng|giảm))/iu, ""));
    return parsed && compact(parsed.subject) === compact(trend.subject);
  }));
}
function sameTrend(sentence: Sentence, trend: Trend, statement: SourceClauseStatement, inherited: string) {
  if (!statement.subject || !statement.condition || !statement.direction) return false;
  const subject = compact(trend.subject), expected = compact(statement.subject);
  if (subject !== expected) return false;
  const context = compact(`${sentence.text} ${inherited}`);
  if (!context.includes(compact(statement.condition))) return false;
  if (statement.requiredContext && !context.includes(compact(statement.requiredContext))) return false;
  const inheritedCondition = compact(inherited).indexOf(compact(statement.condition));
  if (inheritedCondition >= 0 && /(?:không|chưa|bấtkể|trừkhi|cóthể)[^.!?]{0,45}$/iu.test(compact(inherited).slice(0, inheritedCondition))) return false;
  // Negation/modality changes and extra causal claims are not a simple operand
  // substitution. A condition may be after the trend, but must be exact.
  if (/(?:không|chưa|có thể|có khả năng|thường|đôi khi|trừ khi)/iu.test(plain(sentence.text))) return false;
  const tail = compact(trend.tail);
  return !tail || ["khi", "trong"].some((prefix) => tail === compact(prefix + statement.condition));
}

function inspectField(field: BindingFieldResult, question: QuizQuestionV2, catalog: SourceClauseCatalog) {
  const inherited = field.field === "question" ? "" : `${question.question}\n${question.clinicalCase ?? ""}`;
  const hasCriterionTask = criterionTask(question.question);
  for (const sentence of sentences(field.text)) {
    const text = plain(sentence.text), candidates = related(text, catalog.statements);
    if (isComparison(text)) {
      const exact = exactAssertions(sentence, catalog.statements, field.text);
      field.observations.push(observation(sentence, "comparison", exact, candidates,
        "The compared operands/property/order are not an exact source assertion; partial support for another property cannot bind this comparison."));
    }

    const trend = authoredTrend(text);
    // The admitted trend family is source-derived conditional property change.
    // Unrelated causal verbs/growth words are outside this recognizer, rather
    // than forced into a quantity comparison merely because they contain tăng.
    const trends = associatedTrends(text, catalog);
    const modalTrendSource = trend && hasSameModalProperty(trend, catalog);
    if (trend && (trends.length || modalTrendSource)) {
      const exact = exactAssertions(sentence, catalog.statements, field.text);
      const matching = trends.filter((s) => sameTrend(sentence, trend, s, inherited));
      const same = matching.filter((s) => s.direction === trend.direction);
      const opposite = matching.filter((s) => s.direction !== trend.direction);
      // An exact nonmodal opposite can be a legitimate distractor. The task/key
      // reviewer still decides responsiveness; this guard never changes keys.
      const allowOpposite = field.field === "option" && !question.correctOptionIds.includes(field.optionIndex!);
      field.observations.push(observation(sentence, "trend", exact.length ? exact : same.length ? same : allowOpposite ? opposite : [],
        related(text, trends).length ? related(text, trends) : candidates,
        "The trend changes or omits a source property/unit, condition, polarity, or qualification.",
        !exact.length && !same.length && allowOpposite && opposite.length ? "opposite_nonmodal_trend" : "same_assertion"));
    }

    const task = field.field === "question" && criterionTask(text);
    const assertion = criterionAssertion(text);
    if (task || assertion) {
      const criteria = criterionCandidates(`${text} ${question.question}`, catalog);
      const scoped = criteria.filter((s) => scopePresent(s, field.field === "question" ? field.text : text, inherited)
        && comparedEntitiesPresent(s, `${question.question} ${field.text}`));
      const open = /(?:có thể|chẳng hạn|ví dụ|một số).{0,60}(?:gồm|bao gồm|tiêu chí)/iu.test(text);
      // An explicitly open example is not an exhaustive criterion assertion.
      // A claim excluding a member still requires a closed source capsule.
      if (!open || /không phải.{0,20}tiêu chí/iu.test(text) || task) {
        const exact = exactAssertions(sentence, scoped, field.text, true);
        const membership = scoped.filter((s) => s.members?.some((member) => {
          const expected = compact(`${member.text} là một tiêu chí được nêu trong phạm vi trên.`);
          const denied = compact(`${member.text} không phải là tiêu chí được nêu trong phạm vi trên.`);
          return compact(text) === expected || field.field === "option" && !question.correctOptionIds.includes(field.optionIndex!) && compact(text) === denied;
        }));
        // The stem asks for a classification; it need not assert the answer.
        const supported = task ? scoped : exact.length ? exact : membership;
        field.observations.push(observation(sentence, "criteria", supported, criteria,
          !criteria.length ? "No recognized closed criterion capsule authorizes an exclusion/exhaustive list."
            : !scoped.length ? "The source population/condition is absent or paraphrased beyond exact binding, including inherited stem context."
              : "The proposed criterion relation is not an exact member or assertion of the scoped source list.", "scoped_criterion"));
      }
    } else if (hasCriterionTask && field.field === "explanation") {
      // Teaching a recognizable pair of members in a criterion task must retain
      // the task's population even if the author avoids the word 'criterion'.
      const criteria = criterionCandidates(question.question, catalog).filter((s) => s.members?.some((m) => compact(text).includes(compact(m.text))));
      if (criteria.length && !criteria.some((s) => scopePresent(s, text, inherited))) {
        field.observations.push(observation(sentence, "criteria", [], criteria, "Criterion teaching lost the source population; omission of criterion vocabulary does not bypass scope binding."));
      }
    }

    const uncertain = associatedUncertainty(text, catalog);
    if (uncertain.length && /(?:có thể|có khả năng|chưa|chắc chắn|đã được chứng minh|duy nhất|gây ra|gây tổn thương)/iu.test(text)) {
      // Complete capsule retention is the admitted positive. One preserved
      // 'chưa' cannot cancel an additional unqualified causal/exclusive branch.
      const exact = uncertain.filter((s) => compact(field.text).includes(compact(s.text))
        && sentences(s.text).some((part) => compact(part.text) === compact(sentence.text)));
      // This opposes an explicit evidence-status assertion, not 'possibly P'
      // versus 'not P'. Incomplete evidence cannot establish the latter.
      const oppositeEvidence = field.field === "option" && !question.correctOptionIds.includes(field.optionIndex!)
        && /đãđượcchứngminhđầyđủ/u.test(compact(text)) && !/(?:không|chưa)[^.!?]{0,20}đãđượcchứngminh/u.test(compact(text))
        ? uncertain.filter((s) => compact(s.text).includes("chưađầyđủ")) : [];
      field.observations.push(observation(sentence, "uncertainty", exact.length ? exact : oppositeEvidence, uncertain,
        "The complete possibility and evidence limitation are not retained together; a negated exclusive claim is not automatically refuted or proven.",
        !exact.length && oppositeEvidence.length ? "opposite_evidence_status" : "same_assertion"));
    }
  }
  field.status = field.observations.some((o) => o.status === "binding_required") ? "binding_required"
    : field.observations.length ? "bound" : "not_applicable";
}

export function inspectSourceClauseBindings(source: string, questions: QuizQuestionV2[]) {
  const catalog = createSourceClauseCatalog(source), fields = inventoryQuestionFields(questions);
  fields.forEach((field) => inspectField(field, questions[field.questionIndex], catalog));
  const targets: SourceClauseTarget[] = [], unresolvedFieldIds: string[] = [];
  for (const field of fields.filter((item) => item.status === "binding_required")) {
    const issues = field.observations.filter((item) => item.status === "binding_required");
    // Options/stems are indivisible. Teaching can retain unchanged sentences.
    const bySpan = new Map<string, BindingObservation[]>();
    for (const issue of issues) {
      const key = `${issue.start}:${issue.end}`;
      bySpan.set(key, [...(bySpan.get(key) ?? []), issue]);
    }
    const groups = field.field === "explanation" || field.field === "optionExplanation" ? [...bySpan.values()] : [issues];
    for (const [index, group] of groups.entries()) {
      const statementIds = unique(group.flatMap((item) => item.statementIds));
      const statements = catalog.statements.filter((s) => statementIds.includes(s.id));
      if (field.field === "clinicalCase" || !statements.length) { unresolvedFieldIds.push(field.id); continue; }
      targets.push({ id: `${field.id}-${index}`, questionIndex: field.questionIndex, field: field.field,
        ...(field.optionIndex === undefined ? {} : { optionIndex: field.optionIndex }),
        ...(groups.length > 1 || field.field === "explanation" || field.field === "optionExplanation"
          ? { span: { start: group[0].start, end: group[0].end } } : {}),
        evidenceIds: unique(statements.flatMap((s) => s.evidenceIds)), statementIds });
    }
  }
  return { revision: SOURCE_BINDING_REVISION, sourceHash: catalog.sourceHash, catalogHash: catalog.catalogHash,
    parentHash: sourceClauseDigest(questions), inventoryHash: sourceClauseDigest(fields), fields, targets,
    unresolvedFieldIds: unique(unresolvedFieldIds), requiresBinding: fields.some((f) => f.status === "binding_required"),
    coverage: "recognized-constructions-only" as const,
    // Candidate routing is not proof of question relevance, pedagogical quality,
    // full support, or a release verdict. Reinspect compiled output and review it.
    requiresCompleteReview: true as const };
}
