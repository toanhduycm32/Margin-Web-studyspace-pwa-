import { expect, it } from "vitest";
import type { SourceSpan } from "../shared/source-catalog";
import type { QuizQuestionV2 } from "../shared/types";
import { savedQuizEvidenceIds } from "./quiz-evidence-review";

it("checks saved span text and page before reusing or reassigning a quiz citation", () => {
  const span = (id: string, page: number, text: string): SourceSpan =>
    ({ id, page, blockId: id, start: 0, end: text.length, text });
  const spans = new Map([
    span("p1b12", 1, "Số lượng và hình dạng ống tủy phụ thuộc vào loại răng."),
    span("p1b13", 1, "Các nhánh bên nối với nhau trong hệ thống ống tủy."),
    span("p1b14", 1, "Số lượng và hình dạng ống tủy phụ thuộc vào loại răng."),
    span("p2b1", 2, "Các nhánh bên nối với nhau trong hệ thống ống tủy."),
  ].map((item) => [item.id, item]));
  const saved = (sourceLocations: QuizQuestionV2["sourceLocations"]) => ({ sourceLocations } as QuizQuestionV2);
  expect(savedQuizEvidenceIds(saved([
    { spanId: "p1b12", startPage: 1, endPage: 1, excerpt: "Các nhánh bên nối với nhau\ntrong hệ thống ống tủy." },
  ]), spans)).toEqual(["p1b13"]);
  expect(savedQuizEvidenceIds(saved([
    { spanId: "p1b12", startPage: 1, endPage: 1, excerpt: "Số lượng và hình dạng ống tủy phụ thuộc vào loại răng." },
  ]), spans)).toEqual(["p1b12"]);
  expect(savedQuizEvidenceIds(saved([
    { spanId: "p1b13", startPage: 1, endPage: 1, excerpt: "Số lượng và hình dạng ống tủy phụ thuộc vào loại răng." },
    { spanId: "p1b13", startPage: 3, endPage: 3, excerpt: "Các nhánh bên nối với nhau trong hệ thống ống tủy." },
  ]), spans)).toEqual([]);
});
