import { expect, it } from "vitest";
import { citationSourceSpans, sourceEvidence, sourcePreview } from "./source-evidence";
import { sourcePlacement } from "./learning-navigation";

it("retains short source fragments with legacy IDs and exact contiguous quotations", () => {
  const source = "Page 163\r\nBÀI 7\r\n4.1.4. Điều trị\r\n  Chụp tủy phải đảm bảo vô  \r\nkhuẩn.\r\nDấu hiệu cần được thăm\r\nkhám.\r\n";
  const result = sourceEvidence(source);
  const legacy = source.split("\n").map((line) => line.trim()).filter((line) => line.length >= 8);
  expect(result.anchors.map((anchor) => anchor.anchorText)).toEqual(legacy);
  expect(result.anchors.map((anchor) => anchor.id)).toEqual(["E1", "E2", "E3", "E4"]);
  expect(result.anchors[1].text).toBe("BÀI 7\r\n4.1.4. Điều trị");
  expect(result.anchors[2].text).toBe("Chụp tủy phải đảm bảo vô  \r\nkhuẩn.");
  expect(result.anchors[3].text).toBe("Dấu hiệu cần được thăm\r\nkhám.");
  for (const anchor of result.anchors) expect(source.slice(anchor.start, anchor.end)).toBe(anchor.text);
  expect(result.text.replace(/^\[E\d+\] /gm, "")).toBe(source);
});

it("never joins across pages, blank blocks or separated source windows", () => {
  const source = "Page 9\nCâu ở trang trước.\nPage 10\nngắn\nNội dung trang tiếp.\n\nmáu.\n\n[Đoạn nguồn khác cùng phần]\nTách.\nNội dung được trích ở vị trí khác.\nđuôi.";
  const result = sourceEvidence(source);
  expect(result.anchors.map((anchor) => anchor.text)).toEqual([
    "Câu ở trang trước.", "ngắn\nNội dung trang tiếp.",
    "Tách.\nNội dung được trích ở vị trí khác.\nđuôi.",
  ]);
  expect(result.anchors.map((anchor) => anchor.page)).toEqual([9, 10, 10]);
  expect(result.text).toContain("\nmáu.\n");
  expect(result.text.replace(/^\[E\d+\] /gm, "")).toBe(source);
  const orphan = "Page 2\nít\nmáu.\n\nkhuẩn.";
  expect(sourceEvidence(orphan)).toEqual({ anchors: [], text: orphan });
});

it("completes long wrapped clauses around a cited line without changing anchor identities", () => {
  const source = ["Page 41", "Lớp tham chiếu cho phép các hạt đi qua.",
    "Không giống lớp tham chiếu, lớp thử nghiệm không có sự truyền",
    "nhanh của các hạt qua màng và có độ thấm thấp.", "", "Page 42",
    "Lớp phủ tạo thành một dải bao quanh vật thể. Nó",
    "dày ba lớp trong giai đoạn đầu, nhưng tăng số lượng",
    "lớp theo thời gian. Các đặc điểm khác được trình bày riêng.", ""].join("\n");
  const indexed = sourceEvidence(source);
  const negationTail = indexed.anchors.find((anchor) => anchor.anchorText.startsWith("nhanh của"))!;
  const thickness = indexed.anchors.filter((anchor) => /^(?:Lớp phủ|dày ba)/.test(anchor.anchorText));
  const spans = citationSourceSpans(source, [negationTail, ...thickness]);
  expect(spans[0]).toMatchObject({ page: 41, truncated: false,
    text: "Không giống lớp tham chiếu, lớp thử nghiệm không có sự truyền\nnhanh của các hạt qua màng và có độ thấm thấp." });
  expect(spans[1].text.endsWith("lớp theo thời gian.")).toBe(true);
  for (const span of spans) expect(source.slice(span.start, span.end)).toBe(span.text);
  const placement = sourcePlacement(source, negationTail.text, 41, 42, [negationTail, ...thickness].map((anchor) => anchor.id).join(";"));
  expect(placement.sourceExcerpt).toBe(spans[0].text);
  expect(placement.sourceLocations?.map((location) => location.startPage)).toEqual([41, 42]);
  expect(placement.sourceLocations?.[1].excerpt.match(/dày ba lớp/gu)).toHaveLength(1);
  expect(placement.sourceLocations?.[1].excerpt.endsWith("lớp theo thời gian.")).toBe(true);
  expect(placement.sourceLocations?.[1].excerpt).not.toContain("Các đặc điểm khác");
  expect(sourceEvidence(source)).toEqual(indexed);
  expect(indexed.text.replace(/^\[E\d+\] /gm, "")).toBe(source);
});

it("bounds unfinished context and explicitly identifies clipped previews", () => {
  const source = ["Page 4", "Đoạn riêng trước đó.", "", ...Array.from({ length: 40 }, (_, i) => `dòng ${i} tiếp tục một mô tả rất dài chưa có dấu kết thúc`),
    "Page 5", "Không được lấy thêm nội dung từ trang này."].join("\n");
  const anchor = sourceEvidence(source).anchors.find((item) => item.anchorText.startsWith("dòng 20 "))!;
  const [span] = citationSourceSpans(source, [anchor]);
  expect(span.page).toBe(4);
  expect(span.truncated).toBe(true);
  expect(span.text.split("\n").length).toBeLessThanOrEqual(25);
  expect(span.text).not.toContain("Đoạn riêng");
  expect(span.text).not.toContain("Page 5");
  const location = sourcePlacement(source, anchor.text, 4, 5, anchor.id).sourceLocations![0];
  expect("truncated" in location && location.truncated).toBe(true);
  expect(location.excerpt.length).toBeLessThanOrEqual(500);
  expect(sourcePreview("Câu đầu đã đủ. " + "phần tiếp theo ".repeat(60))).toEqual({ excerpt: "Câu đầu đã đủ.", truncated: true });
  expect(sourcePreview("Số đo 1.8 mm nằm trong nguồn.")).toEqual({ excerpt: "Số đo 1.8 mm nằm trong nguồn.", truncated: false });
});
