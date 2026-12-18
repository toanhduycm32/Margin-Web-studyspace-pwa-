import type { EvidenceReference, QuizQuestionV2 } from "../shared/types";
import { validateQuestionSize } from "../shared/quiz";

type Need = {
  topic: "endodontics" | "periodontics" | "caries" | "measurement";
  task: "diagnosis" | "mechanism";
  population: "adult" | "child" | "general";
  level: "undergraduate";
  format: "single_best" | "select_all";
};

type Pattern = "discriminating-test" | "controlled-comparison";
type Example = {
  question: string;
  options: string[];
  key: number[];
  // Curriculum-independent, fully owned example with explicit fictional premises.
  candidates: { label: string; observations: string[] }[];
  given: string[];
  pattern: Pattern;
};

export type ExamEntry = {
  id: string;
  title: string;
  url: string;
  version: string;
  checked: string;
  topic: Need["topic"] | "general-dentistry";
  task: Need["task"];
  population: Need["population"];
  level: Need["level"] | "licensure";
  format: Need["format"];
  permission: "metadata" | "design" | "adapt" | "revoked";
  rights: string;
  example?: Example;
};

export type ExamReceipt = Pick<ExamEntry, "id" | "title" | "url" | "version" | "checked" | "permission" | "rights"> & {
  score: number;
  disposition: "locator" | "inspected" | "design" | "adaptable" | "rejected";
  reason: string;
};

const catalog: readonly ExamEntry[] = [
  { id: "ndeb-acj-2024-14", title: "NDEB ACJ Sample Questions and Answers",
    url: "https://ndeb-bned.ca/wp-content/uploads/2025/04/ACJ-SAMPLE-QUESTIONS-AND-ANSWERS-2024.pdf#page=14",
    version: "2024-10", checked: "2026-12-18", topic: "endodontics", task: "diagnosis",
    population: "general", level: "licensure", format: "single_best", permission: "metadata",
    rights: "NDEB notice p.1. Locator only. No reproduction or editing." },
  { id: "jcnde-practice", title: "JCNDE INBDE practice questions",
    url: "https://jcnde.ada.org/inbde/inbde-prepare", version: "2026-12-18", checked: "2026-12-18",
    topic: "general-dentistry", task: "diagnosis", population: "general", level: "licensure",
    format: "single_best", permission: "metadata", rights: "Written permission required for reproduction." },
];

// A controlled collection of original, fictional exercises. Only the structural
// distinction may reach the author. Never present this as a clinical reference.
export const comparisonExample: ExamEntry = {
  id: "margin-controlled-comparison-v1", title: "Margin · Bài tập đối chiếu điều kiện",
  url: "/exam-methods.md#comparison", version: "2026-12-18", checked: "2026-12-18",
  topic: "measurement", task: "mechanism", population: "general", level: "undergraduate",
  format: "single_best", permission: "adapt", rights: "Original Margin synthetic exercise. Design and adaptation permitted.",
  example: {
    question: "Mô hình nào tương thích với cả hai quan sát trên hộp kín giả định?",
    options: ["Mô hình Cam", "Mô hình Lam", "Mô hình Tím"], key: [1],
    candidates: [
      { label: "Mô hình Cam", observations: ["M", "P"] },
      { label: "Mô hình Lam", observations: ["M", "N"] },
      { label: "Mô hình Tím", observations: ["N", "P"] },
    ], given: ["M", "N"], pattern: "controlled-comparison",
  },
};

const diagnosisExample: ExamEntry = {
  ...comparisonExample, id: "margin-discrimination-v1", title: "Margin · Bài tập phân biệt giả định",
  url: "/exam-methods.md#discrimination", topic: "endodontics", task: "diagnosis", permission: "design",
  rights: "Original Margin synthetic exercise. Design study only.",
  example: {
    question: "Trong phép thử hư cấu, trạng thái nào giải thích được cả dấu chung và dấu phân biệt?",
    options: ["Trạng thái H", "Trạng thái K", "Trạng thái L"], key: [2],
    candidates: [
      { label: "Trạng thái H", observations: ["S"] },
      { label: "Trạng thái K", observations: ["T"] },
      { label: "Trạng thái L", observations: ["S", "T"] },
    ], given: ["S", "T"], pattern: "discriminating-test",
  },
};

