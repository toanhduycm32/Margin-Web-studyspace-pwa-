import { afterEach, describe, expect, it, vi } from "vitest";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.min.mjs";
import { DrivePdfRangeTransport } from "./pdf-range";
import { planPdfRange } from "@/lib/shared/range";

function samplePdf(): Uint8Array {
  const content = "BT /F1 12 Tf 40 250 Td (Range-loaded document) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 800 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  pdf += `% ${"x".repeat(2 * 1024 * 1024)}\n`;
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Uint8Array(Buffer.from(pdf, "ascii"));
}

const originalFetch = globalThis.fetch;
const revision = '"10-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"';
afterEach(() => { globalThis.fetch = originalFetch; });

describe("PDF.js Drive range transport", () => {
  it("fulfills a merged PDF.js range larger than the server response limit", async () => {
    const bytes = new Uint8Array(3 * 1024 * 1024 + 137).fill(43);
    const requestedSizes: number[] = [];
    globalThis.fetch = vi.fn(async (_url, options) => {
      const plan = planPdfRange(new Headers(options?.headers).get("range"), bytes.length);
      if ("error" in plan) throw new Error(plan.error);
      const [, begin, end] = /^bytes=(\d+)-(\d+)$/.exec(plan.range)!;
      requestedSizes.push(Number(end) - Number(begin) + 1);
      return new Response(bytes.slice(Number(begin), Number(end) + 1), { status: 206,
        headers: { "Content-Range": `bytes ${begin}-${end}/${bytes.length}`, ETag: revision } });
    }) as typeof fetch;
    const failures: Error[] = [];
    const received: Uint8Array[] = [];
    const transport = new DrivePdfRangeTransport("/pdf", bytes.length, revision, (error) => failures.push(error));
    transport.addRangeListener((_begin: number, data: Uint8Array) => received.push(data));
    transport.transportReady();
    transport.requestDataRange(0, bytes.length);
    await vi.waitFor(() => expect(received.length + failures.length).toBe(1));
    expect(failures).toEqual([]);
    expect(received[0].length).toBe(bytes.length);
    expect(Buffer.compare(received[0], bytes)).toBe(0);
    expect(Math.max(...requestedSizes)).toBeLessThanOrEqual(1024 * 1024);
  });
  it("loads and renders a PDF through multiple exact byte ranges", async () => {
    const bytes = samplePdf();
    const ranges: string[] = [];
    globalThis.fetch = vi.fn(async (_url, options) => {
      const requested = new Headers(options?.headers).get("Range") || "";
      expect(new Headers(options?.headers).get("If-Match")).toBe(revision);
      ranges.push(requested);
      const match = /^bytes=(\d+)-(\d+)$/.exec(requested)!;
      const begin = Number(match[1]);
      const end = Number(match[2]);
      return new Response(bytes.slice(begin, end + 1), { status: 206,
        headers: { "Content-Range": `bytes ${begin}-${end}/${bytes.length}`, ETag: revision, "Content-Type": "application/pdf" } });
    }) as typeof fetch;
    let failure: Error | null = null;
    const transport = new DrivePdfRangeTransport("/api/library/test/file", bytes.length, revision, (error) => { failure = error; });
    const task = getDocument({ range: transport, rangeChunkSize: 256 * 1024, disableStream: true,
      disableAutoFetch: true, useSystemFonts: true });
    try {
      const pdf = await task.promise;
      expect(pdf.numPages).toBe(1);
      expect((await (await pdf.getPage(1)).getTextContent()).items.length).toBeGreaterThan(0);
      expect(failure).toBeNull();
      expect(ranges.length).toBeGreaterThan(1);
      expect(ranges).toContain("bytes=0-262143");
    } finally {
      await task.destroy();
    }
  });

  it("rejects an HTTP response that is not an exact range", async () => {
    globalThis.fetch = vi.fn(async () => new Response("bad", { status: 200 })) as typeof fetch;
    const failures: Error[] = [];
    const transport = new DrivePdfRangeTransport("/pdf", 100, revision, (error) => failures.push(error));
    transport.requestDataRange(0, 10);
    await vi.waitFor(() => expect(failures).toHaveLength(1));
    expect(failures[0].message).toMatch(/unexpected PDF byte range/i);
  });
  it("does not release a merged PDF.js range if the last piece belongs to another version", async () => {
    const size = 1024 * 1024 + 4;
    const failures: Error[] = [];
    const receive = vi.fn();
    globalThis.fetch = vi.fn(async (_url, options) => {
      const range = new Headers(options?.headers).get("Range")!.slice(6);
      const first = range.startsWith("0-");
      return new Response(new Uint8Array(first ? size - 4 : 4), { status: 206,
        headers: { "Content-Range": `bytes ${range}/${size}`, ETag: first ? revision : revision.replace("10-", "11-") } });
    }) as typeof fetch;
    const transport = new DrivePdfRangeTransport("/pdf", size, revision, (error) => failures.push(error));
    transport.addRangeListener(receive);
    transport.transportReady();
    transport.requestDataRange(0, size);
    await vi.waitFor(() => expect(failures).toHaveLength(1));
    expect(failures[0].message).toContain("PDF");
    expect(receive).not.toHaveBeenCalled();
  });
});
