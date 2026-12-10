import { describe, expect, it } from "vitest";
import { newOptionOrders } from "./attempt-order";
import { scoreQuiz } from "./quiz";
import type { LegacyQuizQuestion } from "./types";

describe("attempt option order", () => {
  it.each(["Vitamin C và các chất khác", "Nhiệt học và cơ học", "Đã có triệu chứng chưa và có tiếp xúc"])(
    "shuffles Vietnamese phrases without changing stable keys — %s", (option) => {
      for (const text of [option, option.normalize("NFD")]) {
        const question: LegacyQuizQuestion = { question: "Mục nào phù hợp?", options: [text, "Một ý khác", "Ý thứ ba", "Ý thứ tư"],
          answer: 0, explanation: "Theo nội dung bài.", sourceExcerpt: "Ví dụ", startPage: 1, endPage: 1 };
        const [order] = newOptionOrders([question], [[0, 1, 2, 3]]);
        expect(order).not.toEqual([0, 1, 2, 3]);
        expect(scoreQuiz([question], [[order[order.indexOf(0)]]])).toBe(1);
      }
    });
  it.each(["Ý A hoặc B.", "a and b", "A&B"])("keeps actual choice references stable — %s", (option) => {
    const question: LegacyQuizQuestion = { question: "Chọn ý đúng", options: ["Ý thứ nhất", "Ý thứ hai", option, "Ý khác"],
      answer: 2, explanation: "Liên kết với nhãn gốc.", sourceExcerpt: "Ví dụ", startPage: 1, endPage: 1 };
    expect(newOptionOrders([question], [[0, 1, 2, 3]])[0]).toEqual([0, 1, 2, 3]);
  });
  it("changes display positions while retaining stable scoring IDs", () => {
    const question: LegacyQuizQuestion = { question: "Which option is correct?", options: ["A", "B", "C", "D"],
      answer: 2, explanation: "C is correct.", sourceExcerpt: "source", startPage: 1, endPage: 1 };
    const order = newOptionOrders([question])[0];
    expect([...order].sort()).toEqual([0, 1, 2, 3]);
    expect(newOptionOrders([question], [order])[0]).not.toEqual(order);
    expect(scoreQuiz([question], [[order[order.indexOf(2)]]])).toBe(1);
  });
  it("preserves legacy letter-linked options instead of changing their meaning", () => {
    const question: LegacyQuizQuestion = { question: "Các lựa chọn nào đúng?", options: ["Ý thứ nhất", "Ý thứ hai", "A và B", "Không đúng"],
      answer: 2, explanation: "Liên kết với nhãn gốc.", sourceExcerpt: "source", startPage: 1, endPage: 1 };
    expect(newOptionOrders([question], [[0, 1, 2, 3]])[0]).toEqual([0, 1, 2, 3]);
  });
});
