export const nemotronRequestModel = "nvidia/nemotron-3.5-super-vl-120b-a12b";
export const nemotronResponseModel = "private/nvidia/nemotron-3.5-super-120b-a12b";
export const nemotronStudyProfile = "nemotron-super-high";
export const mechanicalStudyDelivery = "mechanical-v1";
export const catalogAuthorDelivery = () => process.env.MARGIN_STUDY_EVIDENCE_CONTRACT==="5";

export function mechanicalStudyRuntime() {
  return process.env.MARGIN_STUDY_WORKFLOW === "catalog-v6";
}

export function nemotronOnlyRuntime() {
  return process.env.MARGIN_STUDY_PROFILE === nemotronStudyProfile;
}
