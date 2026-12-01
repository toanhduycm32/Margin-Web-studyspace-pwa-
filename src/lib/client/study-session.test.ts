import { afterEach, expect, it, vi } from "vitest";
import { readStudySession, writeStudySession, studySessionKey } from "./study-session";
afterEach(() => vi.unstubAllGlobals());
it("restores option identities and selections only within the account/document/artifact boundary", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => values.get(k), setItem: (k: string, v: string) => values.set(k, v) });
  const key = studySessionKey("account-a", "book", "quiz");
  const value = { answers: [[0, 2]], orders: [[3, 0, 2, 1]], group: 0, subtopic: "Cấu tạo" };
  writeStudySession(key, value);
  expect(readStudySession(key, [4])).toEqual(value);
  expect(readStudySession(studySessionKey("account-b", "book", "quiz"), [4])).toBeNull();
  expect(readStudySession(studySessionKey("account-a", "book", "replacement"), [4])).toBeNull();
  expect(readStudySession(key, [3])).toBeNull();
  writeStudySession(key, { ...value, answers: [[0, 9]] });
  expect(readStudySession(key, [4])).toBeNull();
});
