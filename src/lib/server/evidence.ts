import type { StudyDomain } from "@/lib/shared/study-rules";

export type EvidenceSource = { title: string; year: string; url: string; abstract: string;
  kind?: "curated_guideline_note" | "research_abstract" | "case_report" | "assessment_pattern";
  reviewedAt?: string; license?: string; pmcid?: string };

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
  if (/răng sữa|răng vĩnh viễn non|chưa đóng kín chóp|primary teeth|immature permanent teeth/iu.test(text)) result.push({
    title: "AAPD — Pulp Therapy for Primary and Immature Permanent Teeth", year: "2026",
    url: "https://www.aapd.org/globalassets/media/policies_guidelines/bp_pulptherapy-26.pdf#page=2",
    abstract: "Ghi chú mục chẩn đoán, trang PDF 1–2: phối hợp bệnh sử, khám và thử nghiệm phù hợp. Thử cảm giác tủy không tự xác định đầy đủ mức viêm hay khả năng lành; cần giữ loại răng, tình trạng tủy và sự phát triển chân răng. Nếu giáo trình dùng mô tả khác, ghi rõ đang học theo giáo trình và giới hạn đối chiếu; không đổi ngầm khóa thành khuyến cáo hiện hành. Ghi chú này không đủ để quyết định điều trị hay suy liều thuốc.",
    kind: "curated_guideline_note", reviewedAt: "2026-11-28",
  });
  if (/viêm tủy|bệnh lý tủy|pulpitis/iu.test(title) && /viêm tủy có hồi phục|reversible pulpitis/iu.test(text)) result.push({
    title: "Preserving Vitality: A Case Report of Partial Pulpotomy in Dental Practice", year: "2024",
    url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC11226218/", pmcid: "PMC11226218",
    license: "cc by", kind: "case_report", reviewedAt: "2026-12-02",
    abstract: "Dữ kiện trước can thiệp của ca báo cáo: răng hàm nhỏ thứ nhất hàm trên sâu lớn; phim quanh chóp không cho thấy tổn thương quanh chóp; không có đau về đêm hoặc đau khi gõ. Diễn biến sau đó: tác giả lấy sâu và cắt tủy một phần, kiểm soát chảy máu trong bốn phút; người bệnh không triệu chứng ở hai lần theo dõi và có cầu ngà trên phim. Khi đặt câu hỏi chẩn đoán, chỉ đưa dữ kiện trước can thiệp vào câu dẫn; không nêu sẵn chẩn đoán, hành động hoặc kết quả cần suy luận. Đây là một ca riêng lẻ, không phải chỉ định điều trị phổ quát; đối chiếu đáp án với phạm vi giáo trình."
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
  { match: /viêm nhiễm răng miệng hàm mặt|viêm mô tế bào|áp xe hàm mặt|odontogenic infection|facial cellulitis/iu,
    titleMatch: /viêm nhiễm răng miệng hàm mặt|viêm mô tế bào|odontogenic infection/iu,
    query: "odontogenic infection", domain: "dental" },
  { match: /chấn thương hàm mặt|maxillofacial trauma|gãy xương hàm/iu,
    titleMatch: /chấn thương hàm mặt|maxillofacial trauma/iu,
    query: "maxillofacial trauma", domain: "dental" },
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
const publicCases = new Map<string, { expires: number; result: Promise<EvidenceSource[]> }>();

// These are original notes about the construction of inspected, copyrighted
// sample items. Never transmit or reproduce the sample question text itself.
const assessmentPatterns: Record<string, EvidenceSource> = {
  "odontogenic infection": {
    title: "JCNDE — INBDE Practice Questions, samples 3–4", year: "2025",
    url: "https://jcnde.ada.org/-/media/project/ada-organization/ada/jcnde/files/inbde_practice_questions.pdf#page=4",
    kind: "assessment_pattern", reviewedAt: "2026-12-03",
    abstract: "Hai câu mẫu dùng chung một bảng bối cảnh người bệnh, nhưng kiểm tra hai quyết định khác nhau: định vị quá trình nhiễm trùng từ dữ kiện khám và cân nhắc một can thiệp theo yếu tố người bệnh. Khi học cách cấu tạo, tách rõ đích kiến thức của từng câu, giữ dữ kiện quyết định trước câu hỏi và đặt phương án trong cùng một miền. Không mượn bệnh nhân, dấu hiệu, thuốc, lựa chọn hay khóa mẫu; chỉ hỏi quyết định mà chính đoạn PDF hiện tại hỗ trợ.",
  },
  "periodontal disease": {
    title: "JCNDE — INBDE Practice Questions, samples 11–12", year: "2025",
    url: "https://jcnde.ada.org/-/media/project/ada-organization/ada/jcnde/files/inbde_practice_questions.pdf#page=12",
    kind: "assessment_pattern", reviewedAt: "2026-12-03",
    abstract: "Hai câu mẫu dùng chung hiện tượng chảy máu lợi nhưng tách mục tiêu đánh giá: quan hệ với thuốc đang dùng và thông tin xét nghiệm có thể phân biệt căn nguyên. Chỉ áp dụng phương pháp này nếu đoạn PDF thực sự dạy yếu tố thuốc hoặc điều kiện toàn thân tương ứng. Không mượn chi tiết bệnh nhân, tên thuốc, xét nghiệm, phương án hay khóa; không biến chảy máu lợi đơn độc thành một chẩn đoán chắc chắn.",
  },
  "irreversible pulpitis": {
    title: "JCNDE — INBDE Practice Questions, sample 34", year: "2025",
    url: "https://jcnde.ada.org/-/media/project/ada-organization/ada/jcnde/files/inbde_practice_questions.pdf#page=35",
    kind: "assessment_pattern", reviewedAt: "2026-12-02",
    abstract: "Mẫu đánh giá nội nha đưa bệnh sử, kiểu đau, phát hiện quanh chóp và dấu hiệu sưng vào cùng một tình huống rồi hỏi một quyết định xử trí theo tiêu chí rõ. Các phương án là những hành động gần nhau, khác ở thành phần can thiệp. Chỉ mượn cách phối hợp dữ kiện và phân biệt phương án; không mượn bệnh nhân, dấu hiệu cụ thể, lựa chọn điều trị hoặc khóa đáp án. Câu mới phải được đoạn giáo trình hiện tại hỗ trợ.",
  },
  "maxillofacial trauma": {
    title: "JCNDE — INBDE Practice Questions, samples 13–15", year: "2025",
    url: "https://jcnde.ada.org/-/media/project/ada-organization/ada/jcnde/files/inbde_practice_questions.pdf#page=15",
    kind: "assessment_pattern", reviewedAt: "2026-12-02",
    abstract: "Mẫu đánh giá dùng cùng một bối cảnh chấn thương răng cho các quyết định học tập khác nhau. Mỗi câu chọn một mục tiêu riêng như ưu tiên ban đầu, thông tin còn thiếu hoặc ý nghĩa của phát hiện; các phương án nằm cùng miền quyết định. Chỉ mượn cách đặt vấn đề, không mượn dữ kiện bệnh nhân, câu chữ, phương án hoặc khóa đáp án.",
  },
  "dental caries": {
    title: "JCNDE — INBDE Practice Questions, sample 23", year: "2025",
    url: "https://jcnde.ada.org/-/media/project/ada-organization/ada/jcnde/files/inbde_practice_questions.pdf#page=24",
    kind: "assessment_pattern", reviewedAt: "2026-12-02",
    abstract: "Mẫu đánh giá chọn một quyết định từ dấu hiệu tổn thương được mô tả rõ và phân biệt các hành động gần nhau. Khi thích nghi, điều kiện quyết định và đáp án phải được giáo trình hiện tại hỗ trợ; không mượn dữ kiện tổn thương, lựa chọn điều trị hoặc khóa từ câu mẫu.",
  },
};
export function clinicalSignalCount(source: string): number {
  return [
    /chẩn đoán phân biệt|differential diagnos/iu,
    /thử lạnh|thử điện|gõ ngang|x-quang|radiograph|percussion/iu,
    /(?:^|\n)\s*(?:\d+(?:\.\d+)*\.?\s*)?(?:lâm sàng|điều trị|chẩn đoán|clinical|treatment|diagnosis)\b/imu,
    /triệu chứng|bệnh nhân|người bệnh|dấu hiệu lâm sàng|sưng|chảy máu|đau|sốt|áp xe|symptom|patient|clinical sign|abscess/iu,
  ].filter((expression) => expression.test(source)).length;
}
export function clearPublicEvidenceCache(): void { publicResearch.clear(); publicCases.clear(); }
async function searchPublicEvidence(topic: string): Promise<EvidenceSource[]> {
  const started = Date.now();
  const url = new URL("https://www.ebi.ac.uk/europepmc/webservices/rest/search");
  url.searchParams.set("query", `(${topic}) AND (PUB_TYPE:"practice guideline" OR PUB_TYPE:"systematic review" OR PUB_TYPE:"guideline")`);
  url.searchParams.set("format", "json");
  url.searchParams.set("resultType", "core");
  url.searchParams.set("pageSize", "3");
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (!response.ok) { console.info("ai_research", { kind: "guidance", topic, status: response.status, elapsedMs: Date.now() - started, count: 0 }); return []; }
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
    console.info("ai_research", { kind: "guidance", topic, status: 200, elapsedMs: Date.now() - started, count: research.length });
    return research;
  } catch { console.info("ai_research", { kind: "guidance", topic, status: "network_error", elapsedMs: Date.now() - started, count: 0 }); return []; }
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

async function searchPublicCases(topic: string, matchTopic = topic): Promise<EvidenceSource[]> {
  const started = Date.now();
  const url = new URL("https://www.ebi.ac.uk/europepmc/webservices/rest/search");
  url.searchParams.set("query", `(${topic}) AND PUB_TYPE:"case report" AND OPEN_ACCESS:y AND LICENSE:"CC BY"`);
  url.searchParams.set("format", "json");
  url.searchParams.set("resultType", "core");
  url.searchParams.set("pageSize", "15");
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (!response.ok) { console.info("ai_research", { kind: "case", topic, status: response.status, elapsedMs: Date.now() - started, count: 0 }); return []; }
    const data = await response.json() as { resultList?: { result?: Array<Record<string, unknown>> } };
    const cases = (data.resultList?.result || []).filter((item) => item.source === "MED" &&
      typeof item.pmcid === "string" && /^PMC\d+$/.test(item.pmcid) &&
      item.isOpenAccess === "Y" && /^(?:cc by|cc0)$/iu.test(String(item.license || "")) &&
      typeof item.title === "string" && typeof item.abstractText === "string" && item.abstractText.length > 200 &&
      caseTitleMatchesTopic(matchTopic, item.title))
      .slice(0, 2).map((item) => ({ title: String(item.title).slice(0, 250),
        year: String(item.pubYear || "").slice(0, 4),
        url: `https://europepmc.org/articles/${item.pmcid}`,
        abstract: String(item.abstractText).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").slice(0, 2400),
        kind: "case_report" as const, license: String(item.license), pmcid: String(item.pmcid) }));
    console.info("ai_research", { kind: "case", topic, status: 200, elapsedMs: Date.now() - started, count: cases.length });
    return cases;
  } catch { console.info("ai_research", { kind: "case", topic, status: "network_error", elapsedMs: Date.now() - started, count: 0 }); return []; }
}

// A broad search hit is not a clinically applicable vignette. Historical
// receipts included a cat, pituitary abscess, and traumatic pneumoperitoneum
// under dental textbook topics. Only narrowly matching human dental titles are
// eligible for use as a case; other research can still inform method/guidance.
export function caseTitleMatchesTopic(topic: string, title: string): boolean {
  if (/\b(?:cat|dog|feline|canine|veterinar\w*|animal|mimick?ing|masquerading|misdiagnosed|mistaken for|resembling|sarcoma|carcinoma|malignan\w*|neoplasm|tumou?r)\b/iu.test(title)) return false;
  const direct: Record<string, RegExp> = {
    "odontogenic infection": /\b(?:odontogenic infection|dental abscess|facial cellulitis)\b/iu,
    "irreversible pulpitis": /\b(?:irreversible pulpitis|pulpotomy)\b/iu,
    "periodontal disease": /\b(?:periodontitis|periodontal disease)\b/iu,
    "dental caries": /\b(?:dental caries|tooth decay)\b/iu,
    "apical periodontitis": /\b(?:apical periodontitis|periapical lesion)\b/iu,
  };
  const match = direct[topic];
  if (!match || !match.test(title)) return false;
  return /\b(?:case report|case study|clinical management|treatment|therapy|restorative protocol)\b/iu.test(title);
}

export async function retrieveAssessmentEvidence(source: string, domain: StudyDomain, title = ""): Promise<EvidenceSource[]> {
  // A disease named only in the lesson title/objectives is insufficient to
  // justify research in a foundational transport part of that lesson.
  if (clinicalSignalCount(source) < 2) return [];
  const topic = publicEvidenceQuery(source, domain, title);
  const curated = curatedEvidence(source, domain, title);
  if (!topic) return curated;
  const pattern = domain === "dental" && (topic !== "periodontal disease" ||
    /thuốc|chống đông|warfarin|kháng đông|medication|anticoagulant|toàn thân/iu.test(source))
    ? assessmentPatterns[topic] : undefined;
  // A reviewed, directly matching case already supplies an authentic clinical
  // circumstance. A broad topic search can add tangential case series and
  // guidelines, increasing prompt cost without improving this source part.
  if (curated.some((item) => item.kind === "case_report"))
    return [...curated, ...(pattern ? [pattern] : [])];
  const standard = retrieveEvidence(source, domain, title);
  let cached = publicCases.get(topic);
  if (!cached || cached.expires < Date.now()) {
    if (publicCases.size >= 48) publicCases.delete(publicCases.keys().next().value!);
    cached = { expires: Date.now() + 30 * 60_000, result: searchPublicCases(topic) };
    publicCases.set(topic, cached);
  }
  const [evidence, cases] = await Promise.all([standard, cached.result]);
  return [...evidence, ...cases, ...(pattern ? [pattern] : [])];
}

// Only reviewed vocabulary leaves the app. Target text and its excerpts are
// used locally to route a need, never interpolated into a public search.
const clinicalDistinctions = [
  { terms: [/viêm tủy|pulpitis/iu, /hồi phục|reversib/iu, /thử lạnh|đáp ứng|đau|cold|duration/iu],
    query: '"pulpitis" AND ("cold test" OR "pain duration")', topic: "irreversible pulpitis" },
  { terms: [/tủy|pulp/iu, /quanh chóp|periapical|apical/iu, /gõ|sờ|x-quang|percussion|thử/iu],
    query: '"apical periodontitis" AND ("pulp testing" OR percussion)', topic: "apical periodontitis" },
  { terms: [/nha chu|periodont/iu, /nướu|gingiv|túi|bám dính/iu, /chảy máu|tiêu xương|bám dính|probing/iu],
    query: '"periodontitis" AND ("attachment loss" OR "bleeding on probing")', topic: "periodontal disease" },
  { terms: [/sâu răng|caries/iu, /men|ngà|enamel|dentin/iu, /hoạt động|tái khoáng|thăm khám|activity|cavitation/iu],
    query: '"caries" AND ("lesion activity" OR cavitation)', topic: "dental caries" },
  { terms: [/áp xe|nhiễm trùng|abscess|infection/iu, /do răng|nguồn gốc răng|odontogenic|quanh chóp/iu, /lan|sốt|sưng|cellulitis/iu],
    query: '"odontogenic infection" AND (cellulitis OR swelling)', topic: "odontogenic infection" },
  { terms: [/thiếu máu|anemia/iu, /sắt|iron/iu, /ferritin|viêm|inflamm/iu],
    query: '"iron deficiency anemia" AND (ferritin AND inflammation)' },
  { terms: [/đái tháo đường|tiểu đường|diabetes/iu, /hba1c|đường huyết|glucose/iu, /chẩn đoán|diagnos|xác nhận/iu],
    query: '"diabetes mellitus" AND (HbA1c AND "diagnostic criteria")' },
];

export function assessmentResearchRoute(target: import("./semantic-understanding").SemanticTarget) {
  if (target.intent !== "clinical" || !target.sourceExcerpt) return undefined;
  const observed = [target.sourceExcerpt, ...(target.support || []).map((span) => span.excerpt)].join(" ");
  const opportunity = `${target.concept} ${target.assess} ${observed}`;
  return clinicalDistinctions.find((route) => route.terms[0].test(observed) &&
    route.terms.every((term) => term.test(opportunity)));
}

export async function retrieveOpportunityEvidence(targets: import("./semantic-understanding").SemanticTarget[]) {
  const opportunities = targets.flatMap((target) => {
    const route = assessmentResearchRoute(target);
    if (!route) return [];
    const anchored = [target.sourceExcerpt, ...(target.support || []).map((span) => span.excerpt)].join(" ");
    const coverage = route.terms.filter((term) => term.test(anchored)).length;
    return [{ route, coverage, hasCondition: !!target.condition }];
  });
  const route = opportunities.sort((a, b) => b.coverage - a.coverage || Number(b.hasCondition) - Number(a.hasCondition) ||
    a.route.query.localeCompare(b.route.query))[0]?.route;
  if (!route) return [];
  const key = route.query;
  let cached = publicResearch.get(key);
  if (!cached || cached.expires < Date.now()) {
    if (publicResearch.size >= 48) publicResearch.delete(publicResearch.keys().next().value!);
    cached = { expires: Date.now() + 30 * 60_000, result: searchPublicEvidence(key) };
    publicResearch.set(key, cached);
  }
  let cases = route.topic ? publicCases.get(key) : undefined;
  if (route.topic && (!cases || cases.expires < Date.now())) {
    if (publicCases.size >= 48) publicCases.delete(publicCases.keys().next().value!);
    cases = { expires: Date.now() + 30 * 60_000, result: searchPublicCases(key, route.topic) };
    publicCases.set(key, cases);
  }
  const [guidance, caseReports] = await Promise.all([cached.result, cases?.result ?? []]);
  const pattern = route.topic ? assessmentPatterns[route.topic] : undefined;
  return [...guidance.slice(0, 1), ...caseReports.slice(0, 1), ...(pattern ? [pattern] : [])];
}

export function evidencePrompt(sources: EvidenceSource[]): string {
  if (!sources.length) return "No external research was retrieved. Do not imply that an external check occurred.";
  return `Nguồn ngoài có các vai trò khác nhau; PDF bên dưới vẫn là nguồn cho đáp án lý thuyết. R là mã nguồn ngoài, khác E là mã trích PDF. Mẫu câu hỏi chỉ chỉ dẫn phương pháp và KHÔNG là chứng cứ y khoa hay văn bản được phép sao chép. Ca bệnh ghi nhận diễn tiến của một người bệnh; một dấu hiệu chung không cho phép đổi chẩn đoán của ca sang thể bệnh khác trong PDF, cũng không chứng minh quy tắc điều trị chung. Chỉ dùng ca khi dữ kiện quyết định và quan hệ PDF thật sự trùng phạm vi; nếu thiếu thì bỏ ca. Ghi chú hướng dẫn có phạm vi và năm cụ thể; tóm lược nghiên cứu không thay thế khuyến cáo thực hành. Không sửa ngầm khóa theo PDF, không tạo liều thuốc hoặc dữ kiện ca chưa có.\n${sources.map((item, index) =>
    `R${index + 1}. ${item.title} (${item.year}) ${item.url}${item.license ? ` · ${item.license}` : ""}\n${item.kind === "assessment_pattern" ? "Ghi chú phương pháp từ câu mẫu đã kiểm tra; chỉ dùng cách cấu tạo, không sao chép nội dung" : item.kind === "case_report" ? "Ca bệnh công khai để thích nghi tình huống, không phải quy tắc phổ quát" : item.kind === "curated_guideline_note" ? `Ghi chú đối chiếu ngày ${item.reviewedAt}, không phải truy xuất mới` : "Tóm lược nghiên cứu truy xuất trong lượt này"}: ${item.abstract}`).join("\n")}`;
}
