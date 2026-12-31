import type { Role } from "../shared/section-quiz";
import type { QuizQuestionV2 } from "../shared/types";

const skills: Record<Role,string> = {
  Q01: "Theory Coverage. Chỉ dùng mục tự đủ. Xác định điều kiện cần và ngoại lệ. Đổi ranh giới phải đổi kết luận. Ví dụ đạt: phân biệt ngưỡng đóng và mở. Loại tra mã, nhắc nhãn, mệnh đề thiếu điều kiện.",
  Q02: "Group Reasoning. Dùng nguyên lý nhóm để phân loại ví dụ mới. Đổi giả định phải đổi phân loại. Ví dụ đạt: suy ra chiều dòng khi đảo hiệu điện thế. Loại chép định nghĩa hoặc không cần áp dụng.",
  Q03: "Document Reasoning. Kết hợp phép biến đổi của nhóm đầu với quy tắc quyết định của nhóm khác. Ví dụ đạt: quy đổi đơn vị rồi xét giới hạn vận chuyển. Thử bỏ riêng từng tiền đề. Loại nếu nhóm thứ hai chỉ lặp lại.",
  Q04: "Clinical Application. Một nhóm và nguồn ngoài đúng quần thể, thời điểm, phép đo và giới hạn. Ví dụ đạt: thay dấu hiệu phân biệt làm đổi độ chắc chắn, đổi tên giữ nguyên. Loại ca trang trí hoặc dùng nguy cơ làm chẩn đoán.",
  Q05: "Integrated Clinical. Hai nhóm độc lập và nguồn ngoài đúng phạm vi. Ví dụ đạt: kết hợp dấu hiệu và chống chỉ định làm đổi quyết định. Thử bỏ từng nhóm, đảo dấu hiệu và đổi chi tiết vô can. Loại nếu bỏ ca vẫn giải được.",
};
export function instructionsFor(role: Role, fresh=false) {
  if (!Object.hasOwn(skills,role)) throw Error("role");
  return [fresh?"roles-3":"roles-2",skills[role],
    ...(fresh?["Ghi rõ chủ thể, điều kiện, ngoại lệ, kết luận và trích đoạn quyết định. Phân biệt điều bị bác bỏ với điều chưa có chứng cứ. Chép đúng đơn vị, dấu, mốc. Không gợi khóa bằng nhãn phương án."]:[]),
    "Tự kiểm và sửa trước khi xuất. Không để lộ đáp án hoặc nhãn nội bộ. Ưu tiên select_all, mục tiêu ít nhất 80% đa đáp án từng vai khi bằng chứng cho phép. Ít nhất hai kết luận độc lập và một nhiễu, ưu tiên hai nhiễu. select_n chỉ khi N hữu ích. single_best phải có đúng một kết luận.",
    "Mỗi phương án cùng loại, không trùng nghĩa, lý do riêng có căn cứ. Thử đảo cơ chế, bỏ ngoại lệ, sai mốc, nhầm cần với đủ. Xuất thêm gate gồm role, change (can thiệp), outcome (hệ quả), misconceptions (mảng cùng thứ tự, null cho đáp án đúng, mô tả lỗi cho mỗi nhiễu), witnesses (một ID nguồn cho mỗi phương án), limits. Khi thiếu chứng cứ trả hold, không suy đoán."
  ].join("\n");
}
type Gate = { role: Role; change: string; outcome: string; limits: string; misconceptions: unknown[]; witnesses: string[] };
type Draft = { gate?: Gate; format: string; count?: number; key: number[]; options: string[]; reasons: string[];
  sources: {id:string}[]; question: string };
