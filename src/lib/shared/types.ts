export type DocumentRecord = {
  schema: 1;
  sourceId: string;
  name: string;
  importedAt: string;
  importedMd5: string;
  progress: { page: number; offset: number; updatedAt: string; sourceMd5?: string; revision?: string; version?: number; op?: string };
};

export type LibraryItem = {
  sourceId: string;
  name: string;
  recordId: string;
  importedAt?: string;
};

export type LegacyQuizQuestion = {
  question: string;
  options: [string, string, string, string];
  answer: number;
  explanation: string;
  sourceExcerpt: string;
  startPage: number;
  endPage: number;
};

export type ResponseType = "single_best" | "select_all" | "select_n";
export type EvidenceMode = "pdf" | "research";
export type { DocumentUnderstandingChunk } from "./document-understanding";
export type EvidenceReference = { title: string; year: string; url: string;
  kind?: "curated_guideline_note" | "research_abstract" | "case_report" | "assessment_pattern";
  reviewedAt?: string; license?: string; pmcid?: string };
export type QuizQuestionV2 = {
  id: string;
  responseType: ResponseType;
  selectionCount: number | null;
  questionFamily: string;
  cognitiveDemand: "remember" | "understand" | "apply" | "analyze";
  difficulty: "foundational" | "intermediate" | "advanced";
  assessmentCategory?: "theory" | "clinical";
  verificationStatus?: "verified" | "repaired";
  question: string;
  options: string[];
  correctOptionIds: number[];
  explanation: string;
  optionExplanations: string[];
  sourceExcerpt: string;
  startPage: number;
  endPage: number;
  objectiveId?: string;
  sectionId?: string;
  subtopic?: string;
  knowledgeTarget?: string;
  assessmentObjective?: string;
  clinicalCase?: string;
  sourceLocations?: Array<{ startPage: number; endPage: number; excerpt: string; truncated?: boolean; role?: "related"; spanId?: string; optionIndices?: number[] }>;
  grounding?: "pdf" | "clinical_research";
  externalSources?: EvidenceReference[];
  professionalCheck?: { url: string; contribution: string; support: string };
  assessmentMethodSources?: EvidenceReference[];
  shuffleOptions?: boolean;
};
export type QuizQuestion = LegacyQuizQuestion | QuizQuestionV2;

export type QuizStudyGuide = {
  objectives: string[];
  patterns: Array<"distinguish_findings" | "compare_mechanisms" | "interpret_case">;
};

export type QuizAssessmentOpportunity = {
  id: string;
  ref: string;
  topic: string;
  k: string;
  q: string;
  e: string;
  s: string[];
  category: "theory" | "clinical";
  format?: "single_best" | "select_all";
  demand: QuizQuestionV2["cognitiveDemand"];
  priority: "essential" | "supporting";
  sourcePulpCondition?: string;
  /** Present on new bounded plans. Older signed blueprints remain usable. */
  assessment?: { applicability: string; misconception: string; demonstration: string };
};

export type QuizEducationalCoverage = {
  planned: number;
  covered: number;
  remaining: Array<{ id: string; concept: string; objective: string }>;
  status: "complete" | "incomplete";
  budget?: { allocated: number; minimum: number; sourceRanges: number; selectedRanges: number;
    plannedBatches?: number; reviewedBatches?: number; selectedPages?: number; unscheduledSlots?: number;
    unselectedRanges: number; inspectedPages: number; detectedSignals: number; openSlots: number };
};

export type DocumentSection = {
  id: string;
  title: string;
  startPage: number;
  endPage: number;
  source: "outline" | "heading" | "inferred";
  role?: "instruction" | "front_matter";
  objectives?: string[];
  headings?: string[];
};

export type LearningObjective = {
  id: string;
  concept: string;
  objective: string;
  sourceExcerpt: string;
  family: string;
  secondaryFamily?: string;
};
export type LearningPlan = { objectives: LearningObjective[]; limitations: string[] };
export type AcademicProfile = {
  version: "academic-v1";
  /** Missing on published legacy operations. */
  policy?: 2;
  specialist?: "mistral" | "minimax";
};

export type ProfessionalNote = EvidenceReference & {
  id: string;
  relationship: string;
  pdfQuote: string;
  support: string;
  limitation: string;
  applicability: string;
  agreement: "extends" | "agrees" | "conflicts";
  startPage: number;
  endPage: number;
};

export type GenerationOperation = {
  academicProfile?: AcademicProfile;
  schema: 1 | 2;
  sectionQuiz?: import("./section-quiz").Contract;
  headSignature?: string;
  sectionReading?: { projection?: "required-v1"; evidenceDigest?: string; root: string; scope: string; at: number; digest: string; revision: string };
  id: string; subject: string; documentId: string; sourceMd5: string;
  kind: "summary" | "quiz"; startedAt: string;
  understandingFormat?: "source-spans-v1";
  quizPlan?: "coherent-quiz-v1";
  executionPlan?: import("./limits").NemotronLearningPlan;
  quizEvidence?: "option-quotes-v1";
  quizProfile?: typeof import("./limits").ADAPTIVE_QUIZ_PROFILE | typeof import("./limits").BOUNDED_QUIZ_PROFILE;
  quizBudget?: import("./quiz-budget").QuizBudget;
  summaryVerification?: 1;
  sourceFormat?: "layout-v2";
  knowledge?: { id: string; peers: string[] };
};

export type GenerationIntent = "fresh" | "resume";
export type RecoverableGeneration = Pick<GenerationOperation, "id" | "kind" | "sourceMd5">;

