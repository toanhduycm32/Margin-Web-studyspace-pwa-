import type { GenerationOperation } from "../shared/types";
import { digestOf } from "./chapter-knowledge";
import { signMap, verifyMap } from "./crypto";
import { findAppData, readAppData } from "./google";
import { publishImmutableAppData } from "./immutable-appdata";
import { checkpointSnapshot } from "./generation-checkpoints";
import { AppError } from "./errors";
import { NEMOTRON_MODEL } from "./nvidia";

export type AcademicOwner = { principal: { sub: string; accessToken: string }; operation: GenerationOperation };

// Read only after loadKnowledge has established fresh custody of the exact peer set.
// Freeze a miss as well as a hit. A newly published sibling must not change the
// first provider request halfway through replay of the same signed work.
export function memoryFor<T>({ principal, operation }: AcademicOwner, role: "appraisal" | "correction", scope: unknown) {
  const { documentId, sourceMd5, knowledge, academicProfile } = operation;
  const { sub, accessToken } = principal;
  const id = digestOf([role, 1, sub, documentId, sourceMd5, knowledge?.id, knowledge?.peers,
    academicProfile?.version, academicProfile?.policy, academicProfile?.specialist, NEMOTRON_MODEL, scope]);
  const name = role + "-" + id + ".json";
  const props = { kind: "knowledge", documentId, sourceMd5, memoryId: id };
  type Signed = { body: { id: string; subject: string; value: T }; signature: string };
  const valid = (entry: Signed) => entry?.body?.id === id && entry.body.subject === sub &&
    typeof entry.signature === "string" && verifyMap(entry.body, entry.signature);
  const invalid = () => new AppError(409, "Kết quả đối chiếu không khớp phiên bản nguồn.", "STALE_KNOWLEDGE");
  return {
    read: () => checkpointSnapshot<T | null>("prior-" + id, async () => {
      const file = await findAppData(accessToken, name, { unique: true });
      if (!file) return null;
      if (Object.entries(props).some(([key, value]) => file.appProperties?.[key] !== value)) throw invalid();
      const prior = await readAppData<Signed>(accessToken, file.id);
      if (!valid(prior)) throw invalid();
      return prior.body.value;
    }),
    save: (value: T) => checkpointSnapshot<T>("saved-" + id, async () => {
      const body = { id, subject: sub, value };
      const stored = await publishImmutableAppData(accessToken, name, { body, signature: signMap(body) }, props, "", valid);
      if (!valid(stored)) throw invalid();
      return stored.body.value;
    }),
  };
}

// Never insert a past model's free-form advice or a remembered clinical fact.
export const correctionMethods = {
  quantity: "Đối chiếu từng đại lượng với mẫu số, đơn vị, quần thể và số phần tử cùng cấp trong PDF.",
  inference: "Thử giả thuyết cạnh tranh. Tách yếu tố nguy cơ, dấu hiệu chung, dữ kiện phân biệt và căn cứ xử trí.",
  scope: "Kiểm tra trục phân loại, giới hạn, mốc thời gian và chủ thể của từng nguồn.",
  rationale: "Đối chiếu từng lý do với đúng phương án và điều kiện đã nêu.",
  recall: "Đổi một dữ kiện trong tình huống và xét lại kết luận. Nếu không đổi, tìm nhiệm vụ khác cùng đích.",
  key: "Giải lại độc lập từng lựa chọn trong cùng điều kiện trước khi chốt tập đáp án.",
  wording: "Đọc lại các thuật ngữ theo đoạn gốc và kiểm tra sự rõ nghĩa của câu tiếng Việt.",
} as const;

export type Correction = { method: keyof typeof correctionMethods; before: string; after: string; proof: string; objective: string };
export function correctionMemory(owner: AcademicOwner, source: string) {
  return memoryFor<Correction[]>(owner, "correction", digestOf(source));
}
