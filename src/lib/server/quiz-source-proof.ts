export type SourceProof = { source: string; quote: string };

export function exactSourceQuote(value: unknown, passage: string): value is string {
  const normalize = (text: string) => text.normalize("NFC").replace(/\s+/gu, " ").trim();
  if (typeof value !== "string" || value.length > 700) return false;
  const quote = normalize(value);
  // Keep enough context to inspect a claim, including a short condition when
  // it appears inside a complete quoted passage.
  return quote.length >= 24 && quote.split(" ").length >= 5 && normalize(passage).includes(quote);
}

export function refersToOptionLetter(text: string) {
  return /(?:[Pp]hương án|[Ll]ựa chọn|[Đđ]áp án)\s+(?:\([A-F]\)|[A-F](?![\p{L}\p{N}]))/u.test(text);
}
