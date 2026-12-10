import { MAX_DECODED_FINALIZE_BYTES, MAX_FINALIZE_BYTES } from "../shared/limits";

// Preserve the original JSON and signatures. Smaller requests and older
// browsers continue to use the existing JSON endpoint.
export async function finalizeRequest(payload: object): Promise<RequestInit> {
  const json = JSON.stringify(payload);
  const source = new Blob([json]);
  const plain = { method: "POST", body: json };
  if (source.size <= 1_000_000) return plain;
  if (source.size <= MAX_DECODED_FINALIZE_BYTES && typeof CompressionStream !== "undefined") {
    try {
      const stream = source.stream().pipeThrough(new CompressionStream("gzip"));
      const body = await new Response(stream).blob();
      if (body.size < source.size && body.size <= MAX_FINALIZE_BYTES) {
        return { method: "POST", headers: { "Content-Type": "application/gzip" }, body };
      }
    } catch {
      // A browser may expose the API but fail to allocate the stream.
    }
  }
  if (source.size <= MAX_FINALIZE_BYTES) return plain;
  throw new Error("Dữ liệu quá lớn để gửi khi lưu học liệu. Các phần đã xử lý vẫn được giữ trong Drive.");
}
