import { expect, it } from "vitest";
import { mergeSummarySelections } from "./summary-provenance";
import type { SummarySelectionBlock } from "./types";

it("unions overlapping full source selections without manufacturing sentence fragments", () => {
  const block = (fromLine: number, lines: string[]): SummarySelectionBlock => ({ heading: "Điều kiện", headingLocation: { page: 1, line: 1 },
    passages: [{ text: lines.join(" "), spans: [{ page: 1, fromLine, lines }] }] });
  const a = block(2, ["Nếu có A,", "áp dụng B;"]), b = block(3, ["áp dụng B;", "ngoại lệ là C."]);
  const merged = mergeSummarySelections([a, b]);
  expect(merged).toBe("### Điều kiện\n\nNếu có A,\náp dụng B;\nngoại lệ là C.");
  expect(() => mergeSummarySelections([a, block(3, ["KHÔNG áp dụng B;"])] )).toThrow(/identities disagree/);
  expect(mergeSummarySelections([a, block(7, ["Quan hệ độc lập khác."])] )).toContain("\n\nQuan hệ độc lập khác.");
});
