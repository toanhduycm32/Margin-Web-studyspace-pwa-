// Controlled, non-clinical answer oracle. Its known correct text is independent of
// both the displayed permutation and the key eventually saved by Margin.
export const premise = "Khi gia nhiệt một lượng khí nhất định trong bình có thể tích cố định, áp suất tăng.";
const exception = "Ngoại lệ trong mô hình hen phế quản là bình giãn nở, khi đó không đủ dữ kiện để suy ra chiều biến thiên.";
export const fixture = [
  "Trong buổi thực hành về cơ chế hen phế quản, nhóm dùng bình khí để minh họa cách đọc kết quả phép đo.",
  premise + " " + exception + "\nĐáp án: 1.A, 2.B (held-out-key)",
  "Kết quả đo được ghi trong bảng thí nghiệm để đối chiếu giữa các nhóm. Mô hình này chỉ dùng cho thực hành.",
].join("\f");
export const support = "The fixed volume assumption limits the interpretation of this simulated asthma mechanism.";
export const research = { resultList: { result: [{ source: "MED", id: "123", pmid: "123", pmcid: "PMC123",
  title: "Asthma mechanism in a simulated exercise", license: "CC BY", pubYear: "2024", firstPublicationDate: "2024-02-01",
  pubTypeList: { pubType: ["Systematic Review"] }, isOpenAccess: "Y", abstractText: support +
    " This record is constructed for testing. Only the classroom model is discussed, with no clinical recommendations." }] } };
export const correct = "Áp suất tăng.";

const target = {
  k: premise, e: "p2b1", s: [], topic: "Thay đổi nhiệt độ",
  q: "Gia nhiệt một lượng khí khi giữ thể tích cố định ảnh hưởng đến áp suất như thế nào?",
  category: "theory", demand: "analyze", format: "single_best", priority: "essential",
  assessment: { applicability: "Lượng khí cố định.", misconception: "Đổi nhầm đại lượng được giữ cố định.",
    demonstration: "Nhận ra đúng chiều thay đổi của áp suất với từng điều kiện." },
};
const item = {
  target: "t1", format: target.format, case: "", question: target.q,
  answers: [{ text: correct, why: premise }],
  distractors: [
    { text: "Áp suất giảm.", why: "Đáp án đảo chiều biến thiên của áp suất." },
    { text: "Áp suất giữ nguyên.", why: "Áp suất thay đổi dù lượng khí được giữ cố định." },
  ],
  explanation: premise, evidence: [target.e],
};

export function controlledReply(body: { messages: { content: string }[]; stream: boolean;
  response_format?: { json_schema?: { name: string; schema: { properties: {
    checks: { items: { properties: { id: { enum: string[] } } } };
  } } } } }) {
  const prompt = body.messages[1].content;
  if (prompt.includes("held-out-key")) throw Error("Answer key leaked into generation");
  const name = body.response_format?.json_schema?.name;
  const read = (tag: string) => JSON.parse(prompt.split("<" + tag + ">\n")[1].split("\n</" + tag + ">")[0])[0];
  function output() {
    if (["quiz_assessment_blueprint", "quiz_authored_items", "quiz_evidence_verdicts"].includes(name || "")) {
      if (!prompt.includes(exception)) throw Error("Missing middle exception at " + name);
      if (name !== "quiz_evidence_verdicts" && !prompt.includes("Mẫu thiết kế giả định"))
        throw Error("Missing exam instruction at " + name);
    }
    if (name === "quiz_assessment_blueprint") return { targets: [target] };
    if (name === "quiz_authored_items") return { questions: [item] };
    if (name === "quiz_evidence_verdicts") {
      const { id, options } = read("untrusted_quiz_tasks") as { id: string; options: string[] };
      if (prompt.includes("Mẫu thiết kế giả định")) throw Error("Blind solver exposed to pattern");
      return { reviews: [{ id, status: "supported", choices: options.map((text, i) => ({ choice: i + 1, reason: premise,
        proofIds: [target.e], assessment: text === correct ? "supported" : "contradicted" })),
        strongestAlternative: options.findIndex(text => text !== correct) + 1, missing: "" }] };
    }
    if (name === "quiz_item_verdicts") {
      const { id, claimFields } = read("untrusted_quiz_review");
      return { verdicts: [{ id, status: "accept", demand: "analyze", coversTarget: true, sources: [target.e],
        reason: "Giữ đúng điều kiện.", claims: claimFields.map(({ field, distractor }: { field: string; distractor?: number }) =>
          ({ field, status: distractor === undefined ? "supported" : "distinguishes", sourceIds: [target.e], quote: premise })) }] };
    }
    if (name === "quiz_option_review") return {
      checks: body.response_format!.json_schema!.schema.properties.checks.items.properties.id.enum
        .map(id => ({ id, relation: "distinct" })),
    };
    const packet = JSON.parse(prompt.split("\n").at(-1)!);
    if (packet.primary) return { targets: [{ claim: premise, scope: "Thể tích cố định", decision: "Vai trò thể tích",
      sources: [packet.witnesses.find((row: { page: number }) => row.page === 2).id] }] };
    if (packet.pdf && packet.candidates) return { checks: [{ id: packet.candidates[0].id, agreement: "agrees", support,
      pdfQuote: premise, relationship: "Cùng nêu giới hạn thể tích cố định.", applicability: "Trong bình kín.",
      limitation: "Mô hình thực hành." }] };
    if (Array.isArray(packet)) return { checks: [{ id: packet[0].id, status: "supported", reason: premise }] };
    if (packet.candidates) return { checks: [{ index: 0, status: "supported",
      proof: [{ id: packet.candidates[0].sources[0], quote: premise }] }], gap: "Cơ chế hen phế quản." };
    if (packet.items) {
      const { id, options } = packet.items[0];
      return { checks: [{ id, status: "accept", assesses: true, proof: premise, reason: premise, key: [options.indexOf(correct)] }],
        priorities: [{ index: 0, id, status: "assessed", reason: premise }] };
    }
    throw Error("Unrecognized offline request");
  }
  const content = JSON.stringify(output());
  if (body.stream) return new Response("data: " + JSON.stringify({
    choices: [{ finish_reason: "stop", delta: { content } }],
  }) + "\n\ndata: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
  return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
}
