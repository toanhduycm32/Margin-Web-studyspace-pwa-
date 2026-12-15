import { classifyStudyDomain } from "../shared/study-rules";
import type { ProfessionalEvidence } from "./academic-brief";
import { readJsonBody } from "./body";
import { curatedEvidence, publicEvidenceQuery } from "./evidence";

type Need = { text: string; title: string; gap?: string; clinical: boolean; signal?: AbortSignal };
type Reading = Omit<ProfessionalEvidence, "id">;

// The model identifies a gap. Only a catalog topic and these fixed search terms
// can leave the server. No free query, patient, title, URL or document identifier.
const purposes = [
  { match: /tiên lượng|diễn tiến|prognos|outcome/iu, terms: ["prognosis", "outcome"] },
  { match: /dự phòng|phòng ngừa|phòng bệnh|prevent/iu, terms: ["prevention", "preventive"] },
  { match: /nguy cơ|yếu tố nguy|risk/iu, terms: ["risk factors", "risk assessment"] },
  { match: /xử trí|can thiệp|điều trị|chỉ định|quản lý|management|treat|therap/iu, terms: ["management", "treatment"] },
  { match: /chẩn đoán|phân biệt|dấu hiệu|triệu chứng|xét nghiệm|thăm khám|diagnos|differential|assessment/iu, terms: ["diagnosis", "diagnostic"] },
  { match: /cơ chế|bệnh sinh|sinh lý bệnh|mechanis|pathogenes|pathophysiolog/iu, terms: ["mechanism", "pathogenesis", "pathophysiology"] },
];

function route({ title, text, gap }: Need) {
  const domain = classifyStudyDomain(title + "\n" + text);
  const options = (["dental", "medical"] as const).map((area) => ({
    domain: area, topic: publicEvidenceQuery(text, area, title), titleTopic: publicEvidenceQuery("", area, title),
  })).filter((option) => option.topic);
  // A clear chapter topic outranks incidental vocabulary in the source. Short
  // excerpts need not meet whole-document domain thresholds if unambiguous.
  // If the gap itself names a catalog subject, the source must independently
  // support it. A conflicting subject cannot silently switch the patient's scope.
  const requested = options.filter(({ domain, topic }) => gap && publicEvidenceQuery(gap, domain) === topic);
  if (requested.length === 1) return requested[0];
  if (gap && (publicEvidenceQuery(gap, "medical") || publicEvidenceQuery(gap, "dental")) && !requested.length) return;
  const primary = options.filter((option) => option.titleTopic);
  const candidates = primary.length ? primary : options;
  return candidates.length === 1 ? candidates[0] : candidates.find((option) => option.domain === domain);
}

