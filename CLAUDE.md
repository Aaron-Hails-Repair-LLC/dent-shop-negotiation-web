# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

**DSM Negotiator** — the standalone web app for the AI insurance-negotiation product of Dent Shop
Manager (hail/PDR auto-body shops). Live at https://ai.dentshopmanager.com. GitHub:
`ahmedtanjim/dent-shop-negotiation-web`.

- **A thin client over `dent_shop_api`** (`../dent_shop_api`, .NET). All AI drafting, tactic
  analysis, legal citations/guardrails, the Total Loss Invoice math, billing and entitlements live
  in the API. This app only renders and posts. Never add legal reasoning, prompt text, money math
  or plan gating logic here; if the client needs it, the API should return it.
- **One account with the CRM** (`../dent_shop_manager_web`, app.dentshopmanager.com). Sign-up and
  billing live on the CRM: `/register` redirects to `${CRM_URL}/signup?plan=ai&next=negotiator`.
  The two apps do **not** share a session (this app uses `localStorage` keys `dsm_neg_*`); they hand
  the user across with a one-time code bound to the receiving tab (PKCE, `src/utils/pkce.ts`):
  - CRM → here: the CRM opens `/auth/handoff/start?redirect=…` (`HandoffStartView`), which keeps a
    verifier in this tab and sends its challenge to `${CRM_URL}/auth/handoff/out`; the CRM mints the
    code and returns to `/auth/handoff?code=…&redirect=…` (`HandoffView`), which calls
    `POST /api/auth/handoff/exchange` with code + verifier (asks before switching to a different
    account). A link minted in another browser fails here — that's the point.
  - Here → CRM: `goToCrm(path)` opens `${CRM_URL}/auth/handoff/start?next=…`; the CRM's tab keeps the
    verifier and calls our `/auth/handoff/out` (`HandoffOutView`), which mints with
    `POST /api/auth/handoff {shopId, challenge}` — straight on when it came from the CRM, otherwise
    after a "Continue" — and sends the code back. Signed out here: the plain CRM URL.
- `/terms` and `/privacy` hop to the CRM's pages (one policy for both apps).

## Commands

```bash
npm install
npm run dev       # Vite on http://localhost:5174 (the API's dev CORS allows 5173 + 5174)
npm test          # Vitest unit tests (happy-dom), once; `npm run test:watch` re-runs on save
npm run build     # vue-tsc -b (type-check, tests included) + vite build -> dist/
npm run preview   # serve dist/ (the landing at /welcome.html; `/` is the SWA rewrite in production)
```

`npm test` then `npm run build` is the CI gate. There is no `build:all`, `build:site` or lint script
on `main` (see Landing page).
Locally the API must run on `http://localhost:5080` (`dotnet run --project src/DentShop.Presentation`
in `dent_shop_api`). Without `Anthropic:ApiKey` the API uses a deterministic fake assistant, so
every flow works with placeholder drafts. "Back to the shop" links go to `http://localhost:5173`
(the CRM dev server) unless `VITE_CRM_URL` is set.

## Structure

Vue 3.5 + TypeScript + Vite 6 + Pinia 2 + vue-router 4; `lucide-vue-next` icons, `driver.js`
tours, `@sentry/vue` (lazy). `@/` aliases `src/`. No markdown or UI library.

- `src/main.ts` — app bootstrap; reload-once on `vite:preloadError`; `watchForNewBuild`; lazy Sentry.
- `src/App.vue` — top bar, theme toggle, help (?) menu (**Guide for this page** — the `negotiator` guide on
  dentshopmanager.com/help at the part for the page, new tab; **Total loss onboarding** — `TOTAL_LOSS_GUIDE_URL`, the
  shop's guide to what insurers do on a total loss, also a dismissible "New to total losses?" card on `CasesView`
  (hidden per browser, localStorage `dsm_neg_tl_guide_hidden`); replay walkthrough; Help & support), 402
  subscription banner, 429 fair-use banner, paywall watcher; mounts `HelpSupportModal`.
