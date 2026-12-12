import { afterEach, expect, it, vi } from "vitest";
import { NEMOTRON_COMPACT_PLAN } from "../shared/limits";
import { sourceWindow } from "../shared/source-context";
import { generateNemotronWindow, parseNemotronWindow } from "./nemotron-learning";
import { sourceCatalog } from "../shared/source-catalog";
import { callNvidia } from "./nvidia";
import { readSummaryReview, summaryReviewInput } from "./summary-work";

vi.mock("./nvidia", async (importOriginal) => ({ ...await importOriginal<typeof import("./nvidia")>(), callNvidia: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const section = { id: "sample", title: "Điều kiện và thời gian đo", startPage: 1, endPage: 2, source: "heading" as const };
const source = "Page 1\nHộp A được giữ kín trong 10 phút.\n\nPage 2\nThử nghiệm không dùng hộp B, trừ khi màng lọc bị hỏng.";
const window = sourceWindow(source, 1, 2, undefined, section);
const catalog = sourceCatalog(window.text, { startPage: 1, endPage: 2 });
const input = { kind: "summary" as const, section, window, disputedPages: [] };
const targets = [
  { k: "Hộp A được giữ kín trong 10 phút", q: "Xác định thời gian giữ kín", e: "p1b1" },
  { k: "Thử nghiệm không dùng hộp B, trừ khi màng lọc bị hỏng", q: "Xác định ngoại lệ dùng hộp B", e: "p2b1" },
];
const time = { text: "Trong 10 phút đầu, hộp A vẫn được đóng kín.", sources: ["p1b1"] };
const exception = { text: "Chỉ dùng hộp B khi màng lọc hỏng.", sources: ["p2b1"] };
const withBlocks = (...blocks: Array<typeof time>) => JSON.stringify({ targets, blocks });
const parse = (raw: string) => parseNemotronWindow(raw, input, [], catalog, false, NEMOTRON_COMPACT_PLAN, true);

it("rejects same-anchor amount and polarity mutations but preserves the correctly grounded sibling", () => {
  const result = parse(withBlocks({ text: "Hộp A được giữ kín trong 40 phút.", sources: ["p1b1"] },
    { text: "Hộp A không được giữ kín.", sources: ["p1b1"] }, exception));
  expect(result.omitted).toBe(2);
  expect(result.blocks.map(({ text }) => text)).toEqual([exception.text]);
});

it("leaves one target missing when a valid paragraph covers only the other target", () => {
  const draft = parse(withBlocks(time));
  const review = summaryReviewInput(source, draft.understanding!, [], draft.blocks, window);
  const response = JSON.stringify({ blocks: [{ id: "b1", status: "supported", quote: "10 phút đầu", sourceIds: ["p1b1"] }],
    coverage: [{ id: review.targets[0].id, block: "b1", quote: "10 phút đầu" },
      { id: review.targets[1].id, block: "b1", quote: "10 phút đầu" }] });
  expect(readSummaryReview(response, review)).toMatchObject({ omitted: 0, uncoveredTargets: 1, recovered: true });
});

it("can verify a legitimate paraphrase, preserve its exception and use combined source evidence in one review", async () => {
  const joined = { text: `${time.text} ${exception.text}`, sources: ["p1b1", "p2b1"] };
  const draft = parse(withBlocks(joined));
  const review = summaryReviewInput(source, draft.understanding!, [], draft.blocks, window);
  const checked = { blocks: [{ id: "b1", status: "supported", quote: "màng lọc hỏng", sourceIds: ["p1b1", "p2b1"] }],
    coverage: [{ id: review.targets[0].id, block: "b1", quote: "10 phút đầu" },
      { id: review.targets[1].id, block: "b1", quote: "màng lọc hỏng" }] };
  vi.mocked(callNvidia).mockResolvedValueOnce(withBlocks(joined)).mockResolvedValueOnce(JSON.stringify(checked));
  const result = await generateNemotronWindow(input, { evidence: [], existing: [], revision: 0,
    executionPlan: NEMOTRON_COMPACT_PLAN, verifySummary: true }, vi.fn());
  expect(result).toMatchObject({ blocks: [{ text: joined.text }], omitted: 0, uncoveredTargets: 0, recovered: false });
  expect(callNvidia).toHaveBeenCalledTimes(2);
  expect(vi.mocked(callNvidia).mock.calls[1][0]).not.toContain("Kiến thức nền để định hướng");
});

it("withholds a block with a malformed or cross-block review while retaining the previous supported sibling", () => {
  const draft = parse(withBlocks(time, exception));
  const review = summaryReviewInput(source, draft.understanding!, draft.blocks.slice(0, 1), draft.blocks.slice(1), window);
  const row = { id: "b1", status: "supported", quote: "10 phút đầu", sourceIds: ["p1b1"] };
  const validCoverage = { id: review.targets[0].id, block: "b1", quote: "10 phút đầu" };
  const invalid = { id: "b2", status: "supported", quote: "màng lọc hỏng", sourceIds: ["p1b1"] };
  expect(readSummaryReview(JSON.stringify({ blocks: [row, invalid], coverage: [validCoverage] }), review))
    .toMatchObject({ blocks: [], omitted: 1, uncoveredTargets: 1, recovered: true });
  expect(readSummaryReview(JSON.stringify({ blocks: [row, row], coverage: [validCoverage] }), review))
    .toMatchObject({ blocks: [], omitted: 1, uncoveredTargets: 2, recovered: true });
});

it("keeps a previously selected missing target in the review after the repair author stops listing it", () => {
  const first = parse(withBlocks(time));
  const priorTargets = summaryReviewInput(source, first.understanding!, [], first.blocks, window).targets;
  const retry = parse(JSON.stringify({ targets: targets.slice(0, 1), blocks: [time] }));
  const review = summaryReviewInput(source, retry.understanding!, [], retry.blocks, window, priorTargets);
  expect(review.targets).toEqual(priorTargets);
  expect(review.evidence.map(({ id }) => id)).toContain("p2b1");
});
