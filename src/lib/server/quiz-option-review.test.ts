import { describe, expect, it } from "vitest";
import type { QuizQuestionV2 } from "../shared/types";
import { clinicalRestatementHint, quizOptionReviewFindings, quizOptionReviewIssues, quizOptionReviewPrompt, quizOptionReviewSchema, quizOptionReviewTasks, quizTextIssue } from "./quiz-option-review";

function question(id: string, options: string[], correctOptionIds: number[]): QuizQuestionV2 {
  return { id, options, correctOptionIds, question: "Chọn nhận định theo dấu hiệu được mô tả.",
    responseType: correctOptionIds.length > 1 ? "select_all" : "single_best", selectionCount: null,
    questionFamily: "conceptual", cognitiveDemand: "understand", difficulty: "intermediate",
    explanation: "Đọc các đoạn nguồn để đối chiếu dấu hiệu.", optionExplanations: options.map(() => "Dựa theo dấu hiệu."),
    sourceExcerpt: "Thử nghiệm được nêu trong bài.", startPage: 1, endPage: 1 };
}

const equivalent = question("threshold", ["Gõ không có phản ứng hoặc gõ ngang đau nhẹ", "Lạnh dương", "Điện thấp hơn bình thường",
  "Gõ dọc đau", "Thử lạnh rất đau", "Thử điện ngưỡng kích thích điện thấp"], [0, 1, 2]);
const distinct = question("safe", ["Mô cứng sâu", "Phù chóp", "Mạch máu tăng"], [0]);
const redundantCanal = question("canal", [
  "Ống tủy có nhiều nhánh phụ, nhánh bên nối với nhau tạo thành một hệ thống ống tủy.",
  "Ống tủy không chỉ là một ống tủy đơn thuần.",
  "Số lượng và hình dạng ống tủy phụ thuộc vào từng loại răng.",
  "Mọi loại răng đều có số lượng và hình dạng ống tủy giống nhau.",
], [0, 1, 2]);