export type ArtifactRecord = {
  sectionSignature?: string;
  sectionProof?: { scope: string; manifest: string; links: { slot: string; role: string; decision: string; objective: string }[] };
  professionalNotes?: ProfessionalNote[];
  assessmentReview?: {
    clinical: number;
    theory: number;
    clinicalTarget: number;
    drafted: number;
    unresolved: string[];
    repaired: number;
    withheld: number;
  };
  schema: 1 | 2;
  id: string;
  documentId: string;
  sourceMd5: string;
  kind: "summary" | "quiz";
  createdAt: string;
  model: string;
  pageCount: number;
  readablePages: number;
  emptyPages: number[];
  chunkCount: number;
  ruleVersion?: string;
  summaryProfile?: string;
  sections?: DocumentSection[];
  assessedSectionIds?: string[];
  evidenceMode?: EvidenceMode;
  evidenceReferences?: EvidenceReference[];
  modelsUsed?: string[];
  generation?: { operationId: string; startedAt: string };
  learningObjectives?: LearningObjective[];
  assessedObjectiveIds?: string[];
  educationalCoverage?: QuizEducationalCoverage;
  academicReview?: { considered: number; unresolved: number; unreviewed: number };
  knowledgeRefs?: string[];
  planningLimitations?: string[];
  completion?: "complete" | "partial";
  resumable?: boolean;
  focusedRecoveryUsed?: true;
  focusedChoiceReviewVersion?: 1;
  coveredThroughPage?: number;
  plannedChunkCount?: number;
  requestedQuestionCount?: number;
  payload: { text: string; studySections?: SummaryStudySection[] } | { questions: QuizQuestion[] };
};

export type AttemptRecord = {
  intent?: string;
  binding?: string;
  schema: 1 | 2;
  id: string;
  artifactId: string;
  documentId: string;
  createdAt: string;
  answers: number[] | number[][];
  score: number;
  questionCount: number;
};

export type ExamDiscoveryRecord = {
  query: string[];
  outcome: "design" | "locator" | "revoked" | "no-match" | "unavailable";
  selected?: string;
  matches: Array<{ id: string; title: string; url: string; version: string; checked: string; permission: string;
    rights: string; score: number; disposition: string; reason: string }>;
};

export type MapRecord = {
  academic?: {
    examSearch?: ExamDiscoveryRecord;
    clinicalTarget: number;
    drafted: number;
    chapterGoals?: string[];
    priorityCoverage?: { goal: string; slot: string }[];
    substitution?: { reason: "foundational" | "no-discriminator"; quote: string };
    withheld: number;
    unresolved: string[];
    notes: ProfessionalNote[];
  };
  executionPlan?: GenerationOperation["executionPlan"];
  assessmentWorkVersion?: string;
  summaryWorkVersion?: string;
  schema: 2 | 3;
  subject: string;
  kind: "summary" | "quiz";
  documentId: string;
  sourceMd5: string;
  chunkIndex: number;
  chunkCount: number;
  startPage: number;
  endPage: number;
  pageCount: number;
  requestedCount: number;
  textHash: string;
  boundaryContextHash?: string;
  understandingHash?: string;
  emptyPages: number[];
  ruleVersion?: string;
  summaryProfile?: string;
  section?: DocumentSection;
  wordTarget?: number;
  plannedFormats?: ResponseType[];
  plannedFamilies?: string[];
  digest?: string;
  summaryBlocks?: SummaryStudyBlock[];
  summaryTargets?: SummaryClaimTarget[];
  summaryUncovered?: number;
  knowledgeRefs?: string[];
  summarySelections?: SummarySelectionBlock[];
  summaryReviewRevision?: string;
  summaryReviewBaseSignature?: string;
  summaryReselection?: { revision: string; planId: string; baseSignature: string };
  questions?: QuizQuestion[];
  evidenceMode?: EvidenceMode;
  evidenceReferences?: EvidenceReference[];
  modelsUsed?: string[];
  operationId?: string;
  objectives?: LearningObjective[];
  quizBlueprint?: QuizAssessmentOpportunity[];
  planningLimitations?: string[];
  segmentStatus?: "complete" | "partial";
  retryWork?: string[];
  segmentRetry?: { revision: number; requestId: string };
  focusedChoiceReviewVersion?: 1;
  duplicateRepair?: { round: number; planHash: string; baseSignature: string };
  questionReviewRevision?: string;
  reviewBaseSignature?: string;
};

export type SummaryClaimTarget = { id: string; relation: string; sources: string[] };

export type SummaryStudyBlock = {
  heading?: string;
  text: string;
  sources: Array<{ page: number; blockId: string; spanId?: string }>;
};

export type SummaryStudySection = {
  sectionId: string;
  blocks: SummaryStudyBlock[];
};

export type SummarySelectionBlock = {
  heading: string;
  headingLocation: { page: number; line: number };
  passages: Array<{ text: string; spans: Array<{ page: number; fromLine: number; lines: string[] }> }>;
};

export type SignedMap = { map: MapRecord; signature: string };

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  trashed?: boolean;
  size?: string;
  md5Checksum?: string;
  version?: string;
  modifiedTime?: string;
  capabilities?: { canDownload?: boolean };
};
export type ChunkProgress = { pending: true; stage: string; focusedTargets?: number; maxRequests?: number };
export type ChunkResult = SignedMap | ChunkProgress;
export type QuizRepair = { round: number; chunkIndexes: number[] };
export type FinalizeResult = { artifact: ArtifactRecord } | { repair: QuizRepair };
