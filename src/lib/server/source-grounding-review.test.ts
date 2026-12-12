import { describe, expect, it } from "vitest";
import { acceptedClaimReview, explainsPulpCertainty, hasDirectSourceConflict, parallelPulpChoices, quizRationaleFields } from "./source-grounding-review";
import { professionalBackground } from "./assessment-methods";

describe("source review eligibility", () => {
  const fields = quizRationaleFields({ explanation: "Hai phép đo khác nhau về tốc độ khoan.",
    optionExplanations: ["Tốc độ được đo trực tiếp.", "Kích thước là một đại lượng khác."] });
  const proof = new Set(["p1b1", "p1b2"]);
  const rows = fields.map(({ field, text }) => ({ field, status: "supported", quote: text, sourceIds: ["p1b1"] }));

  it("requires every current source judgment with its own field ID and a visible source", () => {
    expect(acceptedClaimReview(fields, rows, proof)).toBe(true);
    expect(acceptedClaimReview(fields, [rows[0], rows[1], rows[1]], proof)).toBe(false);
    expect(acceptedClaimReview(fields, [rows[0], rows[1]], proof)).toBe(false);
    expect(acceptedClaimReview(fields, [rows[0], rows[1], { ...rows[2], field: "unbound" }], proof)).toBe(false);
    expect(acceptedClaimReview(fields, [rows[0], rows[1], { ...rows[2], sourceIds: ["p9b9"] }], proof)).toBe(false);
    expect(acceptedClaimReview(fields, [rows[0], rows[1], { ...rows[2], status: "unsupported" }], proof)).toBe(false);
  });

  it("cannot inherit an unchanged citation check after a consequential explanation changes", () => {
    const changedFields = quizRationaleFields({ explanation: "Hai phép đo khác nhau về kích thước lỗ khoan.",
      optionExplanations: ["Tốc độ được đo trực tiếp.", "Kích thước là một đại lượng khác."] });
    expect(acceptedClaimReview(changedFields, rows, proof)).toBe(false);
  });

  it("keeps later sentences subject to review even when the first fact is supported", () => {
    const fields = quizRationaleFields({ explanation: "Đo 10 phút. Nhưng trường hợp này đảo điều kiện đo.", optionExplanations: [] });
    expect(acceptedClaimReview(fields, [{ field: fields[0].field, status: "supported", sourceIds: ["p1b1"] }], proof)).toBe(false);
  });
});

it("preserves the pulp and apical axes in every alternative", () => {
  expect(parallelPulpChoices(["Nghi tủy hoại tử; chưa đủ dữ kiện về quanh chóp.",
    "Chưa rõ tình trạng tủy; mô quanh chóp bình thường."])).toBe(true);
  expect(parallelPulpChoices(["Áp xe quanh chóp; chưa đủ dữ kiện về quanh chóp."])).toBe(false);
  expect(parallelPulpChoices(["Tủy hoại tử."])).toBe(false);
});

it("requires the reason to distinguish the pulpal certainty when both options have the same apical limit", () => {
  const question = { options: ["Gợi ý tủy hoại tử; chưa đủ căn cứ phân loại quanh chóp.",
    "Tủy hoại tử; Không đủ dữ kiện phân loại quanh chóp."], correctOptionIds: [0] };
  expect(explainsPulpCertainty({ ...question, optionExplanations: ["Thử cảm giác âm tính gợi tình trạng này.",
    "Dây chằng giãn rộng chưa đủ để phân loại tình trạng quanh chóp."] })).toBe(false);
  expect(explainsPulpCertainty({ ...question, optionExplanations: ["Thử cảm giác âm tính gợi tình trạng này.",
    "Thử cảm giác âm tính chỉ gợi ý và chưa xác định tủy hoại tử."] })).toBe(true);
});

describe("direct incompatibilities", () => {
  const source = ["Hộp A được giữ kín trong 10 phút. Dung dịch chứa 10 mg chất B."];

  it("holds altered quantity, unit and polarity without treating a new citation as proof", () => {
    expect(hasDirectSourceConflict("Hộp A được giữ kín trong 40 phút.", source)).toBe(true);
    expect(hasDirectSourceConflict("Hộp A không được giữ kín.", source)).toBe(true);
    expect(hasDirectSourceConflict("Dung dịch chứa 10 g chất B.", source)).toBe(true);
    expect(hasDirectSourceConflict("Không dùng hộp C.", ["Dùng hộp C."])).toBe(true);
  });

  it("leaves correct paraphrase, a conversion and disjoint conditions to semantic review", () => {
    expect(hasDirectSourceConflict("Trong mười phút đầu, mẫu A vẫn kín.", source)).toBe(false);
    expect(hasDirectSourceConflict("Dung dịch chứa 0,01 g chất B.", source)).toBe(false);
    expect(hasDirectSourceConflict("Dung dịch chứa 10,0 mg chất B.", source)).toBe(false);
    expect(hasDirectSourceConflict("Hộp A không được giữ kín khi vận chuyển.", source)).toBe(false);
    expect(hasDirectSourceConflict("Hộp A được giữ kín trong 40 phút.", [...source, "Hộp A được giữ kín trong 40 phút."])).toBe(false);
  });
});

it("uses periodontal comparison method only with evidence relevant to both observations", () => {
  const note = (text: string, scoped = true) => professionalBackground(text, scoped).find(({ id }) => id === "periodontal-findings");
  const limitedSource = "Viêm lợi do mọc răng là tạm thời. Lợi có thể sưng đỏ và dễ chảy máu.";
  expect(note(limitedSource)).toBeUndefined();
  expect(note(limitedSource, false)?.text).toContain("Chảy máu khi thăm khám mô tả tình trạng viêm");
  expect(note("Quan sát chảy máu lợi và túi quanh răng, cần đọc tiếp bệnh sử và tình trạng mô nha chu.")?.text)
    .toContain("Dẫn đoạn quyết định cho từng vế");
});
