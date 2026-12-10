import { describe, expect, it } from "vitest";
import { questionGroups } from "@/lib/shared/learning-navigation";
import type { DocumentSection, QuizQuestionV2 } from "@/lib/shared/types";
import { otherQuizGaps, quizPracticeNavigation } from "./quiz-practice-navigation";

it("separates missing supporting objectives from the essential queue, including when it is empty", () => {
  const learningObjectives = ["asked", "essential", "supporting"].map(id =>
    ({ id, concept: id, objective: id, sourceExcerpt: "test", family: "conceptual" }));
  const educationalCoverage = { status: "incomplete" as const, planned: 3, covered: 1, remaining: [learningObjectives[1]] };
  const result = { learningObjectives, educationalCoverage, assessedObjectiveIds: ["asked"] };
  expect(otherQuizGaps(result)).toEqual([learningObjectives[2]]);
  expect(otherQuizGaps({ ...result, assessedObjectiveIds: ["asked", "essential"],
    educationalCoverage: { ...educationalCoverage, remaining: [], covered: 2 } })).toEqual([learningObjectives[2]]);
  expect(otherQuizGaps({ ...result, assessedObjectiveIds: undefined })).toEqual([]);
  expect(otherQuizGaps({ ...result, learningObjectives: learningObjectives.slice(0, 2) })).toEqual([]);
  expect(otherQuizGaps(null)).toEqual([]);
});

const diagnosis = "Viêm tủy có hồi phục";
const theoryTopic = "Cấu tạo tủy răng";
const sections: DocumentSection[] = [
  { id: "diagnosis", title: diagnosis, startPage: 23, endPage: 24, source: "outline" },
  { id: "anatomy", title: "Giải phẫu răng", startPage: 25, endPage: 27, source: "outline" },
];
const question: QuizQuestionV2 = {
  id: "clinical", responseType: "single_best", selectionCount: null, questionFamily: "differential",
  cognitiveDemand: "apply", difficulty: "intermediate", sectionId: "diagnosis", subtopic: diagnosis,
  question: "Chẩn đoán nào phù hợp nhất?", options: [diagnosis, "Viêm tủy không hồi phục có triệu chứng"],
  correctOptionIds: [0], explanation: "Đau hết sau khi bỏ kích thích.", optionExplanations: ["Phù hợp", "Không phù hợp"],
  sourceExcerpt: "Cơn đau chấm dứt khi bỏ kích thích.", startPage: 24, endPage: 24,
};

describe("quiz practice navigation", () => {
  it.each<Partial<QuizQuestionV2>>([
    { assessmentCategory: "clinical" },
    { clinicalCase: "Người bệnh đau khi uống nước lạnh, hết đau ngay sau đó." },
    { grounding: "clinical_research" },
  ])("hides the keyed diagnosis in a clinical chapter and item before grading (%o)", (clinical) => {
    const questions = [{ ...question, ...clinical }];
    const groups = questionGroups(questions, sections);
    const practice = quizPracticeNavigation(questions, groups, 0, diagnosis, false);

    expect(practice.groups[0].title).toBe("Bài 1");
    expect(practice.group.startPage).toBe(23);
    expect(practice.groupTopics).toEqual([]);
    expect(practice.selectedTopic).toBe("");
    expect(practice.visibleItems).toMatchObject([{ index: 0, topic: undefined }]);

    const review = quizPracticeNavigation(questions, groups, 0, "", true);
    expect(review.groups[0].title).toBe(diagnosis);
    expect(review.groupTopics.map(([, label]) => label)).toEqual([diagnosis]);
    expect(review.visibleItems).toMatchObject([{ index: 0, topic: diagnosis }]);
    expect(questions[0].subtopic).toBe(diagnosis);
    expect(questions[0].correctOptionIds).toEqual([0]);
  });

  it("uses neutral filters for a mixed chapter even when a theory topic gives away the case", () => {
    const questions: QuizQuestionV2[] = [
      { ...question, assessmentCategory: "clinical" },
      { ...question, id: "theory", assessmentCategory: "theory" },
    ];
    const groups = questionGroups(questions, sections);
    const practice = quizPracticeNavigation(questions, groups, 0, "", false);
    expect(practice.groupTopics.map(([, label]) => label)).toEqual(["Tình huống lâm sàng", "Lý thuyết"]);
    expect(practice.visibleItems.map(({ topic }) => topic)).toEqual([undefined, undefined]);

    const [clinicalFilter] = practice.groupTopics[0];
    const filtered = quizPracticeNavigation(questions, groups, 0, clinicalFilter, false);
    expect(filtered.visibleItems.map(({ index }) => index)).toEqual([0]);
  });

  it("keeps theory chapter topics and restores the saved theory filter from previous versions", () => {
    const questions: QuizQuestionV2[] = [
      { ...question, id: "theory", assessmentCategory: "theory", sectionId: "anatomy", subtopic: theoryTopic },
      { ...question, id: "other", assessmentCategory: "theory", sectionId: "anatomy", subtopic: "Mạch máu tủy" },
    ];
    const groups = questionGroups(questions, sections);
    const practice = quizPracticeNavigation(questions, groups, 0, theoryTopic, false);
    expect(practice.group.title).toBe("Giải phẫu răng");
    expect(practice.groupTopics.map(([, label]) => label)).toEqual([theoryTopic, "Mạch máu tủy"]);
    expect(practice.visibleItems).toMatchObject([{ index: 0, topic: theoryTopic }]);
  });
});