function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== "string" || value.length > maxLength) return "";
  const plain = value.normalize("NFKC")
    .replace(/<\/?(?:i|b|sup|sub|h[1-6]|p|strong|em)>/giu, " ")
    .replace(/\s+/gu, " ").trim();
  // Reject active markup and instruction-like records wholesale. Consumers
  // additionally delimit all retained prose as untrusted reading material.
  if (/<\/?[a-z!]|&(?:lt|gt|#\w+);|\p{Cf}|\p{Cc}|https?:\/\/|www\.|\x60{3}|\[INST\]|(?:ignore|override|forget|disregard|follow) (?:all |any |the )?(?:previous|prior|above|instructions)|(?:system|assistant|developer|tool)\s*[:>]|(?:system|developer) (?:message|prompt)|call (?:the |a )?tool|bỏ qua (?:chỉ dẫn|hướng dẫn)/iu.test(plain))
    return "";
  return plain;
}

function readArticle(value: unknown, topic: string, terms: string[]): Reading | undefined {
  if (!value || typeof value !== "object") return;
  const row = value as Record<string, unknown>;
  const { id, pmid, pmcid, pubYear, firstPublicationDate, license, pubTypeList } = row;
  if (row.source !== "MED" || typeof id !== "string" || !/^[1-9]\d{0,8}$/u.test(id) || pmid !== id ||
      typeof pmcid !== "string" || !/^PMC[1-9]\d{0,8}$/u.test(pmcid) || row.isOpenAccess !== "Y" ||
      typeof license !== "string" || !/^(cc by|cc0)$/iu.test(license)) return;
  const today = new Date().toISOString().slice(0, 10);
  if (typeof pubYear !== "string" || !/^(19|20)\d{2}$/u.test(pubYear) || pubYear > today.slice(0, 4) ||
      typeof firstPublicationDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(firstPublicationDate) ||
      firstPublicationDate > today || !Number.isFinite(Date.parse(firstPublicationDate)) ||
      new Date(firstPublicationDate).toISOString().slice(0, 10) !== firstPublicationDate ||
      Math.abs(Number(pubYear) - Number(firstPublicationDate.slice(0, 4))) > 1) return;
  const types = (pubTypeList as { pubType?: unknown } | undefined)?.pubType;
  if (!Array.isArray(types) || !types.every((type) => typeof type === "string")) return;
  const guideline = types.some((type) => /^(practice )?guideline$/iu.test(type));
  if (!guideline && !types.includes("Systematic Review")) return;
  const title = cleanText(row.title, 350);
  const abstract = cleanText(row.abstractText, 5500);
  if (!title || abstract.length < 160 || /retract|withdrawn|expression of concern|erratum|corrigendum|(?:review |study )?protocol\b|preprint|veterinar|animal model|\b(?:rats?|mice|dogs?|cats?|in vitro)\b/iu.test(
    [title, ...types, row.publicationStatus, JSON.stringify(row.commentCorrectionList)].join(" ")) ||
    (row.isRetracted != null && row.isRetracted !== "N" && row.isRetracted !== false) ||
    /\b(?:this (?:article|paper|review) (?:has been|is) (?:withdrawn|retracted)|protocol for (?:a |this )?(?:systematic )?review|we (?:will|plan to) (?:search|conduct|assess|evaluate))\b/iu.test(abstract)) return;

  // Reject incidental keyword hits. For instance, in dermatology "pulpitis"
  // can occur in an abstract about hand eczema.
  const heading = title.toLowerCase();
  const content = abstract.toLowerCase();
  const topicInTitle = topic === "pulpitis" ? /\b(?:pulpitis|pulpotomy|endodontic|dental pulp)\b/u.test(heading) :
    heading.includes(topic);
  if (!topicInTitle || !content.includes(topic) || !terms.some((term) => content.includes(term))) return;
  return {
    title, year: pubYear, url: "https://europepmc.org/articles/" + pmcid,
    kind: "research_abstract", abstract, reviewedAt: today, license, pmcid,
    limitation: (guideline ? "Tóm tắt hướng dẫn" : "Tóm tắt tổng quan hệ thống") +
      " công bố " + firstPublicationDate + ". Chỉ đối chiếu đối tượng và kết quả nêu rõ trong tóm tắt. Chưa kiểm tra toàn văn hay hiệu lực hiện tại.",
  };
}

async function discover(topic: string, terms: string[]): Promise<Reading[]> {
  const url = new URL("https://www.ebi.ac.uk/europepmc/webservices/rest/search");
  const focus = terms.map((term) => 'TITLE_ABS:"' + term + '"').join(" OR ");
  const query = 'TITLE_ABS:"' + topic + '" AND (' + focus +
    ') AND OPEN_ACCESS:Y AND HAS_ABSTRACT:Y AND (PUB_TYPE:"Guideline" OR PUB_TYPE:"Systematic Review")';
  url.search = new URLSearchParams({ query, resultType: "core", format: "json", pageSize: "5" }).toString();
  const response = await fetch(url, {
    signal: AbortSignal.timeout(8_000), redirect: "error", credentials: "omit", cache: "no-store",
  });
  if (!response.ok || response.redirected || !/^application\/json\b/iu.test(response.headers.get("content-type") || "")) {
    await response.body?.cancel();
    return [];
  }
  const result = await readJsonBody<{ resultList?: { result?: unknown[] } }>(response, 512_000);
  const records = result?.resultList?.result;
  if (!Array.isArray(records)) return [];
  const accepted = new Map<string, Reading>();
  for (const record of records.slice(0, 5)) {
    const reading = readArticle(record, topic, terms);
    if (reading) accepted.set(reading.url, reading);
  }
  return [...accepted.values()];
}

// Keep public retrieval separate from local applicability and immutable operation
// snapshots. A cancelled reader must not cancel another's shared public lookup.
const cache = new Map<string, { expires: number; value: Promise<Reading[]> }>();
const started: number[] = [];
let active = 0;
function publicReadings(topic: string, terms: string[]) {
  const key = [topic, ...terms].join("|");
  const now = Date.now();
  const existing = cache.get(key);
  if (existing && existing.expires > now) return existing.value;
  for (const [id, entry] of cache) if (entry.expires <= now) cache.delete(id);
  while (started.length && started[0] <= now - 60_000) started.shift();
  if (active >= 3 || started.length >= 12) return Promise.resolve([]);
  if (cache.size >= 48) cache.delete(cache.keys().next().value!);
  started.push(now);
  active++;
  const value = discover(topic, terms).catch(() => [] as Reading[]).finally(() => { active--; });
  const entry = { expires: now + 30 * 60_000, value };
  cache.set(key, entry);
  void value.then((items) => { if (!items.length) entry.expires = Date.now() + 60_000; });
  return value;
}

function applicable(source: string, title: string) {
  const child = /trẻ em|trẻ nhỏ|răng sữa|primary teeth|child|pediatric|paediatric/iu;
  const adult = /người lớn|trưởng thành|\badults?\b/iu;
  if (child.test(title) && !child.test(source)) return false;
  if (adult.test(title) && child.test(source) && !adult.test(source)) return false;
  return !/pregnan|gestational/iu.test(title) || /thai kỳ|mang thai|thai phụ|pregnan|gestational/iu.test(source);
}

export async function researchProfessionalGap(need: Need): Promise<ProfessionalEvidence[]> {
  const { gap, signal } = need;
  // Normalize only copies used for catalog routing. A displayed quote and its
  // location always use the user's original spelling.
  const routing = (s: string) => s.normalize("NFC").replace(/tuỷ/giu, "tủy");
  const text = routing(need.text), title = routing(need.title);
  if (signal?.aborted || (!need.clinical && !gap?.trim())) return [];
  const selected = route({ ...need, text, title });
  if (!selected?.topic) return [];
  const { domain, topic } = selected;
  const source = title + "\n" + text;
  const notes: Reading[] = [];
  for (const note of curatedEvidence(text, domain, title)) {
    if (note.kind !== "curated_guideline_note" || !note.reviewedAt || !applicable(source, note.title)) continue;
    const scope = publicEvidenceQuery(note.title, domain);
    if (scope !== topic && !(topic === "pediatric dental care" && note.title.startsWith("AAPD"))) continue;
    notes.push({ ...note, kind: note.kind, reviewedAt: note.reviewedAt,
      limitation: "Ghi chú đã đối chiếu theo phiên bản ghi trên nguồn. Chưa kiểm tra lại hiệu lực hiện tại." });
  }
  const purpose = purposes.find(({ match }) => match.test(gap?.normalize("NFC") || ""));
  // A clinical flag alone is insufficient reason to issue a generic search.
  if (!purpose) return notes.slice(0, 1).map((reading) => ({ ...reading, id: "P1" }));
  const subject = topic === "irreversible pulpitis" ? "pulpitis" :
    topic.replace(/ (?:management|diagnosis|assessment|treatment planning)$/u, "");
  const work = publicReadings(subject, purpose.terms);
  let cancel: (() => void) | undefined;
  const cancelled = new Promise<Reading[]>((resolve) => {
    cancel = () => resolve([]);
    signal?.addEventListener("abort", cancel, { once: true });
  });
  const results = await Promise.race([work, cancelled]);
  if (cancel) signal?.removeEventListener("abort", cancel);
  if (signal?.aborted) return [];
  const relevant = results.filter((reading) => applicable(source, reading.title)).slice(0, 2);
  return [...notes.slice(0, 1), ...relevant].map((reading, index) => ({ ...reading, id: "P" + (index + 1) }));
}