const guidance: Record<Pattern, string> = {
  "discriminating-test": "Đặt hai giả thuyết cùng trục cạnh nhau. Giữ một dấu chung và một dấu phân biệt có trong bài. Hỏi kết luận có căn cứ khi đổi đúng một dữ kiện. Xét ngoại lệ làm mất giá trị phân biệt.",
  "controlled-comparison": "Đặt hai cơ chế cạnh nhau. Giữ cố định một điều kiện và thay đổi một đại lượng. Một nhiễu nên dựa vào việc đổi nhầm điều kiện được giữ cố định.",
};

export function examNeed(text: string): Need | undefined {
  const s = text.normalize("NFC").toLowerCase().replaceAll("tuỷ", "tủy");
  const topic = /bệnh lý tủy|tủy răng|viêm tủy|nội nha|chóp răng|endodont/iu.test(s) ? "endodontics" :
    /viêm lợi|nha chu|viêm quanh răng/u.test(s) ? "periodontics" :
    /sâu răng/u.test(s) ? "caries" : /áp suất|thể tích|điều kiện đo/u.test(s) ? "measurement" : undefined;
  if (!topic) return;
  const population = /trẻ em|răng sữa/u.test(s) ? "child" : /người lớn|trưởng thành/u.test(s) ? "adult" : "general";
  return { topic, population, task: topic === "measurement" ? "mechanism" : "diagnosis",
    level: "undergraduate", format: "single_best" };
}

function solveExample({ given, candidates, options }: Omit<Example, "key">) {
  if (!given.length || options.length < 2 || new Set(options).size !== options.length ||
      candidates.length !== options.length || !options.every(label => candidates.some(row => row.label === label))) return [];
  return candidates.filter(row => given.every(fact => row.observations.includes(fact)))
    .map(row => options.indexOf(row.label)).sort((a, b) => a - b);
}

function trustedLocator(url: string) {
  if (url === "/exam-methods.md#comparison" || url === "/exam-methods.md#discrimination") return true;
  return catalog.some(row => row.url === url);
}

// This index is server-owned and local. It performs no external fetch at runtime.
export function searchExamIndex(need: Need, entries: readonly ExamEntry[] | undefined) {
  const receipts: ExamReceipt[] = [];
  let selected: ExamEntry | undefined;
  for (const entry of entries ?? []) {
    if (!trustedLocator(entry.url) || ![entry.id, entry.title, entry.version, entry.checked, entry.rights]
      .every(value => typeof value === "string" && value.length > 0 && value.length <= 300)) continue;
    const { id, title, url, version, checked, permission, rights } = entry;
    const exact = entry.topic === need.topic;
    if (!exact && !(entry.topic === "general-dentistry" && need.topic !== "measurement")) continue;
    const matches = entry.task === need.task && entry.format === need.format &&
      (entry.population === "general" || entry.population === need.population);
    const level = entry.level === need.level;
    const score = Number(exact) * 4 + Number(matches) * 2 + Number(level);
    const receipt: ExamReceipt = { id, title, url, version, checked, permission, rights, score,
      disposition: "rejected", reason: "incompatible scope" };
    receipts.push(receipt);
    if (permission === "revoked") { receipt.reason = "permission revoked"; continue; }
    if (!matches) continue;
    if (permission === "metadata" || catalog.some(row => row.url === url)) {
      receipt.disposition = "locator";
      receipt.reason = "metadata only";
      continue;
    }
    if (!exact || !level || !entry.example || !rights.trim() || !["design", "adapt"].includes(permission)) continue;
    const { key, ...blind } = entry.example;
    if (!blind.question || blind.question.length > 500 || !Array.isArray(key) ||
        !Array.isArray(blind.options) || blind.options.length > 8 ||
        !blind.options.every(opt => typeof opt === "string" && opt.length > 0 && opt.length <= 200) ||
        !Array.isArray(blind.given) || !Array.isArray(blind.candidates) ||
        !blind.candidates.every(row => row && Array.isArray(row.observations))) continue;
    const solution = solveExample(blind);
    receipt.disposition = "inspected";
    receipt.reason = "independent solution disagrees or is ambiguous";
    if (solution.length !== 1 || key.length !== 1 || solution[0] !== key[0]) continue;
    if (!Object.hasOwn(guidance, blind.pattern)) continue;
    receipt.disposition = permission === "adapt" ? "adaptable" : "design";
    receipt.reason = blind.pattern;
    selected ??= entry;
  }
  const outcome = !entries ? "unavailable" as const : selected ? "design" as const :
    receipts.some(r => r.permission === "revoked") ? "revoked" as const :
    receipts.some(r => r.disposition === "locator") ? "locator" as const : "no-match" as const;
  return { receipts: receipts.sort((a, b) => b.score - a.score), selected, outcome };
}

