import { afterEach, describe, expect, it, vi } from "vitest";
import { publicEvidenceQuery, retrieveEvidence, retrieveAssessmentEvidence, clearPublicEvidenceCache, caseTitleMatchesTopic } from "./evidence";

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
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ kind: "curated_guideline_note", year: "2015" });
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("irreversible+pulpitis");
    expect(url).not.toContain("Jane");
    expect(url).not.toContain("PRIVATE-SOURCE-ID");
    expect(result[1].url).toBe("https://europepmc.org/article/MED/12345678");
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
    expect(publicEvidenceQuery("Viêm mô tế bào", "dental", "BÀI 10: VIÊM NHIỄM RĂNG MIỆNG HÀM MẶT"))
      .toBe("odontogenic infection");
    expect(publicEvidenceQuery("Gãy xương hàm", "dental", "BÀI 9: CHẤN THƯƠNG HÀM MẶT"))
      .toBe("maxillofacial trauma");
  });
  it("retrieves only reusable public case abstracts and never sends private PDF text", async () => {
    const valid = { source: "MED", id: "12345678", pmcid: "PMC11226218", title: "Irreversible Pulpitis: A Case Report",
      pubYear: "2024", isOpenAccess: "Y", license: "cc by", abstractText: "A".repeat(250) };
    const fetchMock = vi.fn().mockImplementation(async (url: URL) => Response.json({ resultList: { result:
      String(url).includes("case+report") ? [valid, { ...valid, id: "2", pmcid: "PMC2", license: "cc by-nc-nd" },
        { ...valid, id: "3", pmcid: "PMC3", isOpenAccess: "N" }] : [] } }));
    vi.stubGlobal("fetch", fetchMock);
    const source = "Private patient Jane Smith ID-991, viêm tủy không hồi phục; triệu chứng đau và thử lạnh rất đau.";
    const first = await retrieveAssessmentEvidence(source, "dental");
    expect(first.filter((item) => item.kind === "case_report")).toMatchObject([{
      url: "https://europepmc.org/articles/PMC11226218", license: "cc by" }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) {
      expect(String(call[0])).not.toContain("Jane");
      expect(String(call[0])).not.toContain("ID-991");
    }
    expect(String(fetchMock.mock.calls[1][0])).toContain("LICENSE");
    await retrieveAssessmentEvidence("Another patient's viêm tủy; triệu chứng đau và thử lạnh rất đau.", "dental");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("does not adapt a malignancy masquerading as dental infection into routine treatment", async () => {
    const common = { source: "MED", isOpenAccess: "Y", license: "cc by",
      pubYear: "2026", abstractText: "Clinical findings and follow-up. ".repeat(12) };
    const mimic = { ...common, id: "1", pmcid: "PMC13676296",
      title: "Mandibular Chondrosarcoma Mimicking an Odontogenic Infection: A Case Report" };
    const infection = { ...common, id: "2", pmcid: "PMC13653235",
      title: "Clinical Management of an Odontogenic Infection With an Extraoral Sinus Tract" };
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ resultList: {
      result: [mimic, infection] } })));
    const found = await retrieveAssessmentEvidence(
      "Người bệnh có viêm nhiễm răng hàm mặt, sưng và sốt; cần chẩn đoán phân biệt bằng x-quang.",
      "dental", "BÀI 10: VIÊM NHIỄM RĂNG MIỆNG HÀM MẶT");
    expect(found.filter((item) => item.kind === "case_report").map((item) => item.pmcid))
      .toEqual(["PMC13653235"]);
  });
  it("rejects historical broad-topic case mismatches before they enter a quiz prompt", () => {
    expect(caseTitleMatchesTopic("periodontal disease", "Resolution of Chronic Diarrhoea Following Treatment of Periodontal Disease in a Cat.")).toBe(false);
    expect(caseTitleMatchesTopic("dental caries", "A Case of Pituitary Abscess and Multiple Cerebral Aneurysms Related to Dental Caries.")).toBe(false);
    expect(caseTitleMatchesTopic("maxillofacial trauma", "Non-perforated Traumatic Pneumoperitoneum in Maxillofacial Trauma: A Compelling Case Report.")).toBe(false);
    expect(caseTitleMatchesTopic("odontogenic infection", "Clinical Management of an Odontogenic Infection With an Extraoral Sinus Tract: A Case Report.")).toBe(true);
  });
  it("offers the reviewed CC BY pulp case only where the PDF teaches reversible pulpitis", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ resultList: { result: [] } }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await retrieveAssessmentEvidence("Viêm tủy có hồi phục cần chẩn đoán phân biệt theo triệu chứng đau.",
      "dental", "BÀI 7: BỆNH LÝ TỦY RĂNG");
    expect(result.filter((item) => item.kind === "case_report")).toMatchObject([{
      pmcid: "PMC11226218", license: "cc by" }]);
    expect((await retrieveAssessmentEvidence("Men và ngà; viêm tủy chỉ là ví dụ.",
      "dental", "BÀI 1: RĂNG VÀ BỘ RĂNG")).filter((item) => item.kind === "case_report")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("selects an inspected question-construction pattern by the actual dental topic without copying items", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ resultList: { result: [] } })));
    const trauma = await retrieveAssessmentEvidence("Chấn thương hàm mặt: bệnh nhân sưng vùng mặt. Chẩn đoán phân biệt gãy xương hàm dựa trên dấu hiệu lâm sàng.",
      "dental", "BÀI 9: CHẤN THƯƠNG HÀM MẶT");
    expect(trauma.filter((item) => item.kind === "assessment_pattern")).toMatchObject([{
      title: expect.stringContaining("INBDE"), url: expect.stringContaining("#page=15") }]);
    expect(trauma.find((item) => item.kind === "assessment_pattern")?.abstract).toContain("không mượn dữ kiện bệnh nhân");
    const pulp = await retrieveAssessmentEvidence("Viêm tủy có hồi phục. Triệu chứng đau theo kích thích; thử lạnh và gõ ngang giúp phân biệt bệnh lý tủy.",
      "dental", "BÀI 7: BỆNH LÝ TỦY RĂNG");
    expect(pulp.filter((item) => item.kind === "assessment_pattern")).toMatchObject([{
      title: expect.stringContaining("sample 34"), url: expect.stringContaining("#page=35") }]);
    const pulpAnatomy = await retrieveAssessmentEvidence("Tủy răng gồm tủy buồng và ống tủy, có thần kinh và mạch máu.",
      "dental", "BÀI 7: BỆNH LÝ TỦY RĂNG");
    expect(pulpAnatomy).toEqual([]);
    const infection = await retrieveAssessmentEvidence("Viêm mô tế bào vùng hàm mặt: người bệnh sưng, sốt; khám lâm sàng và chẩn đoán phân biệt vị trí nhiễm trùng.",
      "dental", "BÀI 10: VIÊM NHIỄM RĂNG MIỆNG HÀM MẶT");
    expect(infection.find((item) => item.kind === "assessment_pattern")?.title).toContain("samples 3–4");
    const gingivitisOnly = await retrieveAssessmentEvidence("Viêm lợi: bệnh nhân chảy máu khi thăm khám; chẩn đoán dựa vào mảng bám và tình trạng mô lợi.",
      "dental", "BÀI 3: VIÊM LỢI");
    expect(gingivitisOnly.some((item) => item.kind === "assessment_pattern")).toBe(false);
    const gingivitisWithMedication = await retrieveAssessmentEvidence("Viêm lợi: người bệnh chảy máu khi khám; thuốc chống đông và bệnh toàn thân cần được xét khi chẩn đoán phân biệt.",
      "dental", "BÀI 3: VIÊM LỢI");
    expect(gingivitisWithMedication.find((item) => item.kind === "assessment_pattern")?.title).toContain("samples 11–12");
    const foundational = await retrieveAssessmentEvidence("Men và ngà; chấn thương chỉ là ví dụ.",
      "dental", "BÀI 1: RĂNG VÀ BỘ RĂNG");
    expect(foundational.some((item) => item.kind === "assessment_pattern")).toBe(false);
  });
});
