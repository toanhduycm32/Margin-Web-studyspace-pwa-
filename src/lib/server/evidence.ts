import type { StudyDomain } from "@/lib/shared/study-rules";

export type EvidenceSource = { title: string; year: string; url: string; abstract: string;
  kind?: "curated_guideline_note" | "research_abstract"; reviewedAt?: string };

const mohPdf = "https://storage-vnportal.vnpt.vn/cbg-ubnd/sitefolders/syt/uploads/tai-lieu-chuyen-mon/2016_09/huong-dan-chan-doan-dieu-tri-mot-so-benh-ve-rang-ham-mat.pdf";
// Narrow, manually checked notes; neither full guidelines nor a live currency check.
// Vietnamese government clinical guidance is prioritized over research abstracts.
export function curatedEvidence(source: string, domain: StudyDomain, title = ""): EvidenceSource[] {
  if (domain !== "dental") return [];
  if (isFoundationalTitle(title) && !titleTopic(title, domain)) return [];
  const text = source.normalize("NFC").toLocaleLowerCase("vi");
  const result: EvidenceSource[] = [];
  const note = (title: string, page: number, abstract: string) => result.push({ title: `Bộ Y tế — ${title} (3108/QĐ-BYT)`,
    year: "2015", url: `${mohPdf}#page=${page}`, abstract,
    kind: "curated_guideline_note", reviewedAt: "2026-11-27" });
  if (/viêm lợi|gingivitis|mảng bám/.test(text)) note("Viêm lợi liên quan đến mảng bám răng", 28,
    "Ghi chú đối chiếu mục 6, trang in 27–28: phạm vi là viêm lợi liên quan mảng bám. Tổn thương ở mô lợi; các đặc điểm được nêu gồm không mất bám dính quanh răng và không có hình ảnh tiêu xương ổ răng. Không áp dụng ghi chú này cho mọi dạng bệnh lợi hoặc thay thế toàn bộ tiêu chuẩn chẩn đoán.");
  if (/viêm tủy|pulpitis/.test(text)) note("Viêm tủy răng", 48,
    "Ghi chú đối chiếu mục 11, trang in 47–49: chẩn đoán phân biệt viêm tủy có hồi phục, viêm tủy không hồi phục và các bệnh liên quan dựa trên dấu hiệu lâm sàng cùng cận lâm sàng. Viêm tủy có hồi phục có thể không có triệu chứng. Không suy chẩn đoán xác định chỉ từ một biểu hiện đau.");
  if (/viêm tủy|bệnh lý tủy|điều trị tủy|pulpitis|pulp therapy|răng vĩnh viễn non|chưa đóng kín chóp/.test(`${title.normalize("NFC").toLocaleLowerCase("vi")} ${text}`)) result.push({
    title: "AAPD — Pulp Therapy for Primary and Immature Permanent Teeth", year: "2026",
    url: "https://www.aapd.org/globalassets/media/policies_guidelines/bp_pulptherapy-26.pdf#page=2",
    abstract: "Ghi chú mục chẩn đoán, trang PDF 1–2: phối hợp bệnh sử, khám và thử nghiệm phù hợp. Thử cảm giác tủy không tự xác định đầy đủ mức viêm hay khả năng lành; cần giữ loại răng, tình trạng tủy và sự phát triển chân răng. Nếu giáo trình dùng mô tả khác, ghi rõ đang học theo giáo trình và giới hạn đối chiếu; không đổi ngầm khóa thành khuyến cáo hiện hành. Ghi chú này không đủ để quyết định điều trị hay suy liều thuốc.",
    kind: "curated_guideline_note", reviewedAt: "2026-11-28",
  });
  if (/kháng sinh|antibiotic/.test(text)) result.push({
    title: "American Dental Association — Antibiotic Stewardship", year: "2026",
    url: "https://www.ada.org/resources/ada-library/oral-health-topics/antibiotic-stewardship",
    abstract: "Ghi chú đối chiếu phần Key Points và khuyến nghị năm 2026: chỉ định kháng sinh cần xét bối cảnh, nguy cơ, hướng dẫn quốc gia và địa phương; điều trị nha khoa giải quyết nguyên nhân giữ vai trò chính. Không diễn giải ghi chú ngắn này thành quy tắc dùng thuốc cho mọi tình huống hoặc suy liều điều trị.",
    kind: "curated_guideline_note", reviewedAt: "2026-11-27",
  });
  return result;
}

