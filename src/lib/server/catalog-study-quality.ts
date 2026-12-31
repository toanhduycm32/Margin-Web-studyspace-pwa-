import type { Lesson, Question, Spec } from "./autonomous-study-design";
import type { Model, Role } from "./autonomous-study-provider";
import type { Evidence, StudySource } from "./autonomous-study-source";

export const qualityRoles = ["Q01", "Q02", "Q03", "Q04", "Q05"] as const;
export const qualityPromptVersion = "catalog-study-quality/1";

export type QuestionAllocation = {
  version: typeof qualityPromptVersion;
  target: number;
  pages: number;
  readableCharacters: number;
  counts: Record<Role, number>;
  clinical: "candidate" | "unsupported";
};

export function apportion(total: number, weights: number[]): number[] {
  const weight = weights.reduce((sum, value) => sum + value, 0);
  if (!weight) return weights.map(() => 0);
  const portions = weights.map(value => total * value / weight);
  const counts = portions.map(Math.floor);
  const order = portions.map((value, index) => ({ index, remainder: value - counts[index] }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  const remainder = total - counts.reduce((sum, value) => sum + value, 0);
  for (const { index } of order.slice(0, remainder)) counts[index]++;
  return counts;
}

export function questionAllocation(source: StudySource, targetKind: "quiz" | "summary"): QuestionAllocation {
  const addressed = new Map(source.sections.flatMap(section => section.anchors.map(anchor => [anchor.id, anchor] as const)));
  const readableCharacters = [...addressed.values()].reduce((sum, anchor) => sum + anchor.text.length, 0);
  // Section headings are a routing hint only. The author determines whether the actual material supports a case.
  const clinical = source.clinicalCandidate ?? source.sections.some(section => /lâm sàng|chẩn đoán|điều trị|clinical|diagnos/i.test(section.title));
  const target = targetKind === "quiz" ? Math.max(200, Math.min(400, 200 + 5 * Math.round(
    20 * Math.min(source.pages / 222, readableCharacters / 100_000),
  ))) : 0;
  const counts = apportion(target, clinical ? [30, 15, 10, 25, 20] : [45, 30, 25, 0, 0]);
  return { version: qualityPromptVersion, target, pages: source.pages, readableCharacters,
    counts: { Q01: counts[0], Q02: counts[1], Q03: counts[2], Q04: counts[3], Q05: counts[4] },
    clinical: clinical ? "candidate" : "unsupported" };
}

export function questionIds(role: Role, count: number) {
  return Array.from({ length: count }, (_, index) => `${role}-${String(index + 1).padStart(3, "0")}`);
}

export const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const present = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const exact = (value: string) => value.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("vi");

function completedObjectPrefix(content: string, field: "items" | "decisions") {
  const text = content.replace(/^\s*(?:\x60{3}(?:json)?\s*)?/i, "");
  if (!text.startsWith("{")) return null;
  let depth = 0;
  for (const token of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\]]/g)) {
    const raw = token[0];
    if (raw === "{" || raw === "[") depth++;
    else if (raw === "}" || raw === "]") depth--;
    else if (depth === 1 && raw === JSON.stringify(field)) {
      const position = token.index! + raw.length;
      const opener = /^\s*:\s*\[/.exec(text.slice(position));
      if (!opener) continue;
      try { JSON.parse(text.slice(0, token.index) + '"_marker":null}'); }
      catch { return null; }
      return {text,offset:position+opener[0].length};
    }
  }
  return null;
}

function unfinishedRowId(row:string) {
  const tokens=row.match(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\]:]/g)??[];
  let depth=0;
  for(const [index,token] of tokens.entries()){
    if(token==="{"||token==="[")depth++;
    else if(token==="}"||token==="]")depth--;
    else if(depth===1&&token==='"id"'&&tokens[index+1]===":"&&tokens[index+2]?.startsWith('"')){
      try{return JSON.parse(tokens[index+2]) as string;}catch{return undefined;}
    }
  }
}

