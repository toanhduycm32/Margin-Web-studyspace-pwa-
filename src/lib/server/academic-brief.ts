import type { EvidenceReference } from "../shared/types";

export type ProfessionalEvidence = EvidenceReference & {
  id: string;
  abstract: string;
  kind: "curated_guideline_note" | "research_abstract";
  reviewedAt: string;
  limitation: string;
};

export type AcademicBrief = {
  context: string;
  blindEvidence?: string;
  focus: string[];
  clinicalTarget: number;
  professional: ProfessionalEvidence[];
  specialist?: "mistral" | "minimax";
};