const meaningful = (s:unknown): s is string => typeof s === "string" && s.trim().length >= 8;
const norm = (s:string) => s.normalize("NFC").toLocaleLowerCase("vi").replace(/\s+/g," ").trim();
export function gatePassed(role:Role,d: Draft,fresh=false) {
  const g = d?.gate;
  if(fresh && (!Array.isArray(d?.options) || !d.options.every(o=>typeof o==="string") ||
      !d.options.every(o=>!/(?:^|\s)(?:đáp án đúng|chọn đáp án|đánh dấu đúng)\s*[:=]/iu.test(o)) ||
      new Set(d.options.map(optionText)).size!==d.options.length ||
      d.options.some(o=>/^[A-F][.)]\s+/u.test(o)) || (d.format!=="select_n" && d.count!==undefined)))return false;
  return !!g && g.role === role && Array.isArray(d.reasons) && d.reasons.length === d.options?.length && d.reasons.every(r=>typeof r === "string") && meaningful(g.change) && meaningful(g.outcome) && meaningful(g.limits) &&
    norm(g.change) !== norm(g.outcome) && Array.isArray(d.options) && d.options.length >= 4 && d.options.length <= 6 &&
    Array.isArray(d.key) && d.key.length < d.options.length &&
    (d.format === "single_best" ? d.key.length === 1 : d.key.length >= 2) &&
    (d.format === "select_n" ? d.count === d.key.length : d.count == null) &&
    !/\bQ0[1-5]\b|\uFFFD/u.test([d.question,...d.options,...d.reasons].join(" ")) &&
    new Set(d.options.map(norm)).size === d.options.length && new Set(d.reasons.map(norm)).size === d.options.length &&
    Array.isArray(g.misconceptions) && g.misconceptions.length === d.options.length &&
    Array.isArray(g.witnesses) && g.witnesses.length === d.options.length &&
    d.options.every((_,i) => d.sources.some(s=>s.id === g.witnesses[i]) &&
      (d.key.includes(i) ? g.misconceptions[i] === null : meaningful(g.misconceptions[i])));
}

