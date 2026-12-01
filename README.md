# Margin — private Google Drive PDF reader and AI learning app

An iPhone-first web app for reading PDFs stored in your Google Drive. It opens the original PDF in a continuous reader, saves your reading position and learning resources in your Drive app data, and uses NVIDIA for whole-document summaries and quizzes.

Margin supports **multiple explicitly authorized Google accounts** at the same URL. Each person signs in independently and keeps PDFs, reading progress, summaries, quizzes, and usage records in their own Google Drive. There is no Supabase dependency or hosted database.

## What is implemented

- Google OAuth with a verified-email allowlist, independent encrypted HTTP-only sessions, and token refresh.
- Google Picker for selecting an existing PDF or uploading a new one to Drive.
- PDF library, in-app continuous scrolling, lazy page rendering, and saved reading position.
- Vietnamese whole-PDF learning: section summaries and compact question groups, combined concept selection/generation, theory/clinical content, shuffled options, exact-set scoring and saved attempts.
- Drive `appDataFolder` storage for library references, intermediate results, artifacts, attempts, and reading progress.
- Installable web app manifest and iPhone Home Screen icons.

PDF pages without extractable text are reported. The app does not perform OCR or interpret images and diagrams. It refuses to save a partial result beyond 5,000 pages, 80 segments or 250 MB. Requested summaries/quizzes send extracted text to NVIDIA. The two actions remain “Tóm tắt tài liệu” and “Tạo trắc nghiệm”, with explicit regeneration. Each substantive section segment receives two to four questions, mostly multiple-correct; concept selection happens during generation without a separate planning call. This is a smaller study bank, not an exhaustive objective assessment. Vietnamese PDF-only summaries select ordered source passages, with application-owned rendering and conservative whitespace repairs; headings and clinical conditions are retained. Translations use reviewed Vietnamese prose. Both use soft length guidance. Both resources receive source-based model review. Completed drafts/reviews are private checkpoints; only complete accepted resources are published to Drive. See STATUS.md for actual qualification and release status; software tests alone do not establish clinical accuracy.

Each PDF has one current summary and one current quiz. A new accepted result replaces only its own type after successful storage. Failed generation leaves the accepted resource available. Immutable operation ordering prevents a delayed older job from winning; cleanup is scoped to the superseded resource and its own quiz attempts. Drive is not a transactional database; see the recovery limitations in ARCHITECTURE.md.

## Run locally on Windows

1. Install Node.js 22.13 or newer and pnpm.
2. From this folder, run `pnpm install`.
3. Fill the empty values in **this folder's `.env.local`**. Set `AUTHORIZED_GOOGLE_EMAILS` to a comma-separated list of every allowed account. Do not send secrets in chat or commit this file. `.env.example` documents the variable names. Keep the existing `SESSION_SECRET` stable.
4. Run `pnpm dev`, then open `http://localhost:3000`.

For supervised long local qualification, set `NVIDIA_MODEL=minimaxai/minimax-m3.1-flash` and `MARGIN_LOCAL_LONG_RUNNING=1` in local process configuration or `.env.local`, then restart the server. This removes local provider/route wall deadlines while preserving cancellation, output validation, checkpoints and quotas. The provider stream must continue making progress; five minutes without progress stops that request. Google access tokens refresh before Drive writes when a long inference outlives a token. This mode requires a loopback `APP_ORIGIN` and is disabled whenever `VERCEL` is set. It does not extend Vercel function duration or establish production model qualification. See `STATUS.md` for the current candidate and observed results.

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
| `NVIDIA_MODEL` | Selected primary: `minimaxai/minimax-m3.1-flash` for generation and review. Actual models are recorded with each artifact. Long-PDF quality and delivery acceptance are tracked in STATUS.md. |
| `NVIDIA_FALLBACK_MODEL` | Ignored by this candidate build. Automatic fallback is disabled until another model independently passes educational qualification. |
| `AI_DAILY_CALL_LIMIT` | Optional per-user UTC-day model-call limit; default `200`, allowed `1`–`1000`. |
| `AI_PROCESS_CONCURRENCY` | Optional simultaneous model calls per Node process; default `4`, allowed `1`–`16`. One call per user is always enforced per process. |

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

