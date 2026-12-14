import type { LearningSource } from "./learning-source";
import { academicRelation } from "../shared/academic-relations";

type Plan = { coverage: LearningSource[]; groups: LearningSource[] };

function concepts(text: string) {
  const words = text.toLowerCase().normalize("NFC").match(/\p{L}+/gu) || [];
  const pairs = new Set<string>();
  for (let i = 1; i < words.length; i++) {
    const pair = words[i - 1] + " " + words[i];
    if (!/(?:^| )(?:page|khi|là|và|tăng|giảm|có|các|của|nếu|trong|với|được|những|do|the|a|when|if|in|and|or|is)(?: |$)/u.test(pair))
      pairs.add(pair);
  }
  return pairs;
}

// Only compact related neighbouring windows. Page markers and membership are retained.
// Keep a dense window separate to avoid forcing two full reviews into one six-slot response.
export function packAssessmentWindows(plan: Plan): Plan {
  const coverage: LearningSource[] = [];
  const groups: LearningSource[] = [];
  for (const next of plan.coverage) {
    const prior = coverage.at(-1);
    if (prior && prior.section.id === next.section.id && prior.endPage + 1 === next.startPage &&
        prior.groupIndex !== null && next.groupIndex !== null && !prior.excluded && !next.excluded &&
        !prior.emptyPages.length && !next.emptyPages.length && !prior.parts &&
        prior.text.length + next.text.length + 2 <= 11_500 && next.endPage - prior.startPage < 8) {
      const left = academicRelation(prior.text);
      const right = academicRelation(next.text);
      const priorTerms = concepts(prior.text);
      const compatible = left.priority + right.priority <= 12 && (left.axis || right.axis
        ? left.axis === right.axis : left.facets.some(f => right.facets.includes(f)) &&
          [...concepts(next.text)].some(term => priorTerms.has(term)));
      if (compatible) {
        prior.parts = [prior.endPage, next.endPage];
        prior.endPage = next.endPage;
        prior.text += "\n\n" + next.text;
        continue;
      }
    }
    const entry = { ...next, groupIndex: next.groupIndex === null ? null : groups.length };
    coverage.push(entry);
    if (entry.groupIndex !== null) groups.push(entry);
  }
  return { coverage, groups };
}
