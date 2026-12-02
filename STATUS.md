# Margin — current checkpoint

**3 December 2026.** The completed 222-page quiz trial, its opt-in harness, and this checkpoint are published to GitHub `main` in one follow-up commit. The trial produced 244 questions from 64/64 selected parts, but three calls exceeded the deployed 260-second provider limit. Detailed evidence is in ASSESSMENT_INTELLIGENCE_TRIALS.md; the raw output stays private in .git/review-fixtures/quiz-cloud-trial-full.json. A successful Vercel build does not qualify the deployed 222-page path.

**Checks:** The full-book live harness passed after resumption; pnpm typecheck passed; pnpm test passed 228 routine tests with four opt-in live tests skipped. Structural checks found valid answer indices and source locations, but five multi-answer questions had singular stems, 31 keyed at least three of four options, and sampled Vietnamese still contained typos. Thirty-three PDF pages have no extractable text, so the run did not read image-only content. Browser creation, Drive save/reload, and the deployed Vercel revision were not tested in this local trial.

**Next:** Correct the observed quiz wording and coverage defects, address hosted calls that exceed 260 seconds, then run an integrated browser/Drive qualification before describing the app as ready. The unrelated untracked source-clause-binding files remain local and are not part of this publication.
