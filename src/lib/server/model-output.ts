// Each complete object is still validated by its consumer. Salvage completed
// siblings when a streamed structured answer ends before closing its list.
export function readModelList(raw: string, key: "questions" | "blocks" | "targets" | "diagnosticTasks" | "reviews" | "verdicts" | "checks"): {
  items: unknown[]; recovered: boolean; needsContext?: boolean; contextIds?: string[];
} {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```\s*$/u, "");
  for (const candidate of [cleaned, cleaned.slice(cleaned.indexOf("{"), cleaned.lastIndexOf("}") + 1)]) {
    try {
      const value: unknown = JSON.parse(candidate);
      const items = Array.isArray(value) ? value : value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
      if (Array.isArray(items)) {
        const meta = value as { needs_context?: unknown; context_ids?: unknown };
        const contextIds = Array.isArray(meta.context_ids) ? meta.context_ids.filter((id): id is string => typeof id === "string") : [];
        return { items, recovered: false, ...(meta.needs_context === true || contextIds.length ? { needsContext: true } : {}),
          ...(contextIds.length ? { contextIds } : {}) };
      }
    } catch { /* Try the next representation. */ }
  }
  const marker = new RegExp(`"${key}"\\s*:\\s*\\[`, "u").exec(cleaned);
  const offset = marker ? marker.index + marker[0].length : cleaned.startsWith("[") ? 1 : -1;
  const items: unknown[] = [];
  if (offset >= 0) {
    let start = -1, depth = 0, quoted = false, escaped = false;
    for (let index = offset; index < cleaned.length; index++) {
      const character = cleaned[index];
      if (quoted) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') quoted = false;
      } else if (character === '"') quoted = true;
      else if (character === "{") { if (depth++ === 0) start = index; }
      else if (character === "}" && depth > 0 && --depth === 0) {
        try { items.push(JSON.parse(cleaned.slice(start, index + 1))); } catch { /* Keep valid siblings. */ }
        start = -1;
      } else if (character === "]" && depth === 0) break;
    }
  }
  return { items, recovered: true };
}
