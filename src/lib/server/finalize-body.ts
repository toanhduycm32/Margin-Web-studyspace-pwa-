import { MAX_DECODED_FINALIZE_BYTES, MAX_FINALIZE_BYTES } from "../shared/limits";
import { readBodyBytes, readJsonBody } from "./body";
import { AppError } from "./errors";
import type { FinalizeInput } from "./pipeline";

// Read only after session validation. Limit the transport and decompressed
// streams separately, even when Content-Length is unavailable.
export async function readFinalizeBody(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/gzip") {
    return readJsonBody<FinalizeInput>(request, MAX_FINALIZE_BYTES);
  }
  const bytes = await readBodyBytes(request, MAX_FINALIZE_BYTES);
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return await readJsonBody<FinalizeInput>(new Response(stream), MAX_DECODED_FINALIZE_BYTES);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(400, "Invalid compressed completion request.");
  }
}
