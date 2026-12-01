import { expect, it } from "vitest";
import { medicalAssessmentContext, selectMedicalProfiles } from "./medical-context";
import { MEDICAL_CALIBRATION } from "./medical-calibration";
import { questionGroups, sourcePlacement, withoutModelPageCitations } from "./learning-navigation";
import type { QuizQuestionV2 } from "./types";

it("routes a real lesson before generic clinical signals and limits injected context", () => {
  const source = "Tủy răng có mạch máu. Viêm tủy có triệu chứng; các phương pháp điều trị và xét nghiệm cần điều kiện.";
  const profiles = selectMedicalProfiles(source, "BÀI 7: BỆNH LÝ TỦY RĂNG");
  expect(profiles[0].id).toBe("endodontics");
  expect(profiles.length).toBeLessThanOrEqual(3);
  expect(selectMedicalProfiles(source.normalize("NFD"), "BỆNH LÝ TỦY RĂNG")).toEqual(profiles);
  const context = medicalAssessmentContext(source, "BỆNH LÝ TỦY RĂNG");
  expect(context).toContain("HTMM");
  expect(context).not.toContain("OpenStax Biology");
  expect(context).not.toContain("PDF 159–160");
  expect(medicalAssessmentContext("Men phủ ngà thân răng; xê măng phủ ngà chân răng.", "GIẢI PHẪU RĂNG"))
    .not.toContain("PDF 9–11");
  expect(context.length).toBeLessThan(6000);
  expect(selectMedicalProfiles("Factory method patterns build objects with inheritance", "Software")).toEqual([]);
  expect(MEDICAL_CALIBRATION.every((c) => c.options.length === 4 && c.correct.length > 0 && c.correct.length < 4 && c.source && c.defect)).toBe(true);
});

it("keeps actual lesson ownership across transport chunks, legacy questions and unassigned items", () => {
  const q = (page: number, sectionId?: string) => ({ startPage: page, endPage: page, sectionId } as QuizQuestionV2);
  const sections = [{ id: "lesson", title: "Bài 7: Tủy răng", startPage: 159, endPage: 168, source: "heading" as const }];
  expect(questionGroups([q(159, "lesson"), q(165), q(190)], sections)).toEqual([
    { id: "lesson", title: "Bài 7: Tủy răng", startPage: 159, indices: [0, 1] },
    { id: "unassigned", title: "Câu hỏi chưa có bài xác định", startPage: 190, indices: [2] },
  ]);
  const placement = sourcePlacement("Page 159\n1. Cấu tạo\nTủy chứa mạch máu.\nPage 160\n2. Chức năng\nTủy dẫn truyền cảm giác.", "Tủy dẫn truyền cảm giác.", 159, 168);
  expect(placement).toMatchObject({ startPage: 160, endPage: 160, subtopic: "2. Chức năng" });
  const repeated = "Page 159\n1. Cấu tạo\nTủy chứa mạch máu.\nPage 160\n2. Chức năng\nTủy chứa mạch máu.\nPage 161\nTủy dẫn truyền cảm giác.";
  const cited = sourcePlacement(repeated, "Tủy chứa mạch máu.", 159, 168, "E6-E8");
  expect(cited).toMatchObject({ startPage: 160, endPage: 161, subtopic: "2. Chức năng" });
  expect(cited.sourceLocations?.map((location) => location.startPage)).toEqual([160, 161]);
  expect(withoutModelPageCitations("Có 28–32 răng (Nguồn: Răng Hàm Mặt, bài 1, PDF 9–11)."))
    .toBe("Có 28–32 răng.");
  expect(withoutModelPageCitations("Có 28–32 răng (theo giáo trình)." )).toBe("Có 28–32 răng (theo giáo trình).");
});

it("does not turn numbered learning objectives into a question's content heading", () => {
  const source = "Page 159\nSau khi học xong sinh viên có khả năng:\n1. Trình bày nguyên nhân của bệnh lý tủy răng\n2. Nêu các triệu chứng trong bài\n4. Trình bày triệu chứng, chẩn đoán và điều trị tủy hoại tử\nTủy răng nằm trong buồng kín không giãn nở.\n1. Một số đặc điểm giải phẫu mô học và sinh lý tủy\nMạch máu qua lỗ hẹp nên dinh dưỡng tủy bị ảnh hưởng.\nMỤC TIÊU\nPage 160\nMạch máu nuôi dưỡng các thành phần sống.";
  const placement = sourcePlacement(source, "Tủy răng nằm trong buồng kín không giãn nở.", 159, 160, "E6,E8");
  expect(placement.subtopic).toBe("1. Một số đặc điểm giải phẫu mô học và sinh lý tủy");
  expect(sourcePlacement(source, "Tủy răng nằm trong buồng kín không giãn nở.", 159, 160).subtopic).toBeUndefined();
  expect(sourcePlacement(source, "Mạch máu nuôi dưỡng các thành phần sống.", 159, 160).subtopic).toBe(placement.subtopic);
  expect(sourcePlacement("Page 1\n1. Phân tích kết quả\nKết quả cần được đối chiếu với nguồn.", "Kết quả cần được đối chiếu với nguồn.", 1, 1).subtopic)
    .toBe("1. Phân tích kết quả");
});

it("locates legacy evidence IDs after retaining short source continuations", () => {
  const source = "Page 162\n1. Khám bệnh\nCần quan sát khi thăm\nkhám.\nPage 163\n4.1.4. Điều trị\nChụp tủy phải đảm bảo vô\nkhuẩn.\n4.2. Viêm tủy không hồi phục";
  const placement = sourcePlacement(source, "Chụp tủy phải đảm bảo vô\nkhuẩn.", 162, 163, "E6");
  expect(placement).toMatchObject({ startPage: 163, endPage: 163, subtopic: "4.1.4. Điều trị",
    sourceLocations: [{ startPage: 163, endPage: 163, excerpt: "Chụp tủy phải đảm bảo vô\nkhuẩn." }] });
});
