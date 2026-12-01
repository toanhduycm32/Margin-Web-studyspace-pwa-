import { afterEach, describe, expect, it, vi } from "vitest";
import { publicEvidenceQuery, retrieveEvidence, clearPublicEvidenceCache } from "./evidence";

afterEach(() => { vi.unstubAllGlobals(); clearPublicEvidenceCache(); });

describe("public research lookup", () => {
  it("recognizes an accented Vietnamese topic without changing its privacy boundary", () => {
    expect(publicEvidenceQuery("Chẩn đoán đái tháo đường", "medical")).toBe("diabetes mellitus management");
    expect(publicEvidenceQuery("Chẩn đoán đái tháo đường".normalize("NFD"), "medical")).toBe("diabetes mellitus management");
  });
  it("sends only a fixed public topic, not private PDF text", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ resultList: { result: [{
      source: "MED", id: "12345678", title: "A review of pulpitis", pubYear: "2024",
      abstractText: "A".repeat(250),
    }] } }));
    vi.stubGlobal("fetch", fetchMock);
    const source = "Patient Jane Smith, 555-0123, has irreversible pulpitis. PRIVATE-SOURCE-ID";
    expect(publicEvidenceQuery(source, "dental")).toBe("irreversible pulpitis");
    const result = await retrieveEvidence(source, "dental");
    expect(result).toHaveLength(3);
    expect(result[0]).toMatchObject({ kind: "curated_guideline_note", year: "2015" });
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("irreversible+pulpitis");
    expect(url).not.toContain("Jane");
    expect(url).not.toContain("PRIVATE-SOURCE-ID");
    expect(result[1]).toMatchObject({ year: "2026", kind: "curated_guideline_note" });
    expect(result[2].url).toBe("https://europepmc.org/article/MED/12345678");
    await retrieveEvidence("A different private document about pulpitis", "dental");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("does not search an unmatched or general document", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    expect(await retrieveEvidence("Private calculus notes", "general")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("uses lesson intent before incidental disease words and keeps title text private", async () => {
    const source = "Men, ngà, tủy răng và răng sữa. Cấu trúc quanh răng khác mô bị tổn thương trong viêm lợi. Viêm tủy là ví dụ bệnh.";
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ resultList: { result: [] } }));
    vi.stubGlobal("fetch", fetchMock);
    for (const title of ["BÀI 1: RĂNG VÀ BỘ RĂNG", "Giải phẫu nha chu", "Giải phẫu răng sữa".normalize("NFD")]) {
      expect(publicEvidenceQuery(source, "dental", title)).toBeNull();
      expect(await retrieveEvidence(source, "dental", title)).toEqual([]);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(publicEvidenceQuery(source, "dental", "BÀI 6: SÂU RĂNG")).toBe("dental caries");
    await retrieveEvidence(source, "dental", "BÀI 6: SÂU RĂNG PRIVATE-LESSON-ID");
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("dental+caries");
    expect(url).not.toContain("PRIVATE-LESSON-ID");
    expect(publicEvidenceQuery("Men, ngà và tủy răng", "dental")).toBeNull();
    expect(publicEvidenceQuery(source, "dental", "Bệnh lý tủy răng")).toBe("irreversible pulpitis");
  });
});