// Only these public, broad topic strings leave the server. Never put PDF text, a patient
// vignette, a document title, or user data in the external search URL.
const topics: Array<{ match: RegExp; titleMatch?: RegExp; query: string; domain: StudyDomain }> = [
  { match: /(?<![\p{L}\p{N}_])(?:pulpitis|viêm tủy|bệnh lý tủy)(?![\p{L}\p{N}_])/iu,
    titleMatch: /pulpitis|viêm tủy|bệnh lý tủy|nội nha|endodont/iu, query: "irreversible pulpitis", domain: "dental" },
  { match: /(?<![\p{L}\p{N}_])(?:caries|sâu răng)(?![\p{L}\p{N}_])/iu, query: "dental caries", domain: "dental" },
  { match: /(?<![\p{L}\p{N}_])(?:periodontal disease|periodontitis|viêm nha chu|viêm quanh răng|viêm lợi)(?![\p{L}\p{N}_])/iu,
    titleMatch: /periodont|nha chu|viêm quanh răng|viêm lợi/iu, query: "periodontal disease", domain: "dental" },
  { match: /(?<![\p{L}\p{N}_])(?:antibiotic\w*|kháng sinh)(?![\p{L}\p{N}_])/iu, query: "dental antibiotic prescribing", domain: "dental" },
  { match: /(?<![\p{L}\p{N}_])(?:iron deficiency|thiếu máu thiếu sắt)(?![\p{L}\p{N}_])/iu, query: "iron deficiency anemia", domain: "medical" },
  { match: /(?<![\p{L}\p{N}_])(?:hypertension|tăng huyết áp)(?![\p{L}\p{N}_])/iu, query: "hypertension management", domain: "medical" },
  { match: /(?<![\p{L}\p{N}_])(?:diabetes|đái tháo đường)(?![\p{L}\p{N}_])/iu, query: "diabetes mellitus management", domain: "medical" },
  { match: /(?<![\p{L}\p{N}_])(?:asthma|hen phế quản)(?![\p{L}\p{N}_])/iu, query: "asthma management", domain: "medical" },
  { match: /răng sữa|răng trẻ em|pediatric dentistry/iu, query: "pediatric dental care", domain: "dental" },
  { match: /implant|cấy ghép nha khoa/iu, query: "dental implant maintenance", domain: "dental" },
  { match: /chấn thương răng|gãy răng|dental trauma/iu, query: "dental trauma management", domain: "dental" },
  { match: /ung thư miệng|oral cancer/iu, query: "oral cancer diagnosis", domain: "dental" },
  { match: /chỉnh nha|nắn chỉnh răng|orthodont/iu, query: "orthodontic diagnosis", domain: "dental" },
  { match: /phục hình|prosthodont/iu, query: "prosthodontic treatment planning", domain: "dental" },
  { match: /khô miệng|xerostomia/iu, query: "xerostomia assessment", domain: "dental" },
  { match: /nhiễm khuẩn huyết|sepsis/iu, query: "sepsis diagnosis", domain: "medical" },
  { match: /đột quỵ|stroke/iu, query: "stroke diagnosis", domain: "medical" },
  { match: /suy tim|heart failure/iu, query: "heart failure diagnosis", domain: "medical" },
  { match: /viêm phổi|pneumonia/iu, query: "pneumonia diagnosis", domain: "medical" },
  { match: /thai kỳ|pregnancy/iu, query: "pregnancy clinical assessment", domain: "medical" },
  { match: /kiểm soát nhiễm|tiệt khuẩn|infection control/iu, query: "dental infection control", domain: "dental" },
];

function titleTopic(title: string, domain: StudyDomain) {
  if (isFoundationalTitle(title) && !/viêm|bệnh lý|điều trị|chẩn đoán|disease|itis|treatment|diagnosis/iu.test(title.normalize("NFC"))) return undefined;
  return topics.find((topic) => topic.domain === domain && (topic.titleMatch || topic.match).test(title.normalize("NFC")));
}