describe("source-led quiz option review", () => {
  it("nominates only a removable weaker key when an independent multiple-response set can remain", () => {
    const findings = (item: QuizQuestionV2, relation: string) => {
      const tasks = quizOptionReviewTasks([item]);
      const checks = tasks.flatMap(({ pairs }) => pairs.map(({ id, a, b }) =>
        ({ id, relation: a === 0 && b === 1 ? relation : "distinct" })));
      return quizOptionReviewFindings(tasks, JSON.stringify({ checks }));
    };
    expect(findings(redundantCanal, "left_entails_right").removableChoices.get("canal")).toBe(1);
    expect(findings(redundantCanal, "right_entails_left").removableChoices.get("canal")).toBe(0);
    expect(findings(redundantCanal, "contradiction").removableChoices.size).toBe(0);
    expect(findings({ ...redundantCanal, correctOptionIds: [0, 1] }, "left_entails_right").removableChoices.size).toBe(0);
    expect(findings({ ...redundantCanal, responseType: "select_n", selectionCount: 3 }, "left_entails_right").removableChoices.size).toBe(0);
  });

  it("nominates a paraphrased clinical answer for review while allowing a diagnostic inference", () => {
    const clinical = { ...distinct,
      clinicalCase: "Người bệnh đau tự nhiên thành cơn, kéo dài vài phút đến hàng giờ, khoảng cách giữa các cơn đau ngắn, cơn đau dữ dội theo nhịp mạch đập và lan lên nửa đầu về đêm." };
    const repeated = { ...clinical, options: ["Cơn đau tự nhiên thành cơn, kéo dài vài phút đến hàng giờ, khoảng cách giữa các cơn ngắn, đau dữ dội theo nhịp mạch đập và lan lên nửa đầu về đêm.", ...distinct.options.slice(1)] };
    expect(quizTextIssue(repeated, clinical.clinicalCase)).toBeUndefined();
    expect(clinicalRestatementHint(repeated)).toContain("tự suy ra");
    expect(clinicalRestatementHint({ ...clinical, options: ["Gợi ý viêm tủy không hồi phục có triệu chứng.", ...distinct.options.slice(1)] })).toBeUndefined();
  });
  it("keeps comparable options, including a short qualifier, and sends no answer keys", () => {
    const tasks = quizOptionReviewTasks([distinct, equivalent]);
    expect(tasks.map(({ question }) => question.id)).toEqual([equivalent.id]);
    expect(tasks[0].pairs.map(({ id }) => id)).toEqual([
      "threshold/1-2", "threshold/1-3", "threshold/1-4", "threshold/2-3", "threshold/2-5", "threshold/3-6",
    ]);
    const forced = quizOptionReviewTasks([distinct], new Map([[distinct.id, "A changed option needs to be rechecked."]]));
    expect(forced[0].pairs.map(({ id }) => id)).toEqual(["safe/1-2", "safe/1-3", "safe/2-3"]);
    const prompt = quizOptionReviewPrompt(tasks);
    expect(prompt).toContain(equivalent.options[2]);
    expect(prompt).not.toContain("correctOptionIds");
  });

  it("keeps the cross-key conflict and also checks redundancy between correct choices", () => {
    const tasks = quizOptionReviewTasks([equivalent, distinct], new Map([[distinct.id, "Repair."]]));
    const response = JSON.stringify({ checks: tasks.flatMap(({ pairs }) => pairs.map(({ id }) =>
      ({ id, relation: id === "threshold/3-6" ? "overlap" : "distinct" }))) });
    const issues = quizOptionReviewIssues(tasks, response);
    expect(issues.get(equivalent.id)).toContain("khóa đánh dấu khác nhau");
    expect(issues.has(distinct.id)).toBe(false);
    const tasksWithRedundancy = quizOptionReviewTasks([redundantCanal]);
    expect(tasksWithRedundancy[0].pairs.map(({ id }) => id)).toContain("canal/1-2");
    const review = (relation: string) => JSON.stringify({ checks: tasksWithRedundancy[0].pairs.map(({ id }) =>
      ({ id, relation: id === "canal/1-2" ? relation : "distinct" })) });
    expect(quizOptionReviewIssues(tasksWithRedundancy, review("left_entails_right")).get("canal"))
      .toContain("lặp lại một quyết định");
    expect(quizOptionReviewIssues(tasksWithRedundancy, review("partial_overlap")).size).toBe(0);
    expect(quizOptionReviewIssues(tasksWithRedundancy, review("contradiction")).get("canal")).toContain("mâu thuẫn");
  });

  it("keeps an opposite-key implication only when the correctly keyed clause is weaker", () => {
    const item = question("reading", ["Đáp ứng khi kích thích", "Đáp ứng mạnh khi kích thích", "Không đáp ứng khi kích thích"], [0]);
    const tasks = quizOptionReviewTasks([item], new Map([[item.id, "Check after repair."]]));
    const review = (relation: string) => JSON.stringify({ checks: tasks[0].pairs.map(({ id }) =>
      ({ id, relation: id === "reading/1-2" ? relation : "contradiction" })) });
    expect(quizOptionReviewIssues(tasks, review("right_entails_left")).size).toBe(0);
    expect(quizOptionReviewIssues(tasks, review("left_entails_right")).get("reading")).toContain("khóa đánh dấu khác nhau");
  });

  it("requires each cross-key decision and preserves a completed item if the response is cut short", () => {
    const tasks = quizOptionReviewTasks([equivalent, distinct], new Map([[distinct.id, "Repair."]]));
    expect(quizOptionReviewSchema(tasks).properties.checks).toMatchObject({
      minItems: 9, maxItems: 9, items: { properties: { id: {
        enum: ["safe/1-2", "safe/1-3", "safe/2-3", "threshold/1-2", "threshold/1-3", "threshold/1-4", "threshold/2-3", "threshold/2-5", "threshold/3-6"],
      } } },
    });
    const raw = '{"checks":[{"id":"safe/1-2","relation":"distinct"},{"id":"safe/1-3","relation":"distinct"},' +
      '{"id":"threshold/1-4","relation":"uncertain"},{"id":"threshold/2-5","relation":"distinct"},{"id":"threshold/3-6"';
    expect([...quizOptionReviewIssues(tasks, raw).keys()]).toEqual(["threshold"]);
  });

  it("detects an invented mixed-script token and preserves source terminology and Greek notation", () => {
    expect(quizTextIssue({ ...distinct, explanation: "Tác dụng của sợi Aδ." }, "Mô tả tác dụng của sợi Aδ.")).toBeUndefined();
    expect(quizTextIssue({ ...distinct, explanation: "Sותר là một lựa chọn." }, "Mô tả tủy răng.")).toContain("Sותר");
    expect(quizTextIssue({ ...distinct, explanation: "Sותר là một ký hiệu." }, "Ký hiệu Sותר có ở nguồn.")).toBeUndefined();
    expect(quizTextIssue({ ...distinct, explanation: "Các đáp án nhiễu либо đổi điều kiện." }, "Tài liệu tiếng Việt.")).toContain("либо");
    expect(quizTextIssue({ ...distinct, explanation: "/^Phương án đúng nêu điều kiện đã cho.$/" }, "Nội dung nguồn."))
      .toContain("biểu thức chính quy");
  });

  it("flags the recorded pulpal test and certainty errors while keeping valid comparison language", () => {
    const source = "Thử nghiệm tủy: (-). X-quang: dây chằng vùng chóp giãn rộng.";
    const flawed = { ...distinct, clinicalCase: "Người bệnh không đáp ứng thử tủy bằng gõ.",
      optionExplanations: ["Thử tủy âm tính không phù hợp với tủy còn sống."] };
    const issue = quizTextIssue(flawed, source, true);
    expect(issue).toContain("Ca gọi gõ là phép thử cảm giác tủy");
    expect(issue).toContain("loại trừ tủy còn sống");
    expect(quizTextIssue(flawed, source)).toBeUndefined();
    const clean = { ...flawed, clinicalCase: "Thử tủy âm tính. X-quang thấy dây chằng vùng chóp giãn rộng.",
      optionExplanations: ["Thử tủy âm tính gợi ý hoại tử. Gõ khảo sát đáp ứng đau vùng quanh chóp."] };
    expect(quizTextIssue(clean, source, true)).toBeUndefined();
    expect(quizTextIssue({ ...clean, optionExplanations: ["Thử tủy âm tính mâu thuẫn với tủy sống khỏe mạnh."] }, source, true))
      .toContain("loại trừ tủy còn sống");
    expect(quizTextIssue({ ...clean, options: ["Có áp trứng quanh chóp", ...clean.options.slice(1)] }, source, true))
      .toContain("sai thuật ngữ");
    expect(quizTextIssue({ ...clean, explanation: "Kết quả thử nghiệm tủy (gõ, lạnh, điện)." }, source, true))
      .toContain("Lời giải xếp gõ vào thử nghiệm cảm giác tủy");
    expect(quizTextIssue({ ...clean, options: ["Gõ ngang đau hơn gõ dọc", ...clean.options.slice(1)],
      optionExplanations: ["Đây là kết quả thử nghiệm tủy, không phải phát hiện thực thể."] }, source, true))
      .toContain("Lời giải xếp gõ vào thử nghiệm cảm giác tủy");
  });

  it("flags an instruction about counting authored items without flagging a source claim about counting", () => {
    const claim = "Hai cơn đau cần được tính riêng theo khoảng cách giữa các cơn.";
    const instruction = "Hai câu hỏi về cùng tiền đề phân loại chỉ tính một.";
    expect(quizTextIssue({ ...distinct, explanation: `${claim} ${instruction}` }, claim)).toContain("chỉ dẫn biên soạn");
    expect(quizTextIssue({ ...distinct, explanation: "Khi hỏi chẩn đoán tủy, các lựa chọn đều là chẩn đoán tủy." }, claim))
      .toContain("chỉ dẫn biên soạn");
    expect(quizTextIssue({ ...distinct, explanation: claim }, claim)).toBeUndefined();
    expect(quizTextIssue({ ...distinct, explanation: instruction }, instruction)).toBeUndefined();
    expect(quizTextIssue({ ...distinct, explanation: "Mỗi đáp án phải nêu rõ cả hai trục." }, claim)).toContain("chỉ dẫn biên soạn");
    expect(quizTextIssue({ ...distinct, explanation: "Khung hiển thị sẽ ghép thành phương án đúng." }, claim))
      .toContain("chỉ dẫn biên soạn");
    expect(quizTextIssue({ ...distinct, optionExplanations: ["choices[2].why đã sửa: giữ giới hạn suy luận."] }, claim))
      .toContain("chỉ dẫn biên soạn");
    expect(quizTextIssue({ ...distinct, clinicalCase: "Ca có dữ kiện viêm tủy theo trang 3, đồng thời người học nêu tên một chẩn đoán khác." }, claim))
      .toContain("chỉ trang nguồn");
  });

  it("requires a clinical decision when a single-best key copies the vignette", () => {
    const vignette = "Vùng chóp có phản ứng nhẹ, dây chằng hơi giãn rộng trên phim.";
    const item = { ...distinct, clinicalCase: vignette, options: [vignette, "Dấu hiệu khác", "Kết luận khác"],
      correctOptionIds: [0], responseType: "single_best" as const };
    expect(quizTextIssue(item, vignette)).toContain("nhắc nguyên văn dữ kiện");
    expect(quizTextIssue({ ...item, options: ["Cần thêm căn cứ để phân loại tình trạng quanh chóp.", ...item.options.slice(1)] }, vignette))
      .toBeUndefined();
  });

  it("retains the full apical inference boundary through a clinical choice repair", () => {
    const source = "Đau tự nhiên thành cơn. X-quang: vùng chóp phản ứng nhẹ.";
    const item = { ...distinct, correctOptionIds: [0], options: [
      "Gợi ý viêm tủy không hồi phục có triệu chứng; chưa đủ căn cứ khẳng định viêm quanh chóp nặng hoặc áp xe cấp.",
      "Viêm tủy có hồi phục; mô quanh chóp bình thường.",
      "Tủy hoại tử; áp xe quanh chóp cấp.",
    ] };
    expect(quizTextIssue(item, source, true, true)).toContain("giới hạn phân loại quanh chóp nói chung");
    expect(quizTextIssue({ ...item, options: [
      "Gợi ý viêm tủy không hồi phục có triệu chứng; chưa đủ căn cứ phân loại tình trạng quanh chóp.", ...item.options.slice(1),
    ] }, source, true, true)).toBeUndefined();
  });
});
