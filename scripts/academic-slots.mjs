// Private audit of a single operation. No remote access or grading by model.
const normal = text => text.trim().toLocaleLowerCase().replace(/\s+/gu, " ");
function publicationKey(q) {
  const main = q.sourceLocations?.filter(p => p.role !== "related") || [];
  const anchors = main.length ? [...new Set(main.map(p => p.spanId || normal(p.excerpt)))].sort()
    : [normal(q.sourceExcerpt)];
  return JSON.stringify([normal(q.question), normal(q.clinicalCase || ""), q.responseType, q.startPage, q.endPage, anchors]);
}
const answer = q => JSON.stringify(q.correctOptionIds.map(i => normal(q.options[i])).sort());

export function academicSlots(budget, signed, artifact, events = []) {
  const operation = artifact.generation?.operationId;
  if (!operation || !budget.academic) throw Error("An academic operation and budget are required.");
  const maps = new Map();
  for (const { map } of signed) {
    const i = map.chunkIndex;
    if (map.operationId !== operation || map.sourceMd5 !== artifact.sourceMd5 || maps.has(i) ||
        map.documentId !== artifact.documentId || !budget.limits[i] ||
        map.startPage !== budget.ranges[i].startPage || map.endPage !== budget.ranges[i].endPage)
      throw Error("Mismatched operation, source or range.");
    maps.set(i, map);
  }
  const stages = new Map();
  for (const e of events) {
    if (e.event !== "ai_nemotron_integrated" || e.operationId !== operation) continue;
    for (const s of e.quizStages?.slotStages ?? []) {
      const history = stages.get(s.slot) ?? [];
      history.push(s);
      stages.set(s.slot, history);
    }
  }
  const questions = artifact.payload.questions;
  const published = new Map(questions.map(q => [q.objectiveId, q]));
  const byDecision = new Map(questions.map(q => [publicationKey(q), q]));
  if (published.size !== questions.length || new Set(questions.map(q => q.id)).size !== questions.length)
    throw Error("Duplicate published identity.");
  const slots = budget.limits.flatMap((n, i) => Array.from({ length: n }, (_, j) => {
    const id = "slot-" + (i + 1) + "-" + (j + 1);
    const map = maps.get(i);
    const task = map?.quizBlueprint?.find(t => t.id === id);
    const candidate = map?.questions?.find(q => q.objectiveId === id);
    const survivor = published.get(id);
    if (survivor && (!task || !candidate || candidate.id !== survivor.id ||
        publicationKey(candidate) !== publicationKey(survivor) || answer(candidate) !== answer(survivor)))
      throw Error("Missing or changed survivor at " + id);
    const equivalent = candidate && byDecision.get(publicationKey(candidate));
    const merged = equivalent && answer(equivalent) === answer(candidate);
    return { id, lesson: budget.ranges[i].sectionIndex, planned: task?.category,
      history: stages.get(id) ?? null, candidate: candidate?.id,
      result: survivor ? "retained" : merged ? "merged" : !map ? "pending" : !task ? "unplanned" :
        candidate ? "removed-at-publication" : "withheld",
      survivor: survivor?.id ?? (merged ? equivalent.id : undefined),
      verification: candidate?.verificationStatus, category: survivor?.assessmentCategory };
  }));
  const tally = rows => Object.fromEntries(Object.entries(Object.groupBy(rows, r => r.result)).map(([k,v]) => [k,v.length]));
  const counts = tally(slots);
  if (slots.length !== budget.total || (counts.retained || 0) !== questions.length)
    throw Error("Unreconciled budget or final question set.");
  return { allocated: slots.length, counts, unobservedHistories: slots.filter(r => !r.history).length,
    lessons: Object.fromEntries(Object.entries(Object.groupBy(slots, r => r.lesson)).map(([k,v]) => [k,tally(v)])), slots };
}
