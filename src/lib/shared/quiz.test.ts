import { describe, expect, it } from "vitest";
import { excludeRepeatedQuizTasks, scoreQuiz, selectCoveredQuestions, selectQuizPublication, validateQuestions, validateAuthoredClinicalDetails } from "./quiz";
import type { MapRecord, QuizQuestionV2 } from "./types";

const source = "Learning requires spaced practice and timely feedback about mistakes.";
const question = (index: number) => ({ question: `What does this passage say about learning concept ${index}?`,
  options: ["Spaced practice", "No practice", "Random guessing", "No feedback"], answer: 0,
  explanation: "The passage directly names spaced practice as useful.", source_excerpt: "spaced practice" });

describe("source-backed quiz", () => {
  it("validates options, answer and an exact source excerpt", () => {
    expect(validateQuestions([question(1)], source, 1, 1, 2)[0].startPage).toBe(1);
    expect(() => validateQuestions([{ ...question(1), source_excerpt: "invented passage" }], source, 1, 1, 2)).toThrow();
  });
  it("chooses questions across the document and scores deterministically", () => {
    const maps = Array.from({ length: 8 }, (_, index) => ({ chunkIndex: index,
      questions: validateQuestions([question(index)], source, 1, index + 1, index + 1) })) as MapRecord[];
    const chosen = selectCoveredQuestions(maps, 4);
    expect(chosen).toHaveLength(4);
    expect(chosen[0].startPage).toBeLessThan(chosen.at(-1)!.startPage);
    expect(scoreQuiz(chosen, [0, 0, 1, 0])).toBe(3);
    expect(() => scoreQuiz(chosen, [0])).toThrow();
  });
  it("distinguishes shared stems from repeated complete learning tasks", () => {
    const first = validateQuestions([question(1)], source, 1, 1, 2)[0];
    const second = { ...first, id: "different-concept", options: ["Timely feedback", "Delayed feedback", "No feedback", "Random feedback"] };
    const maps = [{ schema: 3, questions: [first] }, { schema: 3, questions: [second] }] as MapRecord[];
    expect(selectCoveredQuestions(maps, 2)).toHaveLength(2);
    const sameTask = { ...first, id: "shuffled-copy", options: [...first.options].reverse(), answer: 3 };
    expect(() => selectCoveredQuestions([{ schema: 3, questions: [first, sameTask] }] as MapRecord[], 2)).toThrow(/Repeated/);
    const otherCase = { ...first, clinicalCase: "A different source-backed case changes the question's conditions." };
    expect(selectCoveredQuestions([{ schema: 3, questions: [first, otherCase] }] as MapRecord[], 2)).toHaveLength(2);
  });
  it("collapses same-source question variants and withholds conflicting answer keys", () => {
    const first = validateQuestions([question(1)], source, 1, 1, 2)[0];
    const variant = { ...first, options: ["Guessing", "Spaced practice", "One attempt", "No feedback"] as typeof first.options, answer: 1 };
    const differentSource = { ...variant, sourceExcerpt: "timely feedback", answer: 2 };
    const maps = [{ chunkIndex: 0, questions: [first, variant, differentSource] }] as MapRecord[];
    expect(selectQuizPublication(maps)).toEqual({ questions: [first, differentSource], conflictingStems: 0 });
    const otherKey = { ...first, answer: 2 };
    expect(selectQuizPublication([{ ...maps[0], questions: [...maps[0].questions!, otherKey] }]))
      .toEqual({ questions: [differentSource], conflictingStems: 1 });
  });
});