const optionText = (s:string) => norm(s).replace(/^[\s"'“”‘’«»]+|[\s"'“”‘’«».,:;!?]+$/gu,"");
const echoLead = /^(?:dòng của mẫu dùng để đối chiếu nhận định|phương án này (?:đúng|sai) vì|(?:phương án|lựa chọn|đáp án)(?: này)?(?: là)?|nhận định(?: này)?)[\s:]+/u;
const echoTail = /\s+(?:là\s+)?(?:đúng|sai)(?:\s+theo (?:nguồn|tài liệu))?$/u;

export function echoedReasons(options:readonly string[], reasons:readonly string[]) {
  return options.flatMap((option,index) => {
    const displayed = optionText(option);
    const reason = optionText(reasons[index]);
    const bare = optionText(reason.replace(echoLead,""));
    const labeled = bare.replace(echoTail,"");
    return displayed && (reason===displayed || bare===displayed || labeled===displayed) ? [index] : [];
  });
}

export function classifyBank(items: QuizQuestionV2[]) {
  const groups = new Map<string, Map<string,string[]>>();
  for (const q of items) {
    const stem = JSON.stringify([norm(q.question),norm(q.clinicalCase || ""),q.responseType,q.selectionCount,q.options.map(norm).sort()]);
    const keys = JSON.stringify(q.correctOptionIds.map(i=>norm(q.options[i])).sort());
    const cluster = groups.get(stem) || new Map<string,string[]>();
    cluster.set(keys,[...(cluster.get(keys) || []),q.id]);
    groups.set(stem,cluster);
  }
  const blocked = new Map<string,string>();
  for (const cluster of groups.values()) {
    const ids = [...cluster.values()].flat().sort();
    if (cluster.size > 1) for (const id of ids) blocked.set(id,"conflict");
    else for (const id of ids.slice(1)) blocked.set(id,ids[0]);
  }
  return blocked;
}

type VisibleQuestion = Pick<QuizQuestionV2,"question"|"clinicalCase"|"options">;
const labelText = (s:string) => s.normalize("NFC").toLocaleLowerCase("vi")
  .replace(/[^\S\r\n]+/gu," ").replace(/：/gu,":").replace(/＝/gu,"=");
const label = /(?<![\p{L}\p{N}_])(đáp án đúng|đáp án|answer key|correct answers?) *([:=]|(?:là|is|are)(?=\s))/gu;
const opening = /^[\s*`_"'“‘«(\[]+/u;
const positions = /^(?:(?:phương án|lựa chọn|option) )?[a-f1-6](?: *(?:,|&|và|and) *[a-f1-6])*$/u;

// This is a producer check only. Signed banks still reconstruct with the original gate.
export function disclosesAnswer(q:VisibleQuestion) {
  const choices = q.options.map(optionText);
  function marked(raw:string, option=false) {
    const s = labelText(raw);
    const hits = [...s.matchAll(label)];
    for (const [i,hit] of hits.entries()) {
      const left = s.slice(Math.max(0,hit.index-64),hit.index);
      const start = /(?:^|[.!?\r\n(—–])[*_ ]*$/u.test(left);
      const instruction = /(?:chọn|tìm|choose|select)(?: tất cả| all| [1-6])?(?: các| những| mọi| the)? $/u.test(left);
      // Only skip a presentation marker after the label. Keep a numeric minus for exact choice comparisons.
      const right = s.slice(hit.index+hit[0].length,hits[i+1]?.index).replace(opening,"")
        .replace(/^(?:->|-(?!\p{N})|[–—→⇒•])/u,"").replace(opening,"");
      if (!/^(?:\p{L}|[-−]?\p{N})/u.test(right)) continue;
      const direct = hit[2]===":" || hit[2]==="=";
      if (direct && !instruction && (start || hit[1]!=="đáp án" && left.endsWith(" "))) return true;
      // Keep the comparison local to this statement, including quoted values.
      const statement = right.split(/[!?\r\n]|\.(?=\s|$)/u,1)[0];
      const value = optionText(statement.replace(/[)\]*`_]+$/u,""));
      if (positions.test(value)) {
        if (!instruction || value.split(/,|&|và|and/u).length < choices.length) return true;
        continue;
      }
      if (choices.includes(value)) return true;
      if (instruction) {
        if (option && /^(?:hãy )?chọn $/u.test(left) && /[.!]$/u.test(right.trim())) return true;
        continue;
      }
      if (!direct && /[.!?\r\n] *$/u.test(left) && hit[1]!=="đáp án" && /[.!]$/u.test(right.trim()) &&
          !/^(?:một )?(?:phương án|câu trả lời) /u.test(value)) return true;
    }
    return false;
  }
  return marked(q.question) || !!q.clinicalCase && marked(q.clinicalCase) || q.options.some(o=>marked(o,true));
}

// Never edit ledger data or infer a key. Only remove a redundant final label
// from a newly completed write, leaving every other field byte-for-byte intact.
export function withoutAnswerSuffix(value:unknown, input:unknown) {
  if ((input as {feedback?:{field?:string}})?.feedback?.field==="rationale") return;
  const d = value as Draft & {case?:string};
  if (d?.format!=="single_best" || typeof d.question!=="string" || !Array.isArray(d.key) || d.key.length!==1 ||
      !Number.isInteger(d.key[0]) || !Array.isArray(d.options) || d.options.length<4 || d.options.length>6 ||
      !d.options.every(o=>typeof o==="string") || d.case!==undefined && typeof d.case!=="string") return;
  const cut = d.question.lastIndexOf("?");
  if (cut<1) return;
  const question = d.question.slice(0,cut+1);
  const suffix = /^\s+(?:đáp án đúng|đáp án|correct answer|answer key)[ \t]*[:=：＝][ \t]+([^\r\n]+)$/iu.exec(d.question.slice(cut+1));
  const answer = d.options[d.key[0]];
  if (!suffix || !answer || positions.test(optionText(answer)) || !/[\p{L}\p{N}]/u.test(question) ||
      (suffix[1]!==answer && suffix[1]!==answer+".") ||
      d.options.filter(o=>optionText(o)===optionText(answer)).length!==1 ||
      disclosesAnswer({question,clinicalCase:d.case,options:d.options})) return;
  return {...d,question};
}