Closing the study panel while keeping the reader visible allows generation to continue. Hiding the page, switching apps, locking the phone or losing connectivity can pause it. Before the next request, the reader waits for visibility and connectivity. Closing and reopening the same browser/PWA retains an account-, PDF-version-, action- and rule-scoped operation identifier and offers “Tiếp tục”; accepted content remains in the user's Drive. Clearing browser storage, a different device, or a changed generation rule requires a new operation. This is recovery, not a continuously running background worker. An interrupted replacement never replaces the previous accepted resource.

## NVIDIA setup

Use the existing `NVIDIA_API_KEY`; it remains server-side. The selected MiniMax M3.1 Flash model now handles generation and review. There is no automatic outage fallback. The owner prioritizes a working, source-grounded 50–200+ question bank for long PDFs, with 2–3 actual quality runs. Hosted provider/route/function limits remain 260/280/300 seconds; successful local work alone does not establish hosted delivery. See STATUS.md for current evidence; older Mistral trials are historical.

MiniMax uses the published low/high reasoning controls and recommended sampling parameters. Each provider call, including review and repair, counts toward the user's daily limit. Completed responses are checkpointed before another inference begins. Source translation cannot provide the literal source-preservation guarantee used for Vietnamese PDF summaries. Per-user Drive usage records and process-local concurrency limits reduce abuse; these are not atomic across separate Vercel instances. See [MULTI_USER_ARCHITECTURE.md](MULTI_USER_ARCHITECTURE.md).

Summaries select source-grounded PDF passages. Quiz generation may retrieve separately labeled public evidence for a relevant clinical topic; foundational anatomy does not trigger unrelated treatment searches. PDF text and private titles are not sent to the public search service. Source-based learning is not a claim of current clinical guidance.

## Deploy for iPhone access

The deployed origin is `https://margin-web-studyspace-pwa.vercel.app`; your PC need not stay on. Both authorized emails are configured. A real simultaneous two-account AI check still needs both users' interactive sessions.

1. This app is published as the root of its own Git repository. Keep `.env.local`, `node_modules`, and `.next` out of Git (already ignored). If deploying from the original larger workspace instead, set the hosting **Root Directory** to `pdf-reader-ai`.
2. In the existing Vercel project's **Settings → Environment Variables → Production**, retain the verified allowlist, Google/Picker credentials, session secret and NVIDIA key. The existing production origin is `https://margin-web-studyspace-pwa.vercel.app`. Keep `NVIDIA_MODEL=minimaxai/minimax-m3.1-flash` for the selected model. `MARGIN_LOCAL_LONG_RUNNING` cannot extend Vercel runtime. `AI_DAILY_CALL_LIMIT=200` and `AI_PROCESS_CONCURRENCY=4` are optional explicit defaults; no new OAuth scope, allowlist or database is needed for this model change.
3. Redeploy after changing Vercel environment variables; they do not change an existing deployment. An already-listed user can sign in again from another device without editing Vercel settings. To add a **new** user later, update the allowlist and redeploy; while Google consent is in Testing, add that user to Google's test-user list too.
   For an additional edge guard, open **Vercel project → Firewall → Configure → New Rule**: condition **Path starts with `/api/ai/`**, action **Rate limit, 60 requests per minute per IP, then return 429**; review and publish the rule. Check the Firewall overview after two real users test it, since two people behind one IP share that limit. The application allowlist and per-user Drive quota remain the primary access controls.
4. Test each account in an independent browser profile or device at the same HTTPS URL: connect, pick or upload a PDF, read, generate a short summary and quiz, reload saved resources, and confirm the other account cannot see them. Test both sessions at the same time.
5. On iPhone, open the HTTPS URL in Safari, tap **Share → Add to Home Screen**, enable **Open as Web App** when offered, and tap **Add**. [Apple's current instructions](https://support.apple.com/en-az/guide/iphone/iphea86e5236/26/ios/26) describe this flow.

The production bundle, origin, OAuth redirect, and unauthenticated library denial were checked, but simultaneous AI use has not yet been verified with two real Google accounts or on two physical iPhones; see [STATUS.md](STATUS.md). Each user's Drive data survives code deployments. Existing finished artifacts and attempts remain readable. New artifacts and attempts use schema 2; new intermediate maps use schema 3, and old map caches are deliberately not reused.

## Commands

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm start
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for data flow and limitations and [PROJECT_HANDOFF.md](PROJECT_HANDOFF.md) for the supplied requirements.
