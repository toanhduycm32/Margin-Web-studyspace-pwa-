import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import SummaryContent from "@/app/read/[id]/summary-content";
import type { DocumentSection, SummaryStudySection } from "@/lib/shared/types";
import { ArtifactPageLabel, artifactSourceNavigation, canNavigateArtifactSource } from "./artifact-source";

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
    onOpenPage: artifactSourceNavigation(original, checksum, 12, () => {}).openSourcePage,
  }));
  expect(render(original)).toContain('aria-label="Mở trang 8 trong PDF"');
  const historical = render(reflowed);
  expect(historical).toContain("Trang 8");
  expect(historical).not.toContain("<button");
});

it("shows Quiz page numbers without clickable targets in both saved headers and explanations", () => {
  const visited: number[] = [];
  const options = (md5: string, total?: number) => artifactSourceNavigation(original, md5, total, (page) => visited.push(page));
  for (const header of [true, false]) {
    const render = (nav: ReturnType<typeof options>) => renderToStaticMarkup(createElement(ArtifactPageLabel, {
      startPage: 8, endPage: 9, header, onOpenPage: nav.openSourcePage,
    }));
    expect(render(options(original, 12))).toContain("<button");
    for (const nav of [options(reflowed, 12), options(original)]) {
      const historical = render(nav);
      expect(historical).toContain(header ? "TRANG 8–9" : "Trang 8–9");
      expect(historical).not.toContain("<button");
      nav.openSourcePage?.(8);
    }
  }
  const valid = options(original, 12);
  for (const page of [0, 8, 13]) valid.openSourcePage?.(page);
  expect(visited).toEqual([8]);
});
