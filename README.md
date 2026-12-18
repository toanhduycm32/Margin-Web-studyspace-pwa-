# Margin — private Google Drive PDF reader and AI learning app

An iPhone-first web app for reading PDFs stored in your Google Drive. It opens the original PDF in a continuous reader, saves your reading position and learning resources in your Drive app data, and uses NVIDIA for whole-document summaries and quizzes.

Margin supports **multiple explicitly authorized Google accounts** at the same URL. Each person signs in independently and keeps PDFs, reading progress, summaries, quizzes, and usage records in their own Google Drive. There is no Supabase dependency or hosted database.

## What is implemented

- Google OAuth with a verified-email allowlist, independent encrypted HTTP-only sessions, and token refresh.
- Google Picker for selecting an existing PDF or uploading a new one to Drive. A separate permission step keeps private app data access out of Picker. Use the same Google account, then reload any older open tabs.
- In the Reader, **Lưu ghi chú vào Drive và tải Markdown** stores selected chapter relationships privately and downloads a Markdown copy. The copy can include related material from the same private library. Check it against the pages before sharing. Export uses no inference.
- The established V6 path can exceed the target bank size. New bounded Quiz, independent Summary verification and optional chapter context remain off by default. See [runtime boundaries](ARCHITECTURE.md#knowledge-and-context-lifecycle) and [qualification evidence](AI_QUALITY_DECISIONS.md#offline-consolidation--14-december-2026) before enabling any candidate.
- PDF library, in-app continuous scrolling, lazy page rendering, and saved reading position.
- Vietnamese whole-PDF learning with lesson summaries, source-grounded questions, shuffled options, exact-set scoring and saved attempts.
- Drive `appDataFolder` storage for library references, intermediate results, artifacts, attempts, and reading progress.
- Installable web app manifest and iPhone Home Screen icons.

Original PDF pages without extractable text are reported separately from front matter, textbook self-tests and references deliberately excluded from learning input. The app does not perform OCR or interpret image-only details. The file limit is 250 MB. Learning preparation supports up to 5,000 pages and 80 major sections. The non-budgeted learning path has a 160-segment limit. Bounded Quiz uses its own range and slot limits. The two actions are “Tóm tắt tài liệu” and “Tạo trắc nghiệm”, with explicit regeneration. A fresh operation sends extracted text to NVIDIA-hosted Nemotron 3.5 Super VL. Fresh quizzes plan learning targets per lesson window, then draft and independently verify questions. Margin checkpoints the operation privately and publishes the accepted material to Drive. The Reader shows unassessed essential targets with a continuation action when attempts remain. See [STATUS.md](STATUS.md) for observed coverage, output quality and release qualification.

Each PDF has a current summary and a current quiz. Older resources stay available in the learning history. The Reader shows the latest recorded score and date for the opened Quiz. Saved attempts stay linked to the bank that was graded. A partial result stays separate from the previous complete resource. The server confirms the saved content with a Drive readback and uses operation identity and ordering to recover an interrupted publication. [Architecture and recovery limits](ARCHITECTURE.md)

## Run locally on Windows

1. Install Node.js 22.13 or newer and pnpm.
2. From this folder, run `pnpm install`.
3. Fill the empty values in **this folder's `.env.local`**. Set `AUTHORIZED_GOOGLE_EMAILS` to a comma-separated list of every allowed account. Do not send secrets in chat or commit this file. `.env.example` documents the variable names. Keep the existing `SESSION_SECRET` stable.
4. Run `pnpm dev`, then open `http://localhost:3000`.

For supervised long local qualification, set `MARGIN_LOCAL_LONG_RUNNING=1` in local process configuration or `.env.local`, then restart the server. Long-local mode streams provider responses and removes the local provider and route wall deadlines. Inactivity detection, cancellation, output validation, checkpoints and quotas still apply. Google access tokens refresh before Drive writes when a long inference outlives a token. This mode requires a loopback `APP_ORIGIN`. Vercel runs with the hosted deadlines. Local OAuth requires the localhost origin and callback listed below in Google Cloud.

| Variable | Value |
| --- | --- |
| `APP_ORIGIN` | `http://localhost:3000` locally; `https://margin-web-studyspace-pwa.vercel.app` in Vercel Production. No path or trailing slash. |
| `AUTHORIZED_GOOGLE_EMAILS` | Comma-separated, exact verified emails for every allowed user. Include the current owner and the second user. This takes precedence over `OWNER_EMAIL`. |
| `OWNER_EMAIL` | Deprecated single-user fallback if `AUTHORIZED_GOOGLE_EMAILS` is absent. Do not use it for the multi-user deployment. |
| `GOOGLE_CLIENT_ID` | OAuth 2.0 **Web application** client ID. |
| `GOOGLE_CLIENT_SECRET` | Secret for that same Web application client. Server-side only. |
| `SESSION_SECRET` | Stable random base64 value representing at least 32 bytes. Already generated in local `.env.local`. Use the same value in production if you want existing sessions to survive a deployment change. |
| `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY` | Google Picker browser API key. Public by design; restrict it to your site origins and Google Picker API. |
| `NEXT_PUBLIC_GOOGLE_APP_ID` | Numeric Google Cloud project **number** for Picker, not the project ID. |
| `NVIDIA_API_KEY` | NVIDIA API key. Server-side only. Reader works without it; summaries and quizzes do not. |
| `MARGIN_ASSESSMENT_REASONING` | Optional override for the earlier MiniMax assessment path. Fresh Nemotron operations use their own reasoning policy. |
| `AI_DAILY_CALL_LIMIT` | Optional per-user UTC-day model-call limit; default `200`, allowed `1`–`1000`. |
| `MARGIN_ADAPTIVE_QUIZ` | Experimental profile for fresh Quiz operations. Set to `1` for qualification. The default selects the existing V6 profile. Already-started operations retain their profile on resume. |
| `AI_ACCOUNT_CONCURRENCY` | Optional per-account concurrent AI requests per Node process; default `5`, allowed `1`–`6`. |
| `AI_PROCESS_CONCURRENCY` | Optional concurrent AI requests per Node process across accounts; default `5`, allowed `1`–`16`. This is not a distributed cap across Vercel instances. |

The `NEXT_PUBLIC_` values are built into the browser bundle. Set them before `pnpm build` and rebuild after changing them.

## Google Cloud setup

1. Create/select a Google Cloud project. Enable **Google Drive API** and **Google Picker API**.
2. Configure the Google Auth Platform consent screen. Use an **External** audience unless your Google Workspace setup calls for Internal. While the app is in **Testing**, add **both actual Google emails** as test users. Keep the app's authorized domain and publishing status compliant with Google's console requirements. The application's own email allowlist remains required even if Google's consent screen is In production.
3. Add these scopes: `openid`, `email`, `https://www.googleapis.com/auth/drive.file`, and `https://www.googleapis.com/auth/drive.appdata`. The latter two allow access to PDFs selected with Picker and to this app's private Drive records.
4. Keep the existing **Web application** OAuth client. Under **Authorized JavaScript origins**, enter `http://localhost:3000` and `https://margin-web-studyspace-pwa.vercel.app`. Under **Authorized redirect URIs**, enter `http://localhost:3000/api/auth/callback` and `https://margin-web-studyspace-pwa.vercel.app/api/auth/callback`. Leave **Use this client for an AI-powered agent** off: NVIDIA writes study content but does not autonomously act through Google Workspace. No new OAuth client or scopes are needed for the second user.
5. Restrict the Picker API key to **Google Picker API**. For **Website restrictions**, include `http://localhost:3000`, `http://localhost:3000/*`, `https://margin-web-studyspace-pwa.vercel.app`, `https://margin-web-studyspace-pwa.vercel.app/*`, and `https://docs.google.com/*`. The Picker iframe needs the Google Docs referrer. Keep the numeric Google Cloud project number in `NEXT_PUBLIC_GOOGLE_APP_ID`.
6. Each authorized user opens Margin on their own device, selects **Kết nối Google Drive**, and approves the same scopes. Each user's Drive library is separate.

Google OAuth **External / Testing** refresh tokens can expire after seven days for these Drive scopes. For reliable long-term use, review Google's production consent and verification requirements in the console. If permission expires, reconnect in the app. [Google's scope classification](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) lists `drive.file` and `drive.appdata` as non-sensitive.