function isFoundationalTitle(title: string): boolean {
  return /răng và bộ răng|giải phẫu|sinh lý|mô học|phôi thai|anatomy|physiology|histology|embryology/iu.test(title.normalize("NFC"));
}

export function publicEvidenceQuery(source: string, domain: StudyDomain, title = ""): string | null {
  const selected = titleTopic(title, domain);
  if (selected) return selected.query;
  // A foundational lesson can mention disease only to contrast normal anatomy.
  // Its incidental vocabulary must not select a clinical treatment search.
  if (isFoundationalTitle(title)) return null;
  return topics.find((topic) => topic.domain === domain && topic.match.test(source.normalize("NFC")))?.query || null;
}

// Only public results keyed by a fixed public topic are shared. No user text,
// document identifiers, authentication or patient information enters this cache.
const publicResearch = new Map<string, { expires: number; result: Promise<EvidenceSource[]> }>();
export function clearPublicEvidenceCache(): void { publicResearch.clear(); }
async function searchPublicEvidence(topic: string): Promise<EvidenceSource[]> {
  const url = new URL("https://www.ebi.ac.uk/europepmc/webservices/rest/search");
  url.searchParams.set("query", `(${topic}) AND (PUB_TYPE:"practice guideline" OR PUB_TYPE:"systematic review" OR PUB_TYPE:"guideline")`);
  url.searchParams.set("format", "json");
  url.searchParams.set("resultType", "core");
  url.searchParams.set("pageSize", "3");
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (!response.ok) return [];
    const data = await response.json() as { resultList?: { result?: Array<Record<string, unknown>> } };
    const research: EvidenceSource[] = (data.resultList?.result || []).filter((item) => item.source === "MED" &&
      typeof item.id === "string" && /^\d+$/.test(item.id) &&
      typeof item.title === "string" && typeof item.abstractText === "string" &&
      item.abstractText.length > 200).slice(0, 2).map((item) => ({
      title: String(item.title).slice(0, 250), year: String(item.pubYear || "").slice(0, 4),
      url: `https://europepmc.org/article/MED/${item.id}`,
      abstract: String(item.abstractText).replace(/<[^>]*>/g, " ").slice(0, 2000),
      kind: "research_abstract",
    }));
    return research;
  } catch { return []; }
}

export async function retrieveEvidence(source: string, domain: StudyDomain, title = ""): Promise<EvidenceSource[]> {
  const curated = curatedEvidence(source, domain, title);
  const topic = publicEvidenceQuery(source, domain, title);
  if (!topic) return curated;
  let cached = publicResearch.get(topic);
  if (!cached || cached.expires < Date.now()) {
    if (publicResearch.size >= 48) publicResearch.delete(publicResearch.keys().next().value!);
    cached = { expires: Date.now() + 30 * 60_000, result: searchPublicEvidence(topic) };
    publicResearch.set(topic, cached);
  }
  return [...curated, ...await cached.result];
}

export function evidencePrompt(sources: EvidenceSource[]): string {
  if (!sources.length) return "No external research was retrieved. Do not imply that an external check occurred.";
  return `Nguồn ngoài để đối chiếu, tách biệt với PDF học tập và nguồn nghiên cứu cách ra đề. Ưu tiên ghi chú Bộ Y tế cho bối cảnh Việt Nam, sau đó hướng dẫn quốc tế và nghiên cứu. Ghi chú đã tuyển chọn chỉ phản ánh phạm vi và năm được ghi, không phải toàn văn hoặc xác nhận còn mới nhất. Tóm lược nghiên cứu không thay thế khuyến cáo thực hành. Chỉ nêu mâu thuẫn hoặc bổ sung có căn cứ trực tiếp; không dùng nguồn ngoài làm đáp án cho điều PDF không dạy. Không sửa ngầm kiến thức PDF, không tạo liều thuốc. Bất đồng phải ghi rõ nguồn, năm và giới hạn.\n${sources.map((item, index) =>
    `${index + 1}. ${item.title} (${item.year}) ${item.url}\n${item.kind === "curated_guideline_note" ? `Ghi chú đã đối chiếu ngày ${item.reviewedAt}, không phải truy xuất mới trong lượt này` : "Tóm lược nghiên cứu truy xuất trong lượt này"}: ${item.abstract}`).join("\n")}`;
}