const index = [...catalog, comparisonExample, diagnosisExample];
const publicResults = new Map<string, ReturnType<typeof searchExamIndex>>();
export function discoverExam(text: string, scope = "standalone") {
  const need = examNeed(text);
  if (!need) return;
  // A rights/catalog change starts a new search even within the same process.
  const key = JSON.stringify([scope, need, index.map(({ id, version, checked, permission }) => [id, version, checked, permission])]);
  const cached = publicResults.get(key);
  const result = cached ?? searchExamIndex(need, index);
  if (!cached) {
    if (publicResults.size >= 512) publicResults.delete(publicResults.keys().next().value!);
    publicResults.set(key, result);
  }
  const pattern = result.selected?.example?.pattern;
  return { ...result, need, reused: !!cached, instruction: pattern ?
    "Mẫu thiết kế giả định, chỉ gợi ý cách hỏi. Viết tình huống mới từ bằng chứng PDF. " + guidance[pattern] : "" };
}

function nearCopy(source: string, item: string) {
  const words = (s: string) => s.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const original = words(source);
  const visible = words(item).join(" ");
  return original.some((_, i) => i + 6 <= original.length && visible.includes(original.slice(i, i + 6).join(" ")));
}

export function creditExamDesign(item: QuizQuestionV2, entry: ExamEntry): QuizQuestionV2 | undefined {
  if (!entry.example || !["adapt", "design"].includes(entry.permission)) return item;
  const current = index.find(row => row.id === entry.id);
  if (!current || JSON.stringify(current) !== JSON.stringify(entry)) return;
  const visible = [item.clinicalCase, item.question, ...item.options, item.explanation, ...item.optionExplanations]
    .join(" ").normalize("NFC").toLowerCase().replace(/\s+/gu, " ");
  if (nearCopy(entry.example.question, visible) ||
      entry.example.options.some(option => visible.includes(option.toLowerCase()))) return;
  const scope = examNeed([item.sourceExcerpt, item.assessmentObjective, item.question].join(" "));
  if (item.responseType !== entry.format || scope?.topic !== entry.topic ||
      item.assessmentMethodSources?.some(ref => ref.url === entry.url)) return item;
  const reference: EvidenceReference = { kind: "assessment_pattern", title: entry.title, year: entry.version.slice(0, 4),
    url: entry.url, reviewedAt: entry.checked, license: entry.rights };
  const revised = { ...item, assessmentMethodSources: [...(item.assessmentMethodSources ?? []), reference] };
  try { validateQuestionSize(revised); } catch { return; }
  return revised;
}