it("keeps different tasks and conditions while catching a repaired copy with the same sourced decision", () => {
  const item: QuizQuestionV2 = {
    id: "prior", question: "Hai nhóm được theo dõi. Ngoài ra, điều kiện để đo mẫu A là gì?",
    responseType: "single_best", selectionCount: null, cognitiveDemand: "understand", difficulty: "intermediate",
    questionFamily: "conceptual", options: ["Hiệu chuẩn.", "Giảm nhiệt", "Thay thiết bị"],
    correctOptionIds: [0], explanation: "Đo sau hiệu chuẩn.", optionExplanations: ["Đúng quy trình.", "Sai điều kiện.", "Sai điều kiện."],
    sourceExcerpt: "Mẫu A đo sau hiệu chuẩn.", startPage: 2, endPage: 2,
    sourceLocations: [{ startPage: 2, endPage: 2, spanId: "p2b1", excerpt: "Mẫu A đo sau hiệu chuẩn." }],
  };
  const copy = { ...item, id: "copy", question: "Nhóm A và B được theo dõi. Ngoài ra, điều kiện để đo mẫu A là gì?",
    options: ["Giảm nhiệt", "Hiệu chuẩn", "Thay thiết bị"], correctOptionIds: [1] };
  const caseTask = { ...copy, id: "other-case", clinicalCase: "Mẫu A được giữ kín." };
  const condition = { ...copy, id: "condition", question: "Khi dùng quy trình B, điều kiện để đo mẫu A là gì?" };
  const otherSource = { ...copy, id: "source", sourceLocations: [{ ...item.sourceLocations![0], spanId: "p2b2" }] };
  const otherTask = { ...copy, id: "other-task", question: "Điều kiện để đo mẫu B là gì?" };
  expect(excludeRepeatedQuizTasks([copy, caseTask, condition, otherSource, otherTask], [item]))
    .toEqual([caseTask, condition, otherSource, otherTask]);
  const verified = { ...copy, objectiveId: "same-source", verificationStatus: "repaired" as const };
  expect(excludeRepeatedQuizTasks([verified, copy], [item], true)).toEqual([verified]);
  expect(excludeRepeatedQuizTasks([verified], [{ ...item, objectiveId: "already-covered" }], true)).toEqual([]);
  expect(excludeRepeatedQuizTasks([{ ...verified, verificationStatus: undefined }], [item], true)).toEqual([]);
});

it("checks authored clinical details while allowing an explained, source-based wrong quantity", () => {
  const clinicalSource = "Nha khoa nghiên cứu răng và tủy răng. Đoạn ví dụ ghi ibuprofen 200 mg trong 2 ngày.";
  const candidate = { question: "Đối chiếu dữ kiện ghi trong đoạn ví dụ?", options: ["Ibuprofen 200 mg.", "Ibuprofen 400 mg."],
    correctOptionIds: [0], explanation: "Dữ kiện đúng là ibuprofen 200 mg trong 2 ngày.",
    optionExplanations: ["Nguồn ghi ibuprofen 200 mg.", "400 mg không khớp dữ kiện 200 mg của nguồn."],
    clinicalCase: "Đoạn tài liệu ghi ibuprofen 200mg trong 2 ngày." };
  expect(() => validateAuthoredClinicalDetails(clinicalSource, candidate)).not.toThrow();
  for (const field of ["question", "explanation", "clinicalCase", "knowledgeTarget", "assessmentObjective"] as const) {
    expect(() => validateAuthoredClinicalDetails(clinicalSource, { ...candidate, [field]: "Bệnh nhân dùng warfarin 100 mg." })).toThrow(/invented a clinical/);
  }
  expect(() => validateAuthoredClinicalDetails(clinicalSource, { ...candidate, clinicalCase: "Bệnh nhân dùng ibuprofen 400 mg." })).toThrow();
  expect(() => validateAuthoredClinicalDetails(clinicalSource, { ...candidate, optionExplanations: ["Warfarin 100 mg được dùng.", candidate.optionExplanations[1]] })).toThrow();
  // A source-supported comparison of counts has no new drug/dose/duration.
  expect(() => validateAuthoredClinicalDetails(clinicalSource, { ...candidate, clinicalCase: "So sánh hai nhóm có 20 và 32 răng." })).not.toThrow();
});
