import { expect, it } from "vitest";
import { packAssessmentWindows } from "./assessment-batches";
import { allocateQuizBudget } from "../shared/quiz-budget";
import { createQuizBudgetInput } from "./quiz-budget-source";

const section = { id: "s", title: "Áp suất", source: "heading" as const, startPage: 1, endPage: 2 };
const entries = ["Nhiệt độ tăng khi thể tích được giữ cố định.", "Áp suất tăng khi thể tích không đổi và nhiệt độ tăng."].map((text, i) =>
  ({ startPage: i + 1, endPage: i + 1, section, text: `Page ${i+1}\n${text}`, groupIndex: i, excluded: false, emptyPages: [] as number[] }));

it("packs only compatible neighbours and keeps both evidence ranges, stable hashes and the output cap", async () => {
  const plan = { coverage: entries, groups: entries };
  const packed = packAssessmentWindows(plan);
  expect(packed.groups).toHaveLength(1);
  expect(packed.groups[0].text).toEqual(entries.map(e => e.text).join("\n\n"));
  expect(packed.groups[0].parts).toEqual([1, 2]);
  expect(entries[0].endPage).toBe(1);
  const pages = entries.map(({ text }, i) => ({ text, page: i + 1 }));
  const input = await createQuizBudgetInput(pages, packed.coverage, [section]);
  const budget = allocateQuizBudget(input);
  expect(budget.ranges[0].parts).toEqual([1, 2]);
  expect(budget.total).toBeLessThanOrEqual(6);
  expect(await createQuizBudgetInput(pages, packAssessmentWindows(plan).coverage, [section])).toEqual(input);
  for (const changed of [{ section: { ...section, id: "other" } }, { excluded: true }, { emptyPages: [2] },
    { text: "Viêm tủy có triệu chứng đau." }, { text: "Số lượng bạch cầu tăng khi bệnh tiến triển." },
    { text: entries[1].text.repeat(300) }]) {
    expect(packAssessmentWindows({ ...plan, coverage: [entries[0], { ...entries[1], ...changed }] }).coverage).toHaveLength(2);
  }
  expect(() => allocateQuizBudget({ ...input, ranges: [{ ...input.ranges[0], parts: [2, 2] }] })).toThrow();
});

it("gives a short central decision priority over repeated incidental prose without manufacturing extra tasks", () => {
  const sections = Array.from({ length: 301 }, (_, i) => ({ ...section, id: "s" + i, startPage: i + 1, endPage: i + 1 }));
  const ranges = sections.map((s, i) => ({ startPage: s.startPage, endPage: s.endPage, sectionIndex: i, emptyPages: [],
    sourceHash: "a".repeat(64), excluded: false, clinicalSignals: 0,
    educationalSignals: i === 300 ? ["d:mechanism:central"] : Array.from({ length: 12 }, (_, k) => "t:" + i + "-" + k) }));
  const budget = allocateQuizBudget({ sections, ranges, pageCount: sections.length, book: true });
  expect(budget.total).toBe(300);
  expect(budget.minimum).toBe(50);
  expect(budget.limits.at(-1)).toBe(1);
});

it("shares already selected evidence under heavy demand without sacrificing chapter representation", () => {
  const sections = Array.from({ length: 20 }, (_, i) => ({ ...section, id: "s" + i, startPage: i * 20 + 1, endPage: (i + 1) * 20 }));
  const ranges = Array.from({ length: 400 }, (_, i) => ({ startPage: i + 1, endPage: i + 1, sectionIndex: Math.floor(i / 20),
    emptyPages: [], sourceHash: "a".repeat(64), excluded: false, clinicalSignals: 0,
    educationalSignals: Array.from({ length: 12 }, (_, k) => "d:mechanism:" + i + "-" + k) }));
  const plan = allocateQuizBudget({ sections, ranges, pageCount: 400, book: true });
  expect(plan.total).toBe(300);
  expect(plan.limits.filter(Boolean).length).toBeLessThanOrEqual(60);
  expect(new Set(ranges.filter((_, i) => plan.limits[i]).map(r => r.sectionIndex)).size).toBe(20);
});
