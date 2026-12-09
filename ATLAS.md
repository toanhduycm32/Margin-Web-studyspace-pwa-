# Margin Atlas

Start with [STATUS.md](STATUS.md) for the current checkout and observed delivery state. [ARCHITECTURE.md](ARCHITECTURE.md) explains execution and persistence. [VIETNAMESE_LEARNING_CONTEXT.md](VIETNAMESE_LEARNING_CONTEXT.md) owns the learning standard. [AI_QUALITY_DECISIONS.md](AI_QUALITY_DECISIONS.md) owns the evidence and design decisions.

| User path or question | Implementation owner | Verification |
| --- | --- | --- |
| Sign in, choose a PDF, and stream pages | [OAuth routes](src/app/api/auth), [session and origin](src/lib/server/session.ts), [library routes](src/app/api/library) and [Google Drive](src/lib/server/google.ts) | Session, token-refresh, and Google storage tests. Use an authenticated Reader for a live check. |
| Read and divide the PDF | [Reader](src/app/read/[id]/reader-client.tsx), [learning source](src/lib/client/learning-source.ts), [source window](src/lib/shared/source-context.ts) and [exact span catalog](src/lib/shared/source-catalog.ts) | Learning source, source window, and navigation tests. Compare PDF page, extracted text, and citation when a source looks wrong. |
| Start or resume Quiz or Summary | [Begin route](src/app/api/ai/begin/route.ts), [plans](src/lib/shared/limits.ts), [pipeline](src/lib/server/pipeline.ts) and [checkpoint policy](src/lib/server/generation-checkpoints.ts) | Pipeline checkpoint and resume tests. Keep the stored plan for a resumed operation. |
| Draft new Quiz questions | [Quiz V5 workflow](src/lib/server/quiz-learning-v5.ts), [assessment skills](src/lib/server/quiz-assessment-skills.ts) and [question normalizer](src/lib/server/model-centric-generation.ts) | Compare targets, declared formats and normalized counts. A model output can contain conflicting keys, duplicate targets or valid siblings. |
| Verify keys, repair an item, and publish | [Independent solve](src/lib/server/quiz-evidence-review.ts), [review and repair](src/lib/server/quiz-learning-v5.ts), [bank selection and scoring](src/lib/shared/quiz.ts) | [Checkpoint tests](src/lib/server/pipeline-checkpoints.test.ts) verify stage replay, a repaired sibling, quarantine and exact-set scoring. Read the quality decisions for actual material comparisons and limits. |
| Generate Summary or reopen a prior Quiz operation | [Versioned Nemotron work unit](src/lib/server/nemotron-learning.ts), [summary normalizer](src/lib/server/summary-work.ts), and [legacy assessment path](src/lib/server/assessment-work.ts) | Existing Summary and legacy Quiz tests protect original plan behavior. |
| Save, reload, navigate, and score | [Finalize route](src/app/api/ai/finalize/route.ts), [Drive store](src/lib/server/store.ts), [artifacts and attempts](src/app/api/artifacts), and [scoring](src/lib/shared/quiz.ts) | Store, navigation and scoring tests. Compare the saved artifact ID and quiz count after Reader reload. |

## Investigating a failure

1. Locate the failing operation and plan. Compare PDF ID, MD5, core page range and neighboring context before comparing learning output.
2. For a wrong result, read the question, every choice, and the exact source excerpt. Record whether the missing premise is absent from extraction, visible in an allowed span, or outside the current window. Page navigation tests establish placement; a true premise must still appear in the source.
3. For stalled generation, distinguish queue wait, provider outcome, checkpoint replay, and Drive confirmation. One HTTP 202 can mean the draft was saved and the next request can review it. Logs show provider timing and counts without PDF text.
4. For an unexpected replacement, compare the operation and artifact IDs and whether the accepted artifact is partial or complete. Reopen the intended historical bank before checking attempts pinned to it.

Historical designs remain in Git and dated decisions. Private fixtures and local model receipts live under `.git/review-fixtures`. They contain private work material and stay out of the product.
