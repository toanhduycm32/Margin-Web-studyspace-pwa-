export class AppError extends Error {
  constructor(public status: number, message: string, public code?: string,
    public retryAfterMs?: number) { super(message); }
}

export class ModelOutputExhausted extends AppError {
  constructor(public readonly partialContent: string) {
    super(422, "NVIDIA đã dùng hết dung lượng trả lời cho bước này. Cần điều chỉnh nội dung yêu cầu trước khi thử lại.",
      "MODEL_OUTPUT_EXHAUSTED");
  }
}

export function failure(error: unknown): Response {
  const status = error instanceof AppError ? error.status : 502;
  const message = error instanceof AppError ? error.message : "Request failed. Please try again.";
  return Response.json({ error: vietnameseMessage(message, status),
    ...(error instanceof AppError && error.code ? { code: error.code } : {}),
    ...(error instanceof AppError && error.retryAfterMs ? { retryAfterMs: error.retryAfterMs } : {}) },
  { status, headers: { "Cache-Control": "no-store" } });
}
import { vietnameseMessage } from "@/lib/shared/messages";
