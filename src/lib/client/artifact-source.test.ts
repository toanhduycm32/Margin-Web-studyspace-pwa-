import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import SummaryContent from "@/app/read/[id]/summary-content";
import type { DocumentSection, SummaryStudySection } from "@/lib/shared/types";
import { canNavigateArtifactSource } from "./artifact-source";

const original = "5522122b76a4c8c617819da149395dee";
const reflowed = "fe17ff87ac8bed2969a99636556a0d39";

it("opens source pages only for a known matching PDF revision", () => {
  expect(canNavigateArtifactSource(original, original.toUpperCase())).toBe(true);
  expect(canNavigateArtifactSource(original, reflowed)).toBe(false);
  expect(canNavigateArtifactSource(original, undefined)).toBe(false);
  expect(canNavigateArtifactSource("unknown", "unknown")).toBe(false);
});

it("retains saved Summary page labels when the current PDF has been replaced or reflowed", () => {
  const section: DocumentSection = { id: "section-1", title: "Phép đo", startPage: 6, endPage: 10, source: "outline" };
  const studySections: SummaryStudySection[] = [{ sectionId: section.id, blocks: [
    { text: "Ghi thời gian đo khi hộp còn kín.", sources: [{ page: 8, blockId: "p8b1" }] },
  ] }];
  const render = (checksum: string) => renderToStaticMarkup(createElement(SummaryContent, {
    text: "", sections: [section], studySections,
    onOpenPage: canNavigateArtifactSource(original, checksum) ? () => {} : undefined,
  }));
  expect(render(original)).toContain('aria-label="Mở trang 8 trong PDF"');
  const historical = render(reflowed);
  expect(historical).toContain("Trang 8");
  expect(historical).not.toContain("<button");
});