- `src/router/index.ts` — routes + the auth/plan guard; `setTitle`, SEO and GA per route.
- `src/api/` — `client.ts` (fetch wrapper: bearer, 401 → `/login?redirect=`, 402/429 handling,
  `ApiError{status, code, body}`, `download()`), `auth`, `handoff`, `billing`, `usage`,
  `negotiation` (all case endpoints under `/api/shops/{shopId}/negotiation`; `getCar` labels the
  linked car, `listCars` loads the whole garage for the picker only), `customers`,
  `shops`, `support` (support address from the public `GET /api/app/contact`, API setting
  `App:SupportEmail`; fallback `dentshopmanager@gmail.com`; loaded in `main.ts`), `types.ts`
  (wire DTOs — keep in step with the API's `Dtos/`).
- `src/stores/` — `auth` (session in `localStorage`; role gates as computeds: `isOwner`,
  `canManageCases`, `canDeleteCases`, `canEditShopRates` (owner/manager — the shop profile PUT is
  `[ShopOwnerOrManager]`), `canSeeUsage` — use these, never role string literals in a component),
  `entitlement` (the shop's plan; "unknown" is never treated as the AI plan; `readOnly` = the AI
  plan ended but the shop had cases).
- `src/views/` — `LoginView`, `HandoffView`, `EmbedView` (`/embed`, inside the CRM car page),
  `PaywallView` (`/upgrade`), `CasesView` (`/cases`), `CaseWorkspaceView` (`/cases/:id`), `NotFoundView`.
- `src/components/` — `TimelinePanel` (the correspondence docket: paste/.eml intake, tactic read,
  mark-sent; one collapsible row per email with its replies under it, `utils/docket`), `DraftPanel` +
  `DraftQuestions` (drafting; opened inside the timeline, never a column of its own), `DraftFeedback` (the box under a draft:
  what it got wrong or left out → the letter written again), `CaseSidebar` (case details + linked car,
  uploads), `InvoiceCard` (Total Loss Invoice + PDF), `LetterColumns` (generated letters),
  `AskAiPanel` (the workspace's **Ask AI** tab), `AttachFiles` (pick or upload case files for the
  assistant to read; used by Ask AI and `DraftFeedback`),
  `DtpLink` (under the case title: **Download DTP** = the linked car's newest `SignedDtp` file through the
  CRM's own car-file endpoints; none → Upload signed DTP (to the car, `docType=SignedDtp`) / Print DTP to
  sign (`…/documents/dtp.pdf`); no car → how to link one — owner 2026-12-01, insurers always ask for it),
  `BlanksNotice`, `NewCaseModal`, `CustomerPicker` (CRM customers), `ShopRatesModal` (sends only
  the boxes edited since it opened; untouched = null = keep),
  `HelpSupportModal` (Help & support), `DateField`,
  `StatusPill`, `TacticBadge`, `PrivacyChoicesLink`.
- Unit tests sit next to the code as `*.test.ts` (Vitest + happy-dom + `@vue/test-utils`,
  `vitest.config.ts`); `src/landing.test.ts` runs the landing's form script against `welcome.html`.
- `src/utils/` — `letterMarkdown` (letter renderer + rich clipboard), `placeholders` (blank
  detection), `theme`, `format` (cents/dollars/dates), `amount` (strict money parsing),
  `safeRedirect` (the one `?redirect` / `?next` rule), `freshBuild`, `seo`, `uploads` (25 MB limit),
  `caseBody`, `emlHeaders`, `flushOnLeave`, `escapeToClose`, `invoiceFigures` (which invoice
  figures show), `readOnly` (the case workspace's read-only flag),
  `help` (`openHelp()`), `supportReport` (support details / mailto builder; same file as the CRM's),
  `helpGuides` (the help centre's address, route → section of the `negotiator` guide; its test fails
  if a route has no entry or a section isn't in the list — the help centre's `src/help/app-links.ts`
  fails its build if one of those sections disappears, so change both together).
- `src/analytics/` — `ga.ts`, `sentry.ts`, `privacy.ts` (opt-out + Global Privacy Control).
- `src/tour.ts` + `src/styles/tour.css` — driver.js tours on `[data-tour]` anchors.
- `public/staticwebapp.config.json` — SWA routing fallback, cache headers, security headers + CSP.
- `public/welcome.html` + `public/welcome-assets/` — the public landing page at `/` (SWA
  rewrite, with its own CSP allowing Webflow's image/video hosts). It is a static copy of the
  Webflow page "AI site home", rendered through `dent_shop_home`'s `Webflow.astro` layout, with
  inline scripts moved to `welcome-assets/welcome-N.js` (CSP) and relative links made absolute to
  dentshopmanager.com. `welcome-assets/visit-source.js` (growth plan 2026-11-19; same copy as
  `dent_shop_home`'s `Webflow.astro`) keeps how the visit reached us — utm_*, the ad network of a
  click id (never the id), the outside website, the first page — in localStorage `dsm_attr` for 30
  days (not under GPC or the opt-out) and adds it to the sign-up links; the SPA does the same at
  boot (`src/utils/visitSource.ts`, `rememberVisit()` in `main.ts`) and uses `withVisit(SIGNUP_URL)`
  for the login page's "Create your shop" and the `/register` redirect. Its total-loss training form (`welcome-2.js`, same script as the apex
  site's `Webflow.astro`) POSTs the lead to `https://api.dentshopmanager.com/api/public/leads`
  (`data-source="ai-home"`, hidden `website` honeypot, `<p data-consent>` wording sent as consent;
  the API's `Marketing:LeadOrigins` must list `https://ai.dentshopmanager.com` or the browser
  blocks it) and then opens the video at `data-redirect` whatever the answer, after 3 s at most.
  The page's CSP already allows that `connect-src`; never add inline script (`script-src 'self'`).
  **"Call me now" (AI call-back, owner 2026-12-10):** `public/welcome-assets/callback-box.js` (loaded before the form script) asks
  the separate call-back app (repo `dsm_lead_calls`) `GET /api/public/status`; only when it answers `callsOn: true`
  does an UNTICKED box appear under the Phone field with the app's exact words (`consentText`, as text, never HTML;
  wording pending lawyer review). Ticked ⇒ the phone is required and the form script also POSTs
  `/api/public/call-requests` (with the words' `consentVersion`) and shows the app's answer for ~2 s before the video.
  No form with a Phone field ⇒ no request at all. The file is copied byte for byte in both sites: keep them in step.
  Its address is the `data-calls-url` on its script tag in `welcome.html` (`https://calls.dentshopmanager.com`, in the
  CSP `connect-src` of `/` and `/welcome.html`). Tests: `src/callback-box.test.ts`.
  To update it: export the Webflow page (dent_shop_home `webflow-export/SPEC.md`), build it there
  as a temporary page, and redo those steps (keep the form script and fields). `/welcome` 301s to
  `/`; `welcome-0.js` sends a signed-in visitor to `/cases`. The SPA's `/` route (`welcome`) goes to
  the cases when signed in and otherwise leaves the SPA for it.

## Key flows

0. **Inside the shop system's car page** (owner 2026-11-26: the black "DSM Negotiator" tab on
   app.dentshopmanager.com/claims/:id/negotiator shows "the whole negotiator page … on desktop").
   The CRM frames `/embed?redirect=/cases/:id&theme=light|dark` (`EmbedView`). `utils/embed.ts`
   (`isEmbedded()` = `window.self !== window.top`, unit-tested) changes four things while framed:
   (a) the session lives in **sessionStorage** (`sessionStore()`, used by the auth store, `client.ts`
   and Sentry), so the frame never moves the session of a Negotiator tab open elsewhere in the
   browser; (b) sign-in is the PKCE hand-off over `postMessage` — the frame keeps the verifier, posts
   `dsm-negotiator:handoff-request {challenge}` to `CRM_URL` only, takes `dsm-crm:handoff-code {code}`
   only from `CRM_URL` + `window.parent` (`fromParent`), and exchanges it; a 401 or a signed-out
   page goes back to `/embed`, never `/login`; (c) **no top bar** (`App.vue`; the car page is the
   chrome — banners, the read-only notice and the paywall still show), the theme follows
   `?theme=` and `dsm-crm:theme` without being saved, the frame reports each route with
   `dsm-negotiator:location {path}`, and the cases tour skips its (?) step; (d) leaving the app
   (Stripe Checkout, `goToCrm`) opens a **new tab** (`leaveTo`). Only the CRM may frame the app:
   `staticwebapp.config.json` sends `frame-ancestors 'self' https://app.dentshopmanager.com` (no
   `X-Frame-Options`; the landing at `/` keeps `frame-ancestors 'none'`). The message names are a
   contract with the CRM's `src/data/negotiatorEmbed.ts` — change both together. **New navigation
   (a tab, a chat panel) belongs in the pages, not only in the top bar**, or it won't show inside the
   car page.

1. **Case** — `NewCaseModal` → `createCase`; the list (`CasesView`) and workspace load via `getCase`.
   **Car data** (owner 2026-11-03, "isn't pulling the claim number or insurance company from the
   garage"): picking a CRM customer — in New case or in the sidebar's Case details — fills the blank
   insurer, claim # and state from their car (`fillFromCar` in `utils/caseBody`, the search's
   `latestCar`) and links an unlinked case to that car. A case already linked to a car takes nothing
   from a suggested car that isn't its own, a car that belongs to another case is never used
   (`pickCustomerOnCase`), the vehicle is the suggested car's own (`carVehicle`), and the note under
   the picker names only what was really filled (`customerPickNote`) — a polite live region
   (`role="status"`, always on the page) so screen readers hear it, as is New case's car hint; the API itself fills a linked case's blank
   insurer / claim # / customer / vehicle / state from the car on every read. The sidebar's save
   sends only the fields the user changed (`editedFields`) over the server's current values, so a
   refresh held back while the form had edits is never wiped. A case also opens from the CRM car
   bar's "Send to TL portal" button via the hand-off (`/auth/handoff/start?redirect=/cases/:id`).
   The workspace re-reads the case after every save and status change, and only the newest
   read's case or error lands (the case read and the documents reload each take their own
   turns), so a slower earlier read never puts back the case as it was before a save, or the
   previous case; only the newest read clears the spinner. Opening another case first clears the
   previous one's case, documents, counsel banner, status error, drafting flag and busy status
   picker / Delete button, and a status change or delete still running for it lands nowhere (no
   error, and a finished delete doesn't send the user to the list, nor does one that finishes
   after they left the workspace) — unless the user is back on that same case (A → B → A): then
   a success still re-reads the case, or sends a deleted one to the list. The linked car's label (`CarLinkCard` → `getCar`) only lands
   while the case still links that car.
2. **Correspondence** — `TimelinePanel`: paste an adjuster email (`extractPaste` pre-fills
   sender, subject and date) or drop an `.eml` (`intakeEml`); the API saves it and returns its **tactic** and an
   AI read (`analysisSummary`), shown as `TacticBadge` + "AI read". Letters the shop sent are logged
   without analysis. Newest first.
   **Threads + rows** (owner 2026-12-04: "6+ emails … takes too long to scroll … a dropdown for each email",
   and the shop / customer letter "needs to be built into the email upload copy paste reply feature"): the
   Negotiation tab is one column. `utils/docket` files each letter under the insurer email it answers (the
   API's `replyToMessageId`; a letter with none, or an older API, stands alone) — threads newest first,
   replies oldest first. Every row is a button (`aria-expanded`) with direction, date, sender, subject, the
   tactic, a reply state ("No reply yet" / "Reply not sent" / "Replied", only when the API sends the field)
   and, closed, a one-line summary (`oneLine`: the AI read, else the text). Only the newest thread (and its
   newest letter) and anything that just arrived open by themselves; "Open all / Close all". Bodies stay in
   the page with `v-show`. Under each open email: "Reply to this email: Shop letter / Customer letter" opens
   `DraftPanel` there (`replyTo` fixed, `presetVoice`, `closable`; no "Replying to" picker); "Write a letter"
   above the rows opens one that answers no email in particular (it keeps the picker). Adding an email asks
   **Then write a reply**: Shop letter (default) / Customer letter (authorization tick required) / Not yet;
   the letter being written shows under its email.
   **PDF letters + several files at once** (owner 2026-12-07: an insurer mailed its letters as PDF attachments, "it
   doesn't let me upload them", "upload multiple files … to draft a response that takes them all into consideration"):
   the upload tab ("Upload .eml / PDF") takes several .eml and .pdf files (`multiple`); each goes in turn through
   `intakeEml` or `intakePdf` (API `POST …/intake-pdf`, the PDF's text read like an email and the PDF kept with the
   case's documents; a scan → 400 `pdf_no_text`), then ONE reply is written to the newest insurer letter of the batch
   (`runIntakes`; the draft reads every letter on the case). Files that fail are named and stay picked; the others are
   in. The sidebar's Uploads takes several files too. Needs the API's `intake-pdf` (deploy the API first).
3. **Questions before drafting** — `DraftPanel.generate()` (the box under an email, or "Write a letter") first calls `POST …/drafts/questions`
   (at most 3; `DraftQuestions` renders them, every one skippable), then `POST …/drafts` with the
   answers. 400/402/403/429 from the questions call is shown as the refusal; any other failure
   drafts without questions. No tone picker: the API picks the rung and returns it as a badge.
   **Which letter comes first** (owner 2026-12-02): nothing is picked until the owner picks "Shop letter"
   or "Customer letter" (step 1), and the button says "Write letter" (disabled) until then. Under it:
   Replying to, **Notes for this letter** (sent as `instructions`, grows, never cut, 20,000 limit —
   `utils/letterChoice`) and `AttachFiles` (≤ 5 case documents → `documentIds`, read by the API for
   that letter only; cleared after the letter is written).
   Customer-voice drafts require the authorization checkbox; litigation cases cannot draft.
   The buttons name the letter ("Generate shop letter" / "Write the customer-voice letter"), and
   the letter is written from the panel's fields as they are when the answers go in — a voice
   switched while the questions are open is the voice it's written in (Aaron, 2026-11-14).
   A case with no state says to set it in Case details (not "no citations for this state").
   Yes/no questions also offer "Not sure" (treated as skipped); an answer can be ticked true of every car (kept per shop, listed and removed under "Saved for every case"). The letter appears as it is written (`POST …/drafts/stream`, shown through `utils/draftPreview.ts`); the saved draft replaces it.
   **Feedback on a draft** (owner 2026-11-21: "after I read the letter I can tell it what it got
   wrong or didn't include"): every unsent draft on the timeline has a `DraftFeedback` box,
   "Something wrong or missing in this letter?". "Rewrite letter" calls
   `streamRevise` (`POST …/messages/{id}/revise/stream`, `{ feedback }`, up to 20,000 characters, never cut on paste):
   the assistant writes that same letter again with the owner's words applied, shown as it is
   written; the rewrite takes the draft's place (a new id) and carries "Rewritten from your
   feedback" with the API's `note` (what changed, and anything it could not do), kept only until
   the page reloads. One letter at a time: the box waits while any draft is being written, and a
   draft being rewritten can't be discarded or marked sent. A refusal shows under the box and
   keeps the words. No box when the plan ended (read-only) or the case is in litigation.
   **What the owner says is remembered** (owner 2026-11-22: "remember for later letters in the same
   cases, and I want my AI to learn from these"). The rewrite's answer carries `remembered`
   (`{ factId, text, everyLetter }`): what the API kept from the feedback on the case, so every
   later letter on it is written knowing it. The note on the rewritten draft lists them ("Saved
   for this case, so you don't have to say it again:"). One marked `everyLetter` (a wish about
   all the shop's letters, e.g. how to sign) gets a **Save for every case** button →
   `saveStandingPreference` (`POST …/standing-answers` `{ text }`); nothing becomes shop-wide
   without that click, because a sentence about one claim must never reach another customer's
   letter. `DraftPanel` lists both scopes with Remove: **Saved for this case** = the case's facts
   that are the owner's own words (`utils/savedForEveryCase.ts` `ownerSaid`: "Shop owner's answer
   — …" and "Shop owner's feedback — …"; `deleteFact` forgets one — this also made the pre-draft
   answers visible and removable for the first time) and **Saved for every case** = the shop's
   standing rows (an answer shows question + answer, a `Preference` one sentence).
   `savedForEveryCaseVersion` (a shared ref) tells the panel to reload that list after the button.
4. **No `[BLANKS]` in letters** (owner rule 2026-10-03). The API writes around missing facts and
   returns them as `missing`; `BlanksNotice` lists them (profile items link to CRM Settings).
   `placeholders.ts` / `<mark class="blank-mark">` exist only for older letters that still carry one.
4b. **Ask AI** (owner 2026-11-26: "a new tab in the negotiator where users can chat directly with
   the AI for advice and attach files, it also needs a file attachment in the re-write letter
   context window"). The workspace's third tab (`?tab=ask`, `AskAiPanel`) loads the case's
   conversation (`getChat`) the first time it is on screen and asks with `askAi` (`POST …/chat`,
   `{ message, documentIds? }`, up to 8,000 characters). The owner's words show as plain text;
   answers go through `letterToHtml`; a question's attached files are listed under it. Only the
   newest case's answer lands (a reply for a case left behind is dropped). Read-only shops read
   it and ask nothing. **Files**: `AttachFiles` picks up to 5 of the case's own documents
   (`utils/attachments`: PDFs, photos JPEG/PNG/GIF/WebP and text files the API can read; others
   show "can't be read") or uploads a new one into the case's documents. The same control sits in
   `DraftFeedback`, and `streamRevise` sends `documentIds` only when files were picked. The API
   reads the files server-side as untrusted data; nothing in a file is remembered.
5. **Documents** — the "Customer forwards" column puts the formal directive first (`utils/customerLetters`)
   and each letter has **Email to customer** (two clicks; `emailLetterToCustomer` →
   `POST …/cases/{id}/generated/{key}/email-customer`: the API composes and sends it with the subject
   and letter in one box to copy; 400 `customer_no_email`) — owner 2026-12-01.
   `getGeneratedDocs` (invoice breakdown + ready-made letters + `missing`),
   `downloadInvoicePdf`, case document upload/download/delete (`CaseSidebar` → Uploads).
   **The fact ledger has no UI of its own** (removed in fe3375f (2026-08-25, after the owner's
   2026-08-22 walkthrough)): facts read from insurer emails are fetched with `CaseDetail.facts`
   but not shown, and `addFact` has no caller. Only what the owner told the assistant (answers to
   its questions, feedback on a letter) is listed, under "Saved for this case" in `DraftPanel`
   (2026-11-22), where `deleteFact` removes it.
6. **Paywall / AI plan** — the router guard loads the entitlement once per shop; below the AI tier
   every signed-in page redirects to `/upgrade`. A mid-session 402 `ai_required` sets
   `aiPlanRequired` and `App.vue` re-reads the plan and opens the paywall (not for a read-only
   shop: its banner explains). Other 402s show the subscription banner. A failed plan lookup
   leaves pages open (the API's 402 is the real gate).
   Buying always calls `startCheckout` (`POST …/billing/checkout`): the API looks at the live
   Stripe subscription and answers with Checkout, the portal's confirm-upgrade, an in-place switch
   or "unchanged", and the paywall follows `url`. Never pick the portal in the client —
   `hasStripeCustomer` is not a subscription (comped and abandoned-Checkout shops have one; if a
   hint is ever needed, `hasLiveSubscription`). A 409 `charge_confirmation_required` must be
   confirmed and re-sent with `confirmCharge`. Only the owner changes the plan.
   **Trials:** the AI plan never has one. Since 2026-11-03 (owner) only Monthly offers the 7-day
   card trial — Annual is charged at once — but a shop can still be *trialing* Annual (started
   earlier, or a Monthly trial switched to Annual); the paywall's `trialing` copy ("adding it
   ends your <plan> trial today") covers both.
   **Read-only:** a lapsed AI shop with cases (`ent.readOnly`) reads everything but writes
   nothing. The case list has no New case / Shop rates / Restore, its empty state points at the
   renew banner and the cases tour skips the New case step. `CaseWorkspaceView` provides the flag
   (`utils/readOnly`); panels disable inputs, hide write actions and never save on leave.
   The empty case list has its own Recently deleted button (owner/manager) because the toolbar
   isn't shown there, so a shop whose every case is deleted can still reach them. A car keeps one
   live case, so a case whose car got a new case while it was deleted comes back unlinked; the list
   then says so in a live region ("Restored. Its car already has another case, so this one is no
   longer linked to that car." — `restoredNote` in `utils/caseBody`).
   **Demo-call price** (owner 2026-12-01): an open offer (`callOffer` on the billing GET) shows on `/upgrade` as
   the price, the per-month figure, the button and a "your call price, until …" line; the API applies it to the
   same `billing/checkout` call, and a 409 carrying `callPriceDollars` shows the API's own sentence (a paid plan
   pays the call price less its credit). No price lives here but the $3,000 list price.
7. **Fair-use caps** — 429 `ai_cap_daily` / `ai_cap_monthly` sets `aiCapNotice` (banner with reset
   time). The daily reset (`resetsAt`, midnight UTC) is always shown as a clock time in the viewer's
   zone (`dailyResetLabel`: "7:00 PM your time", "tomorrow at …"), never "midnight UTC" — the banner
   words the daily cap itself rather than showing an older API's UTC message; the monthly reset
   shows the UTC calendar day (the 1st). `CasesView` shows a monthly usage meter (`GET /api/shops/{id}/ai-usage`) to
   owner/manager/admin (`auth.canSeeUsage`); a failed read just hides it.

## Conventions

- **Help & support** (help (?) menu in the top bar, "Need help?" on `/login`): a `mailto:` to the
  support address with a blank "What happened:" section and a "Support details" block (name, email
  from `GET /api/auth/me`, role, shop name + id, plan, app, `VITE_RELEASE`, route **path only**,
  browser/OS, time + zone), or a copy of that block. Nothing is sent by the app; never add a
  password or query string. mailto stays ≤ 1,800 chars (user agent trimmed first).

- **Colours come from theme tokens in `src/style.css`** (`--bg`, `--panel`, `--text`, `--accent`,
  `--danger`, …). `:root` is the dark default; `:root[data-theme='light']` overrides; `utils/theme.ts`
  sets `data-theme` on `<html>` (stored as `dsm_neg_theme`). A print block forces the light palette.
  Never hard-code a colour in a component; derive tints with `color-mix(in srgb, var(--accent) N%, transparent)`.
  Check every UI change in **both** themes (a hard-coded dark navy nav and lilac badge made the
  welcome page unreadable in light mode).
- **Letters render through `utils/letterMarkdown`** (tiny Markdown: `**bold**`, `- `/`1. ` lists),
  which HTML-escapes everything first (inbound emails pass through it too) and builds the rich-text
  clipboard copy. Don't add a markdown library or `v-html` raw API text.
- **Money:** fees and invoices travel as decimal dollars (`usd()`), cent fields as integers
  (`centsToUsd()`); typed money is parsed strictly (`utils/amount`). The client never computes totals
  the API owns. The invoice card and the header's balance show the API's `InvoiceBreakdown` (storage
  billed through the shop's day, UTC for a shop with no state; the card refreshes when the local or
  UTC day turns over, and on each UTC hour while the server still bills an open range through an
  earlier day — `dayRefreshDue`). Its local preview shows only while an edit is unsaved, saving or
  awaiting its refresh (`utils/invoiceFigures`); a failed refresh falls back to the server's
  invoice. `CaseWorkspaceView` keeps only the newest documents reload's result or error.
- **In-app copy never says "playbook" or a state count** (identifiers like `hasPlaybook` are fine).
  Say "attorney-reviewed citations". The product name is "DSM Negotiator".
- Use `ApiError.code` for branching, not message text. New endpoints go in the matching `src/api/*.ts`
  with types in `types.ts`.

## Env vars (build-time, `import.meta.env`, declared in `env.d.ts`)

| Var | Purpose |
| --- | --- |
| `VITE_API_BASE` | API origin. Default `http://localhost:5080`. Deploy: repo secret. |
| `VITE_CRM_URL` | CRM origin. Default `http://localhost:5173` in dev, `https://app.dentshopmanager.com` in prod. Not set by the workflow. |
| `VITE_GA_MEASUREMENT_ID` | GA4 on the SPA's public route `/login` only (the static landing at `/` has no GA); off under GPC/opt-out. Repo variable. |
| `VITE_SENTRY_DSN` | Sentry for the signed-in app; no PII. Repo secret. |
| `VITE_RELEASE` | Sentry release tag; workflow falls back to the commit SHA. |

All analytics is dormant when unset. `vite.config.ts`'s `analyticsCsp` plugin adds GA/Sentry hosts
to the **built** `dist/staticwebapp.config.json` CSP only when those vars are set. Deploy also uses
the secret `AZURE_SWA_TOKEN`. Never commit values.

## Landing page

The public landing that ships is `public/welcome.html` at `/` (the cases list is `/cases`; `/pricing`
signed out goes to dentshopmanager.com/pricing). The old non-built `site/` Astro stub was deleted
(2026-10-29). A full Astro site, `build:site`/`build:all` (`scripts/merge-dist.mjs`) and moving the
Vue app under `/app/` exist only on the unmerged branch `feat/ai-paywall` (2026-09-20), which now
conflicts with that deletion if it is ever merged. **Today the app is served at the root in both
dev and production** (no Vite `base`, `createWebHistory()` with no base, hard-coded `/login` in
`client.ts`).

## Deploy

`.github/workflows/deploy-web.yml` ("Deploy Web") runs on **push to `main`** and `workflow_dispatch`.
Job `test`: Node 20, `npm ci`, `npm test`, `npm run build`. Job `deploy` (needs `test`) targets the
GitHub Environment **`dev`**, which has a required-reviewer approval gate, then
`Azure/static-web-apps-deploy@v1` builds with the env vars above and uploads `dist` to the Static Web App `dentshop-negotiator-dev`.
Approving that gate is a deploy: only on the owner's explicit "deploy".

## Testing / verification

`npm test` (Vitest, `*.test.ts` next to the code) and `npm run build` must pass before
committing. Security- and money-critical helpers (the letter renderer before `v-html`,
`safeRedirect`, `amount`, the Sentry scrubbers, PKCE) have suites; add a test with every fix to a
helper, store or view rule. For UI changes, also run the app against the local API, exercise the
flow, and check light + dark and a phone width. The draft quality rules (no blanks, citations) are
tested in the API's eval harness, not here.

## Gotchas

- `../dent_shop_api/clients/negotiation-web/` is a stale old copy of this app. Don't edit it.
- The CSP `connect-src` in `public/staticwebapp.config.json` lists the API host. If `VITE_API_BASE`
  moves off `dentshop-api-dev.azurewebsites.net` / `*.dentshopmanager.com`, update the CSP or every
  call fails in production only.
- Stale tabs: `main.ts` reloads once on a missing chunk, and `freshBuild.ts` compares the hashed entry
  script with the live `index.html` (every 10 min). Keep the entry script under `/assets/`.
- A 401 only logs out when a token was sent; `/api/auth/login` and `/handoff/exchange` 401s are
  wrong-credential answers.
- Always drain response bodies (see `request()`): an unread 204 shows up as `net::ERR_ABORTED`.

## Workflow

**GitHub Actions minutes are limited (the org hit 90% of its monthly minutes on 2026-12-04).**
Batch deploys: keep finished work on its branch and merge to `main` once or twice a day, several
branches together, unless it is an urgent fix for something broken live. Don't push a branch over
and over to "see if CI passes"; push when the work is done. Workflow rules that save minutes
(2026-12-04): every workflow has a concurrency group, so a newer push cancels an older run's tests
(a deploy that has started is never cancelled); a push that changes only root `*.md` files,
`docs/**` or `.github/**` starts no deploy (use "Run workflow" when a workflow change must deploy).

- Branch off `main`: `feat/…`, `fix/…`, `chore/…`, `docs/…`. `npm test` and `npm run build` pass before any push.
- Nothing is pushed to `main` or deployed (and the `dev` gate is never approved) without the owner's
  explicit "deploy" for that change. Pushing `main` starts a deploy.
- Merge and push `main` from a dedicated worktree
  (`git worktree add ../.dsm-worktrees/<name> origin/main`); the main checkout may hold another
  session's branch and WIP.
- Any change that alters structure, commands, env vars or deploy updates this CLAUDE.md in the same commit.
