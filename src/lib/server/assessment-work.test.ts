import { expect, it } from "vitest";
import { indexDocumentSource } from "../shared/document-source";
import { assessmentSource, constructAssessmentWork } from "./assessment-work";
import { sourceEvidence } from "../shared/source-evidence";
import { sourceCatalog } from "../shared/source-catalog";
import { QUIZ_PLAN_REVISION } from "../shared/limits";
import { assessmentResearchRoute } from "./evidence";
import { assessmentKnowledge, assessmentMethods } from "./assessment-methods";
import { parseSemantic } from "./semantic-understanding";
import { assessmentWorkPrompt } from "./model-centric-generation";

const section = { id: "section-1", title: "Bài 1: Phân biệt đáp ứng", source: "heading" as const, startPage: 1, endPage: 2 };
const source = [
  "Page 1\nBÀI 1: PHÂN BIỆT ĐÁP ỨNG\n1. Phân loại\nViêm tủy hồi phục được xem xét với đáp ứng ngắn khi thử lạnh.\nHình 1. Minh họa cấu tạo răng.\nBảng 1. Điều kiện khảo sát.",
  "Page 2\nĐáp ứng kéo dài sau khi bỏ kích thích thay đổi giá trị phân biệt.\nThử nghiệm cần được diễn giải với điều kiện áp dụng.",
].join("\n\n");
const inputs = { section, startPage: 1, endPage: 2, text: source };
const head = { p: 1, e: "Viêm tủy hồi phục được xem xét với đáp ứng ngắn khi thử lạnh.",
  k: "Phân biệt mẫu đáp ứng thử lạnh", q: "So sánh thời gian đau và khả năng hồi phục", i: "clinical" };
const tail = { p: 2, e: "Đáp ứng kéo dài sau khi bỏ kích thích thay đổi giá trị phân biệt." };

it("uses anchored multi-page relationships to change the scope of actual briefs over the same source", () => {
  const targets = Array.from({ length: 18 }, (_, index) => ({
    ...(index < 9 ? head : tail), k: `Quan hệ ${index + 1}`, q: `Phân biệt điều kiện ${index + 1}`, i: "compare",
  }));
  const separated = parseSemantic(JSON.stringify({ targets }), inputs);
  const bridged = parseSemantic(JSON.stringify({ targets: [{ ...targets[0], s: [tail, { ...tail, p: 1 }] }, ...targets.slice(1)] }), inputs);
  expect(indexDocumentSource(source)[0].blocks.map((block) => block.kind))
    .toEqual(["heading", "list", "prose", "caption", "table_text"]);
  expect(bridged.targets[0].support).toEqual([{ page: 2, excerpt: tail.e, blockIds: ["p2b1"] }]);
  const separateWork = constructAssessmentWork(source, separated);
  const bridgeWork = constructAssessmentWork(source, bridged);
  expect(separateWork.map((task) => [task.startPage, task.endPage])).toEqual([[1, 1], [2, 2]]);
  expect(bridgeWork[0]).toMatchObject({ startPage: 1, endPage: 2, mode: "continuity" });
  expect(bridgeWork[0].source).toContain(tail.e);
  expect(new Set(bridgeWork.flatMap((task) => task.understanding.targets.map((target) => target.id))).size).toBe(18);
  expect(bridgeWork[0].id).not.toBe(separateWork[0].id);
});

it("selects professional methods and fixed public vocabulary from a verified clinical opportunity", () => {
  const understanding = parseSemantic(JSON.stringify({ targets: [{ ...head, s: [tail] }] }), inputs);
  const task = constructAssessmentWork(source, understanding)[0];
  const target = task.understanding.targets[0];
  expect(assessmentResearchRoute({ ...target, assess: target.assess + " Private patient identifier" })?.query)
    .toBe('"pulpitis" AND ("cold test" OR "pain duration")');
  expect(assessmentResearchRoute({ ...target, sourceExcerpt: "A source that does not contain the condition", support: [] }))
    .toBeUndefined();
  expect(assessmentMethods(task).map((method) => method.id)).toContain("endodontic-findings");
  expect(assessmentWorkPrompt(task, section.title, [])).toContain("Phân riêng nhận định về tủy và quanh chóp.");
  expect(assessmentKnowledge(task)).toHaveLength(0);
});

