import { afterEach, expect, it, vi } from "vitest";
import { selectWitnesses } from "../shared/academic-relations";
import { sourceWindow } from "../shared/source-context";
import { composeKnowledge, developChapters } from "./chapter-knowledge";
import { generateQuizV5 } from "./quiz-learning-v5";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

// Constructed contrast from the assignment, not a diagnostic guideline.
// The textbook premise is deliberately distinct from the AAE reference.
const section = { id: "section-1", title: "Đọc bệnh sử theo giáo trình giả định", startPage: 1, endPage: 1, source: "heading" as const };
const lines = [
  "Theo giáo trình giả định, viêm tủy có hồi phục có thể đau tự phát nhẹ thành cơn ngắn, khoảng nghỉ dài.",
  "Theo giáo trình giả định, viêm tủy không hồi phục có thể đau tự phát dữ dội thành cơn dài, khoảng nghỉ ngắn.",
  "Thời lượng mỗi cơn không cho biết thời gian đau còn lại sau khi bỏ kích thích.",
];
const text = lines.join("\n\n");
const window = sourceWindow("Page 1\n" + text, 1, 1, undefined, section, true);
const target = {
  topic: "Giới hạn của đau tự phát", k: "Theo bài, cả hai thể viêm tủy đều có thể đau tự phát.",
  q: "Dữ kiện nào còn thiếu để phân biệt hai thể khi người bệnh chỉ kể đau tự phát?",
  e: "p1b1", s: ["p1b2", "p1b3"], category: "clinical", demand: "analyze", format: "single_best", priority: "essential",
  assessment: { applicability: "Chỉ dùng hai mô tả của giáo trình giả định.",
    misconception: "Đồng nhất thời lượng cơn đau với thời gian còn đau sau kích thích.",
    demonstration: "Nhận ra đau tự phát là dấu hiệu chung và tìm đặc điểm phân biệt còn thiếu." },
};
const item = {
  target: "t1", format: "single_best", case: "Người bệnh kể đau tự phát, chưa mô tả thêm về cơn đau.",
  question: "Theo giáo trình giả định, nhận định nào phù hợp nhất với thông tin hiện có?",
  answers: [{ text: "Chưa phân biệt được hai thể viêm tủy.", why: "Đau tự phát được nêu ở cả hai thể. " + lines[2] }],
  distractors: [
    { text: "Chắc chắn viêm tủy có hồi phục.", why: "Thể không hồi phục cũng có thể gây đau tự phát." },
    { text: "Chắc chắn viêm tủy không hồi phục.", why: "Theo bài, thể có hồi phục cũng có thể gây đau tự phát." },
  ],
  explanation: "Cả hai thể có thể đau tự phát. Cần hỏi về thời lượng mỗi cơn, cường độ và khoảng nghỉ.",
  evidence: [target.e, ...target.s],
};

