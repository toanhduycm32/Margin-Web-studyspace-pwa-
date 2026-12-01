import { describe, expect, it } from "vitest";
import type { QuizQuestionV2 } from "../shared/types";
import { sourceEvidence } from "../shared/source-evidence";
import { compileSourceClauseRepair, createSourceClauseCatalog, sourceClauseDigest, sourceClauseRepairIdentity,
  type SourceClausePlan, type SourceClauseStatement, type SourceClauseTarget } from "./source-clause-compiler";

// Synthetic source controls. No textbook-specific fact or answer is in the compiler.
const source = `Page 12
Khi điều kiện A xuất hiện, lượng chất B trong dịch C tăng cao.

Page 13
Hội đồng phân biệt trạng thái X và trạng thái Y ở người có điều kiện Z sau khi đã hồi phục.
Các triệu chứng để phân biệt hai tình trạng này là dựa vào dấu hiệu P và dấu hiệu Q.

Page 14
Mặc dù cấu trúc R đã được mô tả, có khả năng chúng hình thành trong giai đoạn S.
Bằng chứng cho điều này, tuy nhiên, hiện đang chưa đầy đủ.

Page 15
Vỏ ngoài bao quanh phần lõi của vật thể.`;
const question = (id = "q1"): QuizQuestionV2 => ({ id, responseType: "select_n", selectionCount: 2,
  questionFamily: "source_relation", cognitiveDemand: "understand", difficulty: "intermediate",
  question: "Những nhận định nào phù hợp với nguồn?", options: ["Lượng chất B tăng.", "Nồng độ chất B tăng.", "Lượng chất B giảm.", "Khẳng định khác."],
  correctOptionIds: [0, 1], explanation: "Phần giải thích đúng được giữ nguyên. Nồng độ chất B tăng.",
  optionExplanations: ["Giải thích A.", "Giải thích B.", "Giải thích C.", "Giải thích D."],
  sourceExcerpt: "Trích đoạn cũ.", startPage: 12, endPage: 15,
  clinicalCase: "Một người 37 tuổi có tình huống giả định; tuổi không phải một khẳng định trong nguồn." });
const catalog = () => createSourceClauseCatalog(source);
const statement = (kind: SourceClauseStatement["kind"]) => catalog().statements.find((s) => s.kind === kind)!;
const target = (overrides: Partial<SourceClauseTarget> = {}): SourceClauseTarget => ({ id: "measure", questionIndex: 0,
  field: "option", optionIndex: 1, evidenceIds: statement("trend").evidenceIds, ...overrides });
const plan = (parent: QuizQuestionV2[], targets: SourceClauseTarget[], edits?: SourceClausePlan["edits"]): SourceClausePlan => ({
  ...sourceClauseRepairIdentity(source, parent, targets),
  edits: edits ?? targets.map((t) => ({ targetId: t.id, statementId: statement("trend").id, operation: "state" })),
});

