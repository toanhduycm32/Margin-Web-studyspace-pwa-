import { describe, expect, it } from "vitest";
import { academicConflict, acceptedClaimReview, explainsPulpCertainty, hasDirectSourceConflict, hasQuizSourceConflict, parallelPulpChoices, quizClaimIssue, quizRationaleFields } from "./source-grounding-review";
import { professionalBackground } from "./assessment-methods";

describe("source review eligibility", () => {
  const fields = quizRationaleFields({ explanation: "Hai phép đo khác nhau về tốc độ khoan.",
    optionExplanations: ["Tốc độ được đo trực tiếp.", "Kích thước là một đại lượng khác."] });
  const proof = new Set(["p1b1", "p1b2"]);
  const spans = new Map([["p1b1", { text: fields.map(({ text }) => text).join(" ") }]]);
  const rows = fields.map(({ field, text }) => ({ field, status: "supported", quote: text, sourceIds: ["p1b1"] }));

  it("requires every current source judgment with its own field ID and a visible source", () => {
    expect(acceptedClaimReview(fields, rows, proof, spans)).toBe(true);
    expect(acceptedClaimReview(fields, [rows[0], rows[1], rows[1]], proof, spans)).toBe(false);
    expect(acceptedClaimReview(fields, [rows[0], rows[1]], proof, spans)).toBe(false);
    expect(acceptedClaimReview(fields, [rows[0], rows[1], { ...rows[2], field: "unbound" }], proof, spans)).toBe(false);
    expect(acceptedClaimReview(fields, [rows[0], rows[1], { ...rows[2], sourceIds: ["p9b9"] }], proof, spans)).toBe(false);
    expect(acceptedClaimReview(fields, [rows[0], rows[1], { ...rows[2], status: "unsupported" }], proof, spans)).toBe(false);
    expect(acceptedClaimReview(fields, [rows[0], rows[1], { ...rows[2], quote: "Cụm từ tự thêm." }], proof, spans)).toBe(false);
  });

  it("cannot inherit an unchanged citation check after a consequential explanation changes", () => {
    const changedFields = quizRationaleFields({ explanation: "Hai phép đo khác nhau về kích thước lỗ khoan.",
      optionExplanations: ["Tốc độ được đo trực tiếp.", "Kích thước là một đại lượng khác."] });
    expect(acceptedClaimReview(changedFields, rows, proof, spans)).toBe(false);
  });

  it("keeps later sentences subject to review even when the first fact is supported", () => {
    const fields = quizRationaleFields({ explanation: "Đo 10 phút. Nhưng trường hợp này đảo điều kiện đo.", optionExplanations: [] });
    expect(acceptedClaimReview(fields, [{ field: fields[0].field, status: "supported", sourceIds: ["p1b1"] }], proof, spans)).toBe(false);
  });
});

it("binds each contrast to the exact decision and the first cited PDF witness", () => {
  const item = { question: "Điều gì phân biệt hai nhóm?", clinicalCase: "Cả hai nhóm có M. Nhóm A có N.",
    options: ["Dấu hiệu N", "Dấu hiệu M"], correctOptionIds: [0],
    explanation: "Hai nhóm cùng có M; chỉ nhóm A có N.",
    optionExplanations: ["N chỉ có ở nhóm A.", "Cả hai nhóm đều có M nên M không phân biệt được hai nhóm."] };
  const fields = quizRationaleFields(item);
  expect(fields).toHaveLength(4);
  const spans = new Map([["p1b1", { text: "Cả hai nhóm có M. Chỉ nhóm A có N." }], ["p1b2", { text: "Phần không liên quan." }]]);
  const verdicts = fields.map(({ field, distractor }) => ({ field, status: distractor === undefined ? "supported" : "distinguishes",
    sourceIds: ["p1b1"], quote: "Cả hai nhóm có M. Chỉ nhóm A có N." }));
  const check = (values: unknown[], reviewed = item) =>
    quizClaimIssue(quizRationaleFields(reviewed), values, new Set(["p1b1"]), spans);
  expect(check(verdicts)).toBeUndefined();
  expect(check(verdicts.map((row) => ({ ...row, status: "supported" })))).toBe("missing_contrast");
  expect(check(verdicts.map((row) => ({ ...row, sourceIds: ["p1b2"], quote: "Phần không liên quan." })))).toBe("unrelated_source");
  expect(check(verdicts.map((row) => ({ ...row, quote: "Phần không liên quan." })))).toBe("missing_witness");
  for (const change of [{ correctOptionIds: [1] }, { options: [...item.options].reverse() },
    { clinicalCase: "Cả hai nhóm có M." }, { question: "Điều gì giống nhau giữa hai nhóm?" }]) {
    expect(check(verdicts, { ...item, ...change })).toBe("incomplete_review");
  }
});