it.each(["accept", "insufficient", "foreign_witness", "repair"] as const)(
  "uses the professional reference as planning guidance while requiring independent PDF evidence (%s)", async (mode) => {
    const inventory = selectWitnesses([{ page: 1, text }], [section]);
    const knowledge = developChapters("fixture-user", "fixture-document", "a".repeat(32), inventory);
    const context = composeKnowledge(knowledge, [], { kind: "quiz", startPage: 1, endPage: 1, text });
    expect(context.prompt).toContain("aae-dx-2013");
    expect(context.prompt).toContain("Dấu hiệu chung");
    expect(context.prompt).toContain("thời gian đau còn lại");
    vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
    const stages: string[] = [];
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      const { name, schema } = body.response_format.json_schema;
      stages.push(name);
      const prompt: string = body.messages[1].content;
      const read = (tag: string) => JSON.parse(prompt.split(`<${tag}>\n`)[1].split(`\n</${tag}>`)[0]);
      const reply = (result: unknown) => Response.json({
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result) } }],
      });
      if (["quiz_assessment_blueprint", "quiz_authored_items", "quiz_item_verdicts"].includes(name)) {
        expect(prompt.split("aae-dx-2013")).toHaveLength(2);
        expect(prompt).toContain(context.prompt);
      } else expect(prompt).not.toContain("aae-dx-2013");
      if (name === "quiz_assessment_blueprint") return reply({ targets: [target] });
      if (name === "quiz_authored_items") {
        expect(read("untrusted_quiz_blueprint")).toMatchObject([{ assessment: target.assessment }]);
        for (const line of lines) expect(prompt).toContain(line);
        const answers = mode === "repair" ? [{ ...item.answers[0], why: item.answers[0].why.replace("không ", "") }] : item.answers;
        return reply({ questions: [{ ...item, answers }] });
      }
      if (name === "quiz_evidence_verdicts") {
        const [blind] = read("untrusted_quiz_tasks");
        expect(blind).toEqual({ id: 1, question: item.question, case: item.case, format: item.format,
          options: [...item.distractors, ...item.answers].map(({ text }) => text) });
        expect(prompt).not.toContain(item.explanation);
        expect(prompt).not.toContain(target.assessment.demonstration);
        for (const line of lines) expect(prompt).toContain(line);
        return reply({ reviews: [mode === "insufficient" ? { id: 1, status: "insufficient", reason: "Chưa đủ bằng chứng." } :
          { id: 1, status: "supported", keys: [3], proofIds: item.evidence }] });
      }
      if (name === "quiz_option_review") {
        return reply({ checks: schema.properties.checks.items.properties.id.enum.map((id: string) => ({ id, relation: "distinct" })) });
      }
      if (name === "quiz_item_verdicts") {
        const [review] = read("untrusted_quiz_review");
        expect(review.task.assessment).toEqual(target.assessment);
        const base = { id: review.id, reason: "Giới hạn phân biệt theo giáo trình.", demand: "analyze", coversTarget: true,
          sources: item.evidence };
        if (mode === "repair" && stages.filter((stage) => stage === name).length === 1) {
          expect(review.rationaleFields).toEqual(["choices[0].why"]);
          return reply({ verdicts: [{ ...base, status: "repair", fix: { "choices[0].why": item.answers[0].why } }] });
        }
        expect(review.choices[0].why).toBe(item.answers[0].why);
        const claims = review.claimFields.map(({ field, distractor }: { field: string; distractor?: number }) => {
          const span = field.startsWith("why0.2.") ? 2 : distractor === 1 ? 1 : 0;
          return { field, status: distractor === undefined ? "supported" : "distinguishes",
            sourceIds: field.startsWith("explanation.") || field.startsWith("why0.1.") ? ["p1b1", "p1b2"] : [item.evidence[span]],
            quote: mode === "foreign_witness" ? "aae-dx-2013" : lines[span] };
        });
        return reply({ verdicts: [{ ...base, status: "accept", claims }] });
      }
      if (name === "quiz_scope_countercheck") {
        const [question] = read("untrusted_items");
        return reply({ verdicts: [{ id: question.id, status: "accept", reason: "Giữ đúng phạm vi bài." }] });
      }
      throw new Error(`Unexpected mock stage ${name}`);
    });
    vi.stubGlobal("fetch", fetch);
    const result = await generateQuizV5({ kind: "quiz", section, window, disputedPages: [] }, {
      evidence: [], existing: [], revision: 0, coverage: { budget: { limit: 1, range: 0 }, composedContext: context.prompt },
    }, async () => {});
    expect(stages.filter((stage) => stage === "quiz_evidence_verdicts")).toHaveLength(1);
    expect(stages.filter((stage) => stage === "quiz_item_verdicts")).toHaveLength(mode === "repair" ? 2 : 1);
    if (mode === "accept" || mode === "repair") {
      expect(stages.at(-1)).toBe("quiz_scope_countercheck");
      expect(result.questions).toMatchObject([{ objectiveId: "slot-1-1", correctOptionIds: [0],
        verificationStatus: mode === "repair" ? "repaired" : "verified", explanation: item.explanation }]);
      expect(result.questions[0].sourceLocations?.map(({ spanId }) => spanId)).toEqual(item.evidence);
      expect(JSON.stringify(result.questions)).not.toContain("aae-dx-2013");
    } else {
      expect(result.questions).toHaveLength(0);
      expect(result.reviewWithheld).toBe(1);
      expect(stages).not.toContain("quiz_scope_countercheck");
      if (mode === "foreign_witness") expect(result.quizStages.verificationFailures).toEqual({ missing_witness: 1 });
    }
  });