describe("source clause compiler", () => {
  it("builds opaque source operands with complete population and uncertainty instead of model labels", () => {
    expect(statement("trend")).toMatchObject({ condition: "điều kiện A xuất hiện", subject: "lượng chất B trong dịch C", direction: "tăng" });
    expect(statement("criteria").scope).toContain("người có điều kiện Z sau khi đã hồi phục");
    expect(statement("criteria").members?.map((m) => m.text)).toEqual(["dấu hiệu P", "dấu hiệu Q"]);
    expect(statement("uncertainty").text).toContain("có khả năng chúng hình thành");
    expect(statement("uncertainty").text).toContain("chưa đầy đủ");
    for (const s of catalog().statements) {
      expect(s.spans.every((span) => source.slice(span.start, span.end).length > 0)).toBe(true);
      expect(s.evidenceIds.every((id) => sourceEvidence(source).anchors.some((a) => a.id === id && !a.marker))).toBe(true);
    }
  });

  it("repairs the measure using source wording and preserves keys, case, siblings, and other rationale sentences", () => {
    const parent = [question(), question("q2")], original = structuredClone(parent);
    const explanationStart = parent[0].explanation.indexOf("Nồng độ");
    const targets = [target(), target({ id: "teaching", field: "explanation", optionIndex: undefined,
      span: { start: explanationStart, end: parent[0].explanation.length } })];
    const result = compileSourceClauseRepair(source, parent, targets, plan(parent, targets));
    expect(result.questions[0].options[1]).toBe(statement("trend").text);
    expect(result.questions[0].explanation).toBe("Phần giải thích đúng được giữ nguyên. " + statement("trend").text);
    expect(result.questions[0].correctOptionIds).toEqual([0, 1]);
    expect(result.questions[0].clinicalCase).toBe(parent[0].clinicalCase);
    expect(result.questions[1]).toBe(parent[1]);
    expect(parent).toEqual(original);
    expect(result.proofs[0].sourceSpans.map((s) => s.text).join(" ")).toContain("lượng chất B");
    expect(result.proofs[0].evidenceIds).toEqual(statement("trend").evidenceIds);
    expect(result.evidenceScope).toBe("admitted-source-transformations-only");
  });

  it("renders a grounded explicit contradiction without changing its false key or teaching it as true", () => {
    const parent = [question()], targets = [target({ optionIndex: 2 })];
    const request = plan(parent, targets, [{ targetId: "measure", statementId: statement("trend").id, operation: "opposite_trend" }]);
    expect(compileSourceClauseRepair(source, parent, targets, request).questions[0].options[2])
      .toBe("Khi điều kiện A xuất hiện, lượng chất B trong dịch C giảm.");
    const teaching = [target({ field: "explanation", optionIndex: undefined })];
    expect(() => compileSourceClauseRepair(source, parent, teaching, plan(parent, teaching, request.edits))).toThrow("FalseTeachingForbidden");
  });

  it("renders a scoped criterion task and keeps the explicit population on every membership relation", () => {
    const parent = [question()], criterion = statement("criteria");
    const targets = [target({ id: "scope", field: "question", optionIndex: undefined, evidenceIds: criterion.evidenceIds }),
      target({ id: "member", optionIndex: 0, evidenceIds: criterion.evidenceIds }), target({ id: "nonmember", optionIndex: 2, evidenceIds: criterion.evidenceIds })];
    const request = plan(parent, targets, [
      { targetId: "scope", statementId: criterion.id, operation: "criterion_question" },
      { targetId: "member", statementId: criterion.id, operation: "criterion_member", memberId: "M1" },
      { targetId: "nonmember", statementId: criterion.id, operation: "deny_criterion", memberId: "M2" },
    ]);
    const repaired = compileSourceClauseRepair(source, parent, targets, request).questions[0];
    expect(repaired.question).toContain("người có điều kiện Z sau khi đã hồi phục");
    expect(repaired.options[0]).toBe("dấu hiệu P là một tiêu chí được nêu trong phạm vi trên.");
    expect(repaired.options[2]).toBe("dấu hiệu Q không phải là tiêu chí được nêu trong phạm vi trên.");
    expect(repaired.correctOptionIds).toEqual(parent[0].correctOptionIds);
    const noScope = targets.slice(1);
    expect(() => compileSourceClauseRepair(source, parent, noScope, plan(parent, noScope, request.edits.slice(1)))).toThrow("UnboundCriterionScope");
  });

  it("keeps full uncertainty and prohibits negating a merely possible source statement", () => {
    const parent = [question()], uncertain = statement("uncertainty");
    const targets = [target({ field: "explanation", optionIndex: undefined, evidenceIds: uncertain.evidenceIds })];
    const request = plan(parent, targets, [{ targetId: "measure", statementId: uncertain.id, operation: "state" }]);
    expect(compileSourceClauseRepair(source, parent, targets, request).questions[0].explanation).toBe(uncertain.text);
    request.edits[0].operation = "opposite_trend";
    expect(() => compileSourceClauseRepair(source, parent, targets, request)).toThrow("IneligibleOperation");
    expect(createSourceClauseCatalog(source.replace("tăng cao", "có thể tăng cao")).statements.some((s) => s.kind === "trend")).toBe(false);
  });

  it.each(["text", "measure", "evidenceIds", "scope", "explanation"])("rejects a plan's arbitrary %s override", (key) => {
    const parent = [question()], targets = [target()], request = plan(parent, targets);
    Object.assign(request.edits[0], { [key]: "nồng độ / quan hệ không có trong nguồn" });
    expect(() => compileSourceClauseRepair(source, parent, targets, request)).toThrow("UnexpectedPlanField");
  });

  it.each(["compare", "rename_measure", "infer_cause", "drop_condition"])("does not expose the unsupported %s transform", (operation) => {
    const parent = [question()], targets = [target()], request = plan(parent, targets);
    Object.assign(request.edits[0], { operation });
    expect(() => compileSourceClauseRepair(source, parent, targets, request)).toThrow();
  });

  it("rejects unrelated citations, unknown E IDs, invented capsules and answer-key changes", () => {
    const parent = [question()], targets = [target()], request = plan(parent, targets);
    const unrelated = catalog().statements.find((s) => s.text.includes("Vỏ ngoài"))!;
    request.edits[0].statementId = unrelated.id;
    expect(() => compileSourceClauseRepair(source, parent, targets, request)).toThrow("UnrelatedSource");
    request.edits[0].statementId = "invented";
    expect(() => compileSourceClauseRepair(source, parent, targets, request)).toThrow("UnknownTargetOrStatement");
    const unknownEvidence = [target({ evidenceIds: [...target().evidenceIds, "E9999"] })];
    expect(() => compileSourceClauseRepair(source, parent, unknownEvidence, plan(parent, unknownEvidence))).toThrow("UnknownTargetEvidence");
    const falseOption = [target({ optionIndex: 2 })];
    expect(() => compileSourceClauseRepair(source, parent, falseOption, plan(parent, falseOption))).toThrow("WouldChangeAnswerKey");
  });

  it("binds an application statement allowlist even when another capsule overlaps its E lines", () => {
    const parent = [question()], trend = statement("trend");
    const literal = catalog().statements.find((s) => s.kind === "state" && s.evidenceIds.includes(trend.evidenceIds[0]))!;
    const targets = [target({ statementIds: [trend.id] })], request = plan(parent, targets);
    request.edits[0].statementId = literal.id;
    expect(() => compileSourceClauseRepair(source, parent, targets, request)).toThrow("IneligibleStatement");
  });

  it("invalidates source, full parent, target ranges and catalog changes", () => {
    const parent = [question()], targets = [target()], request = plan(parent, targets);
    expect(() => compileSourceClauseRepair(source + "\nNội dung nguồn mới.", parent, targets, request)).toThrow("StaleRepairIdentity");
    expect(() => compileSourceClauseRepair(source, [{ ...parent[0], clinicalCase: "Tình huống mới" }], targets, request)).toThrow("StaleRepairIdentity");
    expect(() => compileSourceClauseRepair(source, parent, [target({ optionIndex: 0 })], request)).toThrow("StaleRepairIdentity");
    expect(() => compileSourceClauseRepair(source, parent, targets, { ...request, catalogHash: "changed" })).toThrow("StaleRepairIdentity");
  });

  it("requires complete exactly-once coverage and disallows cutting a compound clause", () => {
    const parent = [question()], targets = [target()], request = plan(parent, targets);
    expect(() => compileSourceClauseRepair(source, parent, targets, { ...request, edits: [] })).toThrow("IncompleteTargetCoverage");
    parent[0].explanation = "Quan hệ A đúng, nhưng quan hệ B không có bằng chứng.";
    const partial = [target({ field: "explanation", optionIndex: undefined, span: { start: 0, end: 14 } })];
    expect(() => sourceClauseRepairIdentity(source, parent, partial)).toThrow("PartialSentenceTarget");
    expect(sourceClauseDigest(parent)).not.toBe(request.parentHash);
  });

  it("joins an interrupted source sentence across a page without discarding the condition", () => {
    const input = "Page 91\nKhi người có điều kiện đã hồi phục hoàn toàn,\n\nPage 92\nlượng thành phần K trong dịch L tăng cao.";
    const trend = createSourceClauseCatalog(input).statements.find((s) => s.kind === "trend")!;
    expect(trend.condition).toBe("người có điều kiện đã hồi phục hoàn toàn");
    expect(new Set(trend.spans.map((s) => s.page))).toEqual(new Set([91, 92]));
    expect(trend.evidenceIds.length).toBe(2);
  });

  it("retains preceding restrictions in a trend and its opposite instead of authorizing an isolated clause", () => {
    const prefix = "Chỉ xét các đối tượng thuộc nhóm Z. Trong phạm vi này chỉ áp dụng cho giai đoạn T.";
    const input = `Page 1\n${prefix}\nKhi điều kiện A xuất hiện, lượng chất B trong dịch C tăng cao.`;
    const scoped = createSourceClauseCatalog(input).statements.find((s) => s.kind === "trend")!;
    expect(scoped.requiredContext).toBe(prefix);
    expect(scoped.text).toBe(prefix + " Khi điều kiện A xuất hiện, lượng chất B trong dịch C tăng cao.");
    expect(scoped.evidenceIds).toHaveLength(2);
    const parent = [question()], targets = [target({ optionIndex: 2, evidenceIds: scoped.evidenceIds, statementIds: [scoped.id] })];
    const request = { ...sourceClauseRepairIdentity(input, parent, targets),
      edits: [{ targetId: targets[0].id, statementId: scoped.id, operation: "opposite_trend" }] };
    const result = compileSourceClauseRepair(input, parent, targets, request);
    expect(result.questions[0].options[2]).toBe(prefix + " Khi điều kiện A xuất hiện, lượng chất B trong dịch C giảm.");
    expect(result.proofs[0].sourceSpans.map((s) => s.text).join(" ")).toContain(prefix);
    expect(result.questions[0].correctOptionIds).toEqual(parent[0].correctOptionIds);
  });

  it("does not invert a trend isolated from an immediately preceding denial or uncertainty", () => {
    for (const prefix of ["Không thể kết luận từ dữ liệu hiện có.", "Bằng chứng cho quan hệ này chưa đầy đủ.",
      "Chỉ xét các đối tượng không có điều kiện Z."]) {
      const input = `${prefix} Khi điều kiện A xuất hiện, lượng chất B trong dịch C tăng cao.`;
      const entries = createSourceClauseCatalog(input).statements;
      expect(entries.some((s) => s.kind === "trend")).toBe(false);
      expect(entries.find((s) => s.kind === "state")?.text).toBe(input);
    }
  });

  it("does not manufacture trend or comparison claims from unknown, truncated or cross-measure text", () => {
    for (const input of ["Khi điều kiện A, lượng B có xu hướng tăng.", "Khi điều kiện A, lượng B tăng nhưng tùy trường hợp.",
      "Lớp A mỏng. Lớp B có mười tầng.", "Khi điều kiện A, lượng B tăng", "Khi điều kiện A, lượng B tăng.\n[Đoạn nguồn khác]\nThêm chữ."]) {
      const entries = createSourceClauseCatalog(input).statements;
      if (!input.includes("[Đoạn")) expect(entries.some((s) => s.kind === "trend")).toBe(false);
      expect(entries.some((s) => "comparison" === (s.kind as string))).toBe(false);
    }
  });

  it("does not restart a proposition after decimal points or abbreviation periods", () => {
    const decimal = createSourceClauseCatalog("Khi chỉ số đạt 1.5 đơn vị, lượng chất B tăng.").statements.find((s) => s.kind === "trend")!;
    expect(decimal.condition).toBe("chỉ số đạt 1.5 đơn vị");
    for (const text of ["Không thể kết luận TS. Khi điều kiện A, lượng B tăng.", "Ví dụ v.v. Khi điều kiện A, lượng B tăng.",
      "Kết luận về mức 1.5 khi điều kiện A, lượng B tăng."]) {
      expect(createSourceClauseCatalog(text).statements.some((s) => s.kind === "trend")).toBe(false);
    }
  });
});
