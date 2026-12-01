import { citationSourceSpans, sourceEvidence } from "./source-evidence";

export type KnowledgeCue = { page: number; kind: "definition" | "classification" | "relation" | "condition" | "clinical";
  excerpt: string };
export type DocumentUnderstandingChunk = { schema: 1; cues: KnowledgeCue[]; clinicalOpportunity: boolean };

const patterns: Array<{ kind: KnowledgeCue["kind"]; match: RegExp; weight: number }> = [
  { kind: "condition", match: /\b(?:khi|nếu|trừ khi|chỉ khi|ngoại trừ|tùy theo|phụ thuộc|unless|except|if|when)\b/iu, weight: 5 },
  { kind: "classification", match: /(?:phân loại|chia thành|gồm|bao gồm|có \d+ loại|types of|classified into)/iu, weight: 4 },
  { kind: "relation", match: /(?:do |vì |dẫn đến|gây ra|liên quan|khác với|so với|tác dụng|chức năng|cơ chế|causes?|leads to|compared with)/iu, weight: 3 },
  { kind: "clinical", match: /(?:chẩn đoán|triệu chứng|điều trị|chỉ định|chống chỉ định|tiên lượng|diagnos|symptom|treatment|indication)/iu, weight: 3 },
  { kind: "definition", match: /(?: là |được gọi là|được định nghĩa|được tính từ|refers to|is defined as)/iu, weight: 2 },
];

// This is a located source inventory, not an independent medical claim. The
// model must still inspect the original passage before choosing an answer.
export function prepareDocumentUnderstanding(source: string): DocumentUnderstandingChunk {
  const anchors = sourceEvidence(source).anchors.filter((anchor) => !anchor.marker && anchor.page);
  const spans = citationSourceSpans(source, anchors);
  const seen = new Set<string>();
  const candidates = spans.flatMap((span, index) => {
    const excerpt = span.text.trim();
    if (span.truncated || excerpt.length < 35 || excerpt.length > 550 ||
        /^(?:Hình|Mục tiêu|Tài liệu tham khảo|Câu hỏi tự lượng giá)/iu.test(excerpt)) return [];
    const key = excerpt.toLocaleLowerCase("vi").replace(/\s+/gu, " ");
    if (seen.has(key)) return [];
    seen.add(key);
    const matches = patterns.filter((pattern) => pattern.match.test(excerpt));
    if (!matches.length) return [];
    const best = matches.sort((a, b) => b.weight - a.weight)[0];
    return [{ cue: { page: span.page!, kind: best.kind, excerpt } satisfies KnowledgeCue,
      score: best.weight + Math.min(2, matches.length - 1), position: index }];
  });
  const cues: KnowledgeCue[] = [];
  for (let third = 0; third < 3; third++) {
    cues.push(...candidates.filter((candidate) => Math.floor(candidate.position * 3 / Math.max(1, spans.length)) === third)
      .sort((a, b) => b.score - a.score || a.position - b.position).slice(0, 4).map((candidate) => candidate.cue));
  }
  cues.sort((a, b) => a.page - b.page || source.indexOf(a.excerpt) - source.indexOf(b.excerpt));
  return { schema: 1, cues, clinicalOpportunity: cues.some((cue) => cue.kind === "clinical") };
}

export function understandingPrompt(understanding?: DocumentUnderstandingChunk): string {
  if (!understanding?.cues.length) return "";
  return `Chỉ mục hiểu tài liệu tạm thời (các đoạn nguyên văn có trang, chỉ giúp chọn mục tiêu; PDF đầy đủ bên dưới vẫn là nguồn quyết định):\n${understanding.cues.map((cue) =>
    `- Trang ${cue.page}, ${cue.kind}: ${cue.excerpt}`).join("\n")}\nKiểm tra điều kiện và ngoại lệ trong PDF trước khi viết. Chỉ mục có thể bỏ sót kiến thức quan trọng.`;
}
