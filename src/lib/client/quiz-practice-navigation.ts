import type { QuestionGroup } from "@/lib/shared/learning-navigation";
import type { PracticeQuestion } from "@/lib/shared/quiz-view";
import type { ArtifactRecord, QuizQuestion } from "@/lib/shared/types";

// A partial quiz may have exhausted its essential queue without testing
// every supporting objective. Show recorded gaps without inventing a retry.
export function otherQuizGaps(artifact: Pick<ArtifactRecord, "educationalCoverage" |
  "learningObjectives" | "assessedObjectiveIds"> | null) {
  const coverage = artifact?.educationalCoverage;
  if (!coverage || coverage.status !== "incomplete" || !artifact?.assessedObjectiveIds ||
      !artifact.learningObjectives || artifact.learningObjectives.length !== coverage.planned) return [];
  const excluded = new Set([...artifact.assessedObjectiveIds, ...coverage.remaining.map(({ id }) => id)]);
  const missing = artifact.learningObjectives.filter(({ id }) => !excluded.has(id));
  return missing.length === coverage.planned - coverage.covered - coverage.remaining.length ? missing : [];
}

function isClinicalQuestion(question: QuizQuestion | PracticeQuestion): boolean {
  return ("assessmentCategory" in question && question.assessmentCategory === "clinical") ||
    ("clinicalCase" in question && Boolean(question.clinicalCase)) ||
    ("grounding" in question && question.grounding === "clinical_research");
}

export function quizPracticeNavigation(questions: (QuizQuestion|PracticeQuestion)[], questionGroups: QuestionGroup[], activeGroup: number,
  savedTopic: string, graded: boolean) {
  const groups = questionGroups.map((group, index) => {
    const hideTopics = !graded && group.indices.some((questionIndex) => isClinicalQuestion(questions[questionIndex]));
    return { ...group, title: hideTopics ? `Bài ${index + 1}` : group.title, hideTopics };
  });
  const group = groups[activeGroup];
  const topics = new Map<string, string>();
  const items = (group?.indices ?? []).map((index) => {
    const question = questions[index];
    const topic = !group.hideTopics && "subtopic" in question ? question.subtopic : undefined;
    let filter = topic ? `topic:${topic}` : "";
    if (group.hideTopics) {
      const clinical = isClinicalQuestion(question);
      filter = clinical ? "category:clinical" : "category:theory";
      topics.set(filter, clinical ? "Tình huống lâm sàng" : "Lý thuyết");
    } else if (topic) {
      topics.set(filter, topic);
    }
    return { index, topic, filter };
  });
  const legacyFilter = `topic:${savedTopic}`;
  const selectedTopic = topics.has(savedTopic) ? savedTopic : topics.has(legacyFilter) ? legacyFilter : "";
  return {
    groups, group, selectedTopic,
    groupTopics: group?.hideTopics && topics.size === 1 ? [] : [...topics],
    visibleItems: items.filter(({ filter }) => !selectedTopic || filter === selectedTopic),
  };
}
