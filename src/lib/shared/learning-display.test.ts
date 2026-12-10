import { describe, expect, it } from "vitest";
import { displayQuestionExplanation } from "./learning-navigation";

describe("reader explanation citations", () => {
  it("renders unresolved PDF block references without fabricating page links", () => {
    for (const [raw, visible] of [
      ["Theo p4b2, giữ điều kiện.", "Theo tài liệu, giữ điều kiện."],
      ["Nguồn p6b3–p6b7 chỉ nêu A.", "Nguồn chỉ nêu A."],
      ["Sai vì p6b7s2 không nêu B.", "Sai vì tài liệu không nêu B."],
      ["p7b1–p7b2 mô tả A theo p7b1.", "Tài liệu mô tả A theo tài liệu."],
      ["Mẫu p7b1, nhóm Xp7b1 nêu A theo p7b1a.", "Mẫu p7b1, nhóm Xp7b1 nêu A theo p7b1a."],
    ]) {
      expect(displayQuestionExplanation(raw)).toBe(visible);
      expect(displayQuestionExplanation(visible)).toBe(visible);
    }
  });

  it("normalizes explicit E citations while preserving the authored relationship", () => {
    const examples = [
      ["Theo E39-E40, lợi dính bám chặt vào màng xương, vững chắc và đàn hồi.",
        "Theo tài liệu, lợi dính bám chặt vào màng xương, vững chắc và đàn hồi."],
      ["Theo E41 và E27–E28, đường ranh giới lợi-niêm mạc phân định hai vùng này.",
        "Theo tài liệu, đường ranh giới lợi-niêm mạc phân định hai vùng này."],
      ["Theo E154–E155, biểu mô nối không sừng hóa, dày 3-4 lớp sớm và tăng theo tuổi.",
        "Theo tài liệu, biểu mô nối không sừng hóa, dày 3-4 lớp sớm và tăng theo tuổi."],
      ["Độ sâu là 2–3 mm (nguồn: E30; E34-E38).", "Độ sâu là 2–3 mm (nguồn: tài liệu PDF)."],
      ["Quan hệ này đúng theo E41, E27-E28; giữ điều kiện của nguồn.",
        "Quan hệ này đúng theo tài liệu; giữ điều kiện của nguồn."],
      ["Ngreso ghi men răng có khoảng 96% chất vô inorganic (nguồn: E30).",
        "Nguồn ghi men răng có khoảng 96% chất vô cơ (nguồn: tài liệu PDF)."],
    ];
    for (const [input, expected] of examples) {
      expect(displayQuestionExplanation(input)).toBe(expected);
      expect(displayQuestionExplanation(expected)).toBe(expected);
    }
  });

  it("preserves ambiguous medical identifiers and bare parenthetical codes", () => {
    for (const text of [
      "Đái tháo đường (E11-E14) được phân loại theo ICD-10.",
      "Mã E11.9 và E14.9 cần được giữ nguyên.",
      "Theo ICD-10 E11-E14, cần xác định đúng mã bệnh.",
      "Theo E11.9, phân nhóm này có mã thập phân.",
      "Vitamin E và prostaglandin E1, E2 là các thuật ngữ cần giữ.",
      "Nguồn: E11.9 là mã được dẫn trong đoạn này.",
      "Biểu mô không sừng hóa (E154).",
      "Các số đo là 2–3 mm, 1,8 mm và 0,69 mm.",
    ]) expect(displayQuestionExplanation(text)).toBe(text);
  });
});