it.each([
  ["Khi tốc độ khoan tăng, nhiệt tăng.", "Khi kích thước lỗ hàn tăng, nhiệt tăng.", "Nhiệt tăng khi khoan nhanh hơn."],
  ["Đo trên mẫu hàm dưới.", "Đo trên mẫu hàm trên.", "Dùng mẫu hàm dưới để đo."],
  ["Tủy răng có chức năng thần kinh.", "Tủy răng không có chức năng thần kinh.", "Thần kinh là một chức năng của tủy răng."],
  ["Ngưỡng giả định của mẫu là 10 mm.", "Ngưỡng giả định của mẫu là 40 mm.", "Mẫu có ngưỡng giả định 1 cm."],
  ["Phát hiện M gợi ý A.", "Phát hiện M xác định A.", "Dấu hiệu M khiến ta nghĩ đến A."],
])("holds a direct mutation even with a real quote but keeps paraphrase reviewable for %s", (source, changed, equivalent) => {
  const spans = new Map([["p1b1", { text: source }]]);
  const judge = (explanation: string) => {
    const fields = quizRationaleFields({ explanation, optionExplanations: [] });
    return quizClaimIssue(fields, fields.map(({ field }) => ({
      field, status: "supported", sourceIds: ["p1b1"], quote: source,
    })), new Set(["p1b1"]), spans);
  };
  expect(judge(changed)).toBe("source_conflict");
  expect(judge(equivalent)).toBeUndefined();
  expect(judge(source)).toBeUndefined();
  expect(hasQuizSourceConflict(changed, [source, changed])).toBe(false);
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
  expect(explainsPulpCertainty({ ...question, optionExplanations: ["Thử cảm giác âm tính gợi tình trạng này.",
    "Một phép thử chưa đủ để khẳng định tủy hoại tử."] })).toBe(true);
  expect(explainsPulpCertainty({ ...question, optionExplanations: ["Thử cảm giác âm tính gợi tình trạng này.",
    "Trên phim chưa thể xác định bệnh quanh chóp."] })).toBe(false);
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

it.each([
  ["Mẫu có 12 ca trên 100 người.", "Mẫu có 12 ca trên 1000 người."],
  ["Mẫu đo được 3 mg/kg.", "Mẫu đo được 3 mg/ml."],
  ["Tốc độ là 3 lần/phút.", "Tốc độ là 3 lần/giờ."],
  ["Có thể mở hộp A.", "Có thể mở hộp A, trừ khi màng lọc hỏng."],
  ["Phép thử xác định bệnh X.", "Phép thử gợi ý bệnh X."],
])("catches a direct academic change despite a real source (%s)", (claim, source) => {
  expect(academicConflict(claim, [source])).toBe(true);
  expect(academicConflict(source, [source])).toBe(false);
});
it("leaves equivalent ratios and differently conditioned comparisons to substantive review", () => {
  expect(academicConflict("Tỷ lệ là 2 ca trên 100 người.", ["Tỷ lệ là 20 ca trên 1000 người."])).toBe(false);
  expect(academicConflict("Ở nhóm A, tỷ lệ là 2 ca trên 100 người.", ["Ở nhóm B, tỷ lệ là 4 ca trên 100 người."])).toBe(false);
});
