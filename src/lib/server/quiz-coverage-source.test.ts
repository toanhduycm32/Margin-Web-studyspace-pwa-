import { afterEach, expect, it, vi } from "vitest";
import { indexDocumentSource } from "../shared/document-source";
import { sourceCatalog } from "../shared/source-catalog";
import { sourceWindow } from "../shared/source-context";
import { parseQuizBlueprint, planQuizBlueprint, quizPlanningOutline } from "./quiz-blueprint";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const before = "1. Nguyên nhân\n1.1. Tiếp xúc\n- Dung môi gây kích ứng khi chạm da.\n" +
  "1.2. Điều kiện môi trường\n- Độ ẩm làm hỏng mẫu không có nắp.\n2. Phân loại";
const owned = "Page 4\nPhân loại thiết bị theo hai trục\nNguyên lý đo:\n- Quang học\n- Điện trở\n" +
  "Kiểu kết nối:\n- Có dây\n- Không dây\n3. Phòng ngừa\n- Đậy nắp mẫu để tránh ẩm.";
const section = { id: "sample", title: "Phòng thực hành", startPage: 3, endPage: 5, source: "heading" as const };
const window = sourceWindow(owned, 4, 4, { before: { page: 3, text: before },
  after: { page: 5, text: "4. Phân loại\n- Nhánh lân cận A\n- Nhánh lân cận B" } }, section, true);
const input = { kind: "quiz" as const, section, window, disputedPages: [] };
const catalog = sourceCatalog(window.text, { startPage: 4, endPage: 4 }, true);
const envelope = (targets: unknown[]) => JSON.stringify({ targets });
const task = { topic: "Nguyên lý đo", k: "Tài liệu liệt kê quang học và điện trở là các nguyên lý đo.",
  q: "Những mục nào được xếp theo nguyên lý đo của thiết bị?", e: "p4b2", s: ["p4b3"],
  priority: "essential", category: "theory", demand: "understand", format: "select_all" };
const connection = { ...task, topic: "Kiểu kết nối", k: "Có dây và không dây là hai kiểu kết nối.",
  q: "Các mục nào là kiểu kết nối được liệt kê trong bài?", e: "p4b5", s: ["p4b6"] };
const prevention = { ...task, topic: "Dự phòng độ ẩm", k: "Đậy nắp giúp tránh ẩm cho mẫu.",
  q: "Thao tác nào giúp mẫu tránh bị ẩm trong lúc bảo quản?", e: "p4b8", s: [] };
const reserve = async () => {};

it("plans separate body-backed cause families and separates two classification inventories within the owned page", () => {
  const pages = indexDocumentSource(window.text);
  expect(quizPlanningOutline(pages[0].blocks, catalog).coverageScopes).toEqual([
    { scope: "p3b2", kind: "cause", heading: "1.1. Tiếp xúc", subject: "1. Nguyên nhân", body: ["p3b3"] },
    { scope: "p3b4", kind: "cause", heading: "1.2. Điều kiện môi trường", subject: "1. Nguyên nhân", body: ["p3b5"] },
  ]);
  const expected = [
    { scope: "p4b7", kind: "management", heading: "3. Phòng ngừa", body: ["p4b8"] },
    { scope: "p4b1", kind: "classification", heading: "Nguyên lý đo:", body: ["p4b2", "p4b3"] },
    { scope: "p4b4", kind: "classification", heading: "Kiểu kết nối:", body: ["p4b5", "p4b6"] },
  ];
  expect(quizPlanningOutline(pages[1].blocks, catalog, pages[0].blocks).coverageScopes).toMatchObject(expected);
  expect(quizPlanningOutline(pages[1].blocks, catalog).coverageScopes).toMatchObject(expected);
});

it("does not register a classification heading without a usable inventory", () => {
  const source = "Page 1\n1. Phân loại\nKhông có mô tả phép đo trong đoạn này.\n- Quang học\n" +
    "Mẫu phải được đóng gói riêng.\n- Tấm bảo vệ\n2. Nội dung khác\nBảng 1. Nội dung không trích được.";
  expect(quizPlanningOutline(indexDocumentSource(source)[0].blocks, sourceCatalog(source)).coverageScopes).toEqual([]);
});

it("leaves both classification axes explicitly unplanned when tasks only cite a heading, one member, or a clinical case", async () => {
  const prior = parseQuizBlueprint(envelope([{ ...task, e: "p4b1", s: [], k: "Thiết bị được phân loại theo hai trục.",
    q: "Tài liệu sử dụng bao nhiêu trục để phân loại?" }, { ...task, s: [] },
    { ...connection, category: "clinical", demand: "analyze" }, prevention]), input, catalog);
  expect(prior).toHaveLength(4);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const result = await planQuizBlueprint(input, catalog, "", { prior, reuseOnly: true }, reserve);
  expect(result.tasks).toEqual(prior);
  expect(result.unplannedManagement).toEqual([
    "Phân loại thiết bị theo hai trục · Nguyên lý đo:",
    "Phân loại thiết bị theo hai trục · Kiểu kết nối:",
  ]);
  expect(fetch).not.toHaveBeenCalled();
});

it("uses one existing gap phase for a single missing source scope and preserves other planned work", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  const partial = { ...task, k: "Quang học là một nguyên lý đo.", q: "Quang học được dùng với vai trò gì trong phép đo?", s: [] };
  const prior = parseQuizBlueprint(envelope([partial, connection, prevention]), input, catalog);
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: { content:
    envelope([{ ...task, s: ["p4b3", "p4b5", "p5b2"], priority: "supporting" }]) } }] }));
  vi.stubGlobal("fetch", fetch);
  const plan = (saved: typeof prior) => planQuizBlueprint(input, catalog, "", { prior: saved }, reserve);
  const result = await plan(prior);
  expect(result.tasks).toEqual([...prior, expect.objectContaining({ ref: "t4", e: "p4b2", s: ["p4b3"], priority: "essential" })]);
  expect(result.unplannedManagement).toEqual([]);
  const request = JSON.parse(fetch.mock.calls[0][1].body);
  expect(request.response_format.json_schema.schema.properties.targets.items.properties.e.enum).toEqual(["p4b2", "p4b3"]);
  expect(request.messages[1].content).not.toContain("[p4b5]");
  expect(request.messages[1].content).not.toContain("[p5b2]");
  await expect(plan(result.tasks)).resolves.toEqual(result);
  expect(fetch).toHaveBeenCalledTimes(1);
});