export function completePrefixRows(content: string, field: "items" | "decisions", strict = false, tail?:{id?:string}) {
  const opening = strict ? null : new RegExp('^\\s*(?:\\x60{3}(?:json)?\\s*)?\\{\\s*"' + field + '"\\s*:\\s*\\[').exec(content);
  const prefix = opening ? {text:content,offset:opening[0].length} : strict ? completedObjectPrefix(content,field) : null;
  if (!prefix) return [];
  const results: unknown[] = [];
  let depth = 0, start = -1, quoted = false, escape = false;
  let needsSeparator = false;
  for (let index = prefix.offset; index < prefix.text.length; index++) {
    const char = prefix.text[index];
    if (strict && depth === 0) {
      if (/\s/.test(char)) continue;
      if (needsSeparator && char === ",") { needsSeparator = false; continue; }
      if (needsSeparator || char !== "{") break;
    }
    if (quoted) {
      if (escape) escape = false;
      else if (char === "\\") escape = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"' && start >= 0) quoted = true;
    else if (char === "{") {
      if (depth === 0) start = index;
      depth++;
    } else if (char === "}" && depth > 0) {
      if (--depth > 0) continue;
      try { results.push(JSON.parse(prefix.text.slice(start,index+1))); }
      catch { break; }
      start = -1;
      needsSeparator = true;
    } else if (depth === 0 && !/[\s,]/.test(char)) {
      break;
    }
  }
  if(tail&&start>=0)tail.id=unfinishedRowId(prefix.text.slice(start));
  return results;
}

function citations(value: unknown, allowed: Set<string>): string[] | null {
  const ids = array(value);
  if (!ids.length || ids.some(id => typeof id !== "string" || !allowed.has(id))) return null;
  return [...new Set(ids as string[])];
}

export function sourceLessons(value: unknown, allowed: Set<string>): Lesson[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const items: Lesson[] = [];
  for (const raw of value) {
    const row = asRecord(raw);
    const sources = citations(row.sources, allowed);
    if (!sources || !present(row.text)) return null;
    items.push({ text: row.text.trim(), sources });
  }
  return items;
}

export type AuthorResult = { id: string; question?: Question; problem?: string; reason?: string; raw?: unknown };

function recordIdentity(value: unknown): unknown {
  if(Array.isArray(value))return value.map(recordIdentity);
  if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b))
    .map(([key,item])=>[key,recordIdentity(item)]));
  return value;
}

function preservesMechanicalFields(prior:unknown, question:Question, allowed:Set<string>) {
  const old=asRecord(prior);
  for(const field of ["stem","explanation","complexity"] as const){
    if(present(old[field])&&old[field].trim()!==question[field])return false;
  }
  if(!Array.isArray(old.options))return true;
  if(old.options.length>4)return false;
  return question.options.every((option,index)=>{
    const before=asRecord((old.options as unknown[])[index]);
    const cited=array(before.sources).filter((id):id is string=>typeof id==="string");
    return (!present(before.text)||before.text.trim()===option.text)&&
      (!present(before.rationale)||before.rationale.trim()===option.rationale)&&
      (typeof before.correct!=="boolean"||before.correct===option.correct)&&
      cited.every(id=>option.sources.includes(id))&&
      (!cited.length||!array(before.sources).every(id=>typeof id==="string"&&allowed.has(id))||
        JSON.stringify([...new Set(cited)])===JSON.stringify(option.sources));
  });
}