Official references: [OAuth web-server flow](https://developers.google.com/identity/protocols/oauth2/web-server), [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth), [Drive app data](https://developers.google.com/workspace/drive/api/guides/appdata), [Picker setup](https://developers.google.com/workspace/drive/picker/guides/web-picker).

## Continuing an interrupted generation

Closing the study panel while keeping the reader visible allows generation to continue. Hiding the page, switching apps, locking the phone or losing connectivity can pause it. Before the next request, the reader waits for visibility and connectivity. Closing and reopening the same browser or PWA can carry its saved operation identifier. On another device or after clearing local storage, “Tiếp tục” can still appear when the same account and PDF revision have a compatible operation visible in recent Drive records with a saved map or eligible inference checkpoint. If no compatible operation can be found, start a new one. Generation advances while the Reader is active. An interrupted replacement leaves the previous accepted resource available.

## NVIDIA setup

Use the existing server-side `NVIDIA_API_KEY`. Fresh operations use `nvidia/nemotron-3.5-super-vl-120b-a12b`. Explicit continuations of earlier MiniMax operations use their recorded execution path. Hosted provider, route and function limits are 260, 280 and 300 seconds respectively. [Current local and hosted qualification](STATUS.md)

Each new provider call counts toward the user's daily limit. Completed responses are checkpointed for reuse. Per-user Drive usage records and process-local concurrency limits reduce abuse. Each Vercel instance maintains its own concurrency counter. [Multi-user architecture](MULTI_USER_ARCHITECTURE.md)

Summaries select source-grounded PDF passages. Quiz generation may retrieve separately labeled public evidence for a relevant clinical topic; foundational anatomy does not trigger unrelated treatment searches. PDF text and private titles are not sent to the public search service. Source-based learning is not a claim of current clinical guidance.

## Deploy for iPhone access

The deployed origin is `https://margin-web-studyspace-pwa.vercel.app`; your PC need not stay on. Both authorized emails are configured. A real simultaneous two-account AI check still needs both users' interactive sessions.

1. This app is published as the root of its own Git repository. Keep `.env.local`, `node_modules`, and `.next` out of Git (already ignored). If deploying from the original larger workspace instead, set the hosting **Root Directory** to `pdf-reader-ai`.
2. In the existing Vercel project's **Settings → Environment Variables → Production**, retain the verified allowlist, Google/Picker credentials, session secret and NVIDIA key. The existing production origin is `https://margin-web-studyspace-pwa.vercel.app`. `MARGIN_LOCAL_LONG_RUNNING` cannot extend Vercel runtime. `AI_DAILY_CALL_LIMIT=200`, `AI_ACCOUNT_CONCURRENCY=5` and `AI_PROCESS_CONCURRENCY=5` are optional explicit defaults; the current project has no explicit concurrency override. No new OAuth scope, allowlist or database is needed for this model change.
3. Redeploy after changing Vercel environment variables; they do not change an existing deployment. An already-listed user can sign in again from another device without editing Vercel settings. To add a **new** user later, update the allowlist and redeploy; while Google consent is in Testing, add that user to Google's test-user list too.
   For an additional edge guard, open **Vercel project → Firewall → Configure → New Rule**: condition **Path starts with `/api/ai/`**, action **Rate limit, 60 requests per minute per IP, then return 429**; review and publish the rule. Check the Firewall overview after two real users test it, since two people behind one IP share that limit. The application allowlist and per-user Drive quota remain the primary access controls.
4. Test each account in an independent browser profile or device at the same HTTPS URL: connect, pick or upload a PDF, read, generate a short summary and quiz, reload saved resources, and confirm the other account cannot see them. Test both sessions at the same time.
5. On iPhone, open the HTTPS URL in Safari, tap **Share → Add to Home Screen**, enable **Open as Web App** when offered, and tap **Add**. [Apple's current instructions](https://support.apple.com/en-az/guide/iphone/iphea86e5236/26/ios/26) describe this flow.

The production bundle, origin, OAuth redirect, and unauthenticated library denial were checked, but simultaneous AI use has not yet been verified with two real Google accounts or on two physical iPhones; see [STATUS.md](STATUS.md). Each user's Drive data survives code deployments. Existing finished artifacts and attempts remain readable. New artifacts and attempts use schema 2; new intermediate maps use schema 3, and old map caches are deliberately not reused.

## Maintainer references

Start with [Project Context](PROJECT_HANDOFF.md). Use [Atlas](ATLAS.md) to find the running path, [Quality Checks](QUALITY_CHECKS.md) for acceptance and the [testing specification](TESTING.md) for authorized execution. Check [STATUS](STATUS.md) for the current evidence and resumption state.

## Commands

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm start
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for data flow and limitations and [PROJECT_HANDOFF.md](PROJECT_HANDOFF.md) for the supplied requirements.