it("projects dense briefs using their original E anchors and retains the cross-page premise", () => {
  const parts = Array.from({ length: 18 }, (_, i) => `Mục ${i + 1} có điều kiện ${i + 1} và hệ quả đặc trưng trong tài liệu.`);
  const tail = "Khâu kiểm tra bổ sung quyết định cách áp dụng điều kiện cuối cùng.";
  const full = `Page 1\n${parts.join("\n\n")}\n\nPage 2\n${tail}`;
  const records = parts.map((e, i) => ({ p: 1, e, k: `Mục ${i + 1}`, q: `Phân biệt hệ quả ${i + 1}`,
    ...(i === 17 ? { s: [{ p: 2, e: tail }] } : {}) }));
  const understanding = parseSemantic(JSON.stringify({ targets: records }), { ...inputs, text: full });
  const briefs = constructAssessmentWork(full, understanding);
  expect(briefs).toHaveLength(2);
  const views = briefs.map((brief) => assessmentSource(brief));
  expect(views[0].text).not.toContain(parts[17]);
  expect(views[1].text).not.toContain(parts[0]);
  expect(views[1].text).toContain(tail);
  const anchors = sourceEvidence(briefs[0].source).anchors;
  for (const anchor of anchors.filter((row) => !row.marker)) {
    expect(views.some((view) => view.refs?.has(anchor.id))).toBe(true);
    for (const view of views.filter((view) => view.refs?.has(anchor.id))) expect(view.text).toContain(`[${anchor.id}] ${anchor.anchorText}`);
  }
  expect(views.reduce((total, view) => total + view.text.length, 0)).toBeLessThan(sourceEvidence(full).text.length * 1.1);
});

it("packs indexed targets without losing source spans and expands only to visible neighboring choices", () => {
  const parts = Array.from({ length: 18 }, (_, i) => `Mục ${i + 1} mô tả điều kiện ${i + 1} và tác động tương ứng.`);
  const text = `Page 1\n${parts.join("\n\n")}\n\nPage 2\nĐối chiếu giới hạn trước khi áp dụng bước cuối.`;
  const catalog = sourceCatalog(text);
  const targets = parts.map((_, i) => ({ k: `Điều kiện ${i + 1}`, q: `Phân biệt tác động ${i + 1}`, e: `p1b${i + 1}`,
    ...(i === 17 ? { s: ["p2b1"] } : {}) }));
  const understood = parseSemantic(JSON.stringify({ targets }), { ...inputs, text }, catalog);
  const briefs = constructAssessmentWork(text, understood);
  expect(briefs.map((brief) => brief.understanding.targets.length)).toEqual([12, 6]);
  const views = briefs.map((brief) => assessmentSource(brief));
  expect(new Set(views.flatMap((view) => [...(view.spans?.keys() || [])]))).toEqual(new Set(catalog.spans.keys()));
  expect(views[0].text).not.toContain(parts[17]);
  expect(views[1].spans?.has("p2b1")).toBe(true);
  const expanded = assessmentSource(briefs[0], ["p1b13", "p2b1", "p99b1"]);
  expect(expanded.spans?.get("p1b13")).toEqual(catalog.spans.get("p1b13"));
  expect(expanded.spans?.has("p2b1")).toBe(false);
  expect(expanded.spans?.has("p99b1")).toBe(false);
  const packed = constructAssessmentWork(text, understood, undefined, QUIZ_PLAN_REVISION);
  expect(packed).toHaveLength(1);
  expect(packed[0].understanding.targets.map((target) => target.id)).toEqual(understood.targets.map((target) => target.id));
  expect(assessmentSource(packed[0]).spans?.get("p2b1")).toEqual(catalog.spans.get("p2b1"));
});