export function authorResults(spec: Spec, evidence: Evidence[], result: Record<string, unknown>,
  sourceGroups?: ReadonlyMap<string,string>): AuthorResult[] {
  const allowed = new Set(evidence.map(row => row.id));
  const submitted = [...array(result.items).map(item => ({item,insufficient:false})),
    ...array(result.insufficient).map(item => ({item,insufficient:true}))];
  const byId = new Map<string, {record:Record<string, unknown>;insufficient:boolean}[]>();
  for (const {item,insufficient} of submitted) {
    const record = asRecord(item);
    if (typeof record.id !== "string") continue;
    const rows = byId.get(record.id) ?? [];
    rows.push({record,insufficient});
    byId.set(record.id, rows);
  }
  const role = spec.quality?.role ?? spec.phase as Role;
  return (spec.quality?.ids ?? []).map(id => {
    let rows = byId.get(id) ?? [];
    let cleanup: string | undefined;
    if(spec.mechanical&&rows.length>1){
      const filled=rows.filter(row=>Object.keys(row.record).length>1);
      if(filled.length){
        const distinct=new Map(filled.map(row=>[JSON.stringify(recordIdentity(row)),row]));
        if(distinct.size>1)return {id,problem:"conflicting-id"};
        cleanup=filled.length===rows.length?"identical-rows":"empty-siblings";
        rows=[...distinct.values()];
      }
    }
    const row = rows[0]?.record;
    const problem = (problem: string): AuthorResult => ({ id, problem, ...(row ? { raw: row } : {}) });
    if (rows.length !== 1) return problem(rows.length ? "duplicate-id" : "missing-id");
    if (spec.strictOutput && rows[0].insufficient !== (row.insufficient !== undefined))
      return problem("insufficiency-contract");
    if (spec.strictOutput && row.insufficient !== undefined) {
      const claim = asRecord(row.insufficient);
      if (!present(claim.missing) || !present(claim.scope) || !Array.isArray(claim.sources) ||
          claim.sources.some(ref => typeof ref !== "string" || !allowed.has(ref)))
        return problem("insufficiency-contract");
      return {id,problem:"insufficient-source",reason:claim.missing,raw:row};
    }
    if (present(row.insufficient)) return { id, problem: "insufficient-source", reason: row.insufficient, raw: row };
    if (!present(row.stem) || !present(row.explanation) || !present(row.complexity)) return problem("missing-question-fields");
    if (!Array.isArray(row.options) || row.options.length !== 4) return problem("four-options-required");
    const options: Question["options"] = [];
    for (const [index, rawOption] of row.options.entries()) {
      const option = asRecord(rawOption);
      const sources = citations(option.sources, allowed);
      if (!sources) return problem("invalid-option-source");
      if (!present(option.text) || !present(option.rationale) || typeof option.correct !== "boolean")
        return problem("missing-option-fields");
      options.push({ id: `${id}-O${index + 1}`, text: option.text.trim(), rationale: option.rationale.trim(),
        correct: option.correct, sources });
    }
    const correct = options.filter(option => option.correct).length;
    if (correct !== 2 && correct !== 3) return problem("two-or-three-keys-required");
    if (new Set(options.map(option => exact(option.text))).size !== 4) return problem("exact-option-duplicate");
    const cited = [...new Set(options.flatMap(option => option.sources))];
    if (!spec.mechanical && sourceGroups && new Set(cited.map(id => sourceGroups.get(id)).filter(Boolean)).size < 2)
      return problem("cross-group-evidence-required");
    const question:Question={ id, role, author: spec.model!, stem: row.stem.trim(), format: "select_all",
      count: null, options, explanation: row.explanation.trim(), complexity: row.complexity.trim(),
      evidence: cited };
    if(spec.mechanical&&spec.quality?.kind==="repair"&&
      !preservesMechanicalFields(spec.quality.issues?.[id]?.prior,question,allowed))return problem("repair-changed-valid-fields");
    return {id,raw:row,question,reason:cleanup};
  });
}

export function exactQuestionSignature(question: Question) {
  return JSON.stringify([exact(question.stem), question.options.map(option => exact(option.text)).sort()]);
}

export type QualityDecision = { id: string; status: "pass" | "repair" | "unverified"; reason?: string; sources?: string[] };

export function reviewResults(questions: Question[], response: Record<string, unknown>, evidence: Evidence[],
  revisions?: Record<string, number>): QualityDecision[] {
  const allowed = new Set(evidence.map(row => row.id));
  const rows = array(response.decisions).map(asRecord);
  return questions.map(question => {
    const found = rows.filter(row => row.id === question.id);
    const row = found[0];
    if (found.length !== 1) return { id: question.id, status: "unverified", reason: found.length ? "review-duplicate-id" : "review-missing-id" };
    if (revisions && row.revision !== undefined && row.revision !== revisions[question.id])
      return {id:question.id,status:"unverified",reason:"review-contract"};
    if (row.status === "pass") return { id: question.id, status: "pass" };
    const sources = citations(row.sources, allowed);
    if (row.status === "repair" && present(row.reason) && sources)
      return { id: question.id, status: "repair", reason: row.reason, sources };
    return { id: question.id, status: "unverified", reason: present(row.reason) ? row.reason : "review-contract" };
  });
}

export const qualityRouting: Record<"organize" | "group" | "integrate" | "summary" | Role, Model> = {
  organize: "glm", group: "qwen", integrate: "glm", summary: "qwen",
  Q01: "nemotron", Q02: "qwen", Q03: "glm", Q04: "qwen", Q05: "glm",
};
