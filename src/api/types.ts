export interface ShopSummary {
  shopId: string
  shopName: string
  role: string
}

export interface AuthResponse {
  token: string
  userId: string
  shopId: string
  displayName: string
  role: string
  emailVerified: boolean
  phoneVerified: boolean
  shops: ShopSummary[]
}

export type CaseStatus = 'Open' | 'Settled' | 'Litigation' | 'Closed'

export interface CaseListItem {
  id: string
  title: string
  status: CaseStatus
  insurerName: string | null
  insurerClaimNumber: string | null
  customerName: string | null
  state: string | null
  invoiceTotalCents: number
  messageCount: number
  updatedAt: string
  createdAt: string
  /** CRM links: the storm comes from the linked claim (null for a standalone case). */
  claimId: string | null
  stormId: string | null
  stormName: string | null
  /** Set only on rows from the "Recently deleted" list. */
  deletedAt: string | null
}

export interface UpsertCase {
  title: string
  insurerName?: string | null
  insurerClaimNumber?: string | null
  adjusterName?: string | null
  adjusterEmail?: string | null
  adjusterPhone?: string | null
  customerName?: string | null
  vehicleDescription?: string | null
  state?: string | null
  /** decimal dollars on the wire */
  invoiceTotal: number
  /** decimal dollars on the wire */
  storagePerDay: number
  notes?: string | null
  /** CRM customer link — set when picked from the customer search */
  customerId?: string | null
  /** TL-invoice fee override, decimal dollars; null = shop default */
  adminFee?: number | null
  /** TL-invoice fee override, decimal dollars; null = shop default */
  lotFee?: number | null
  /** TL-invoice tax override, percent; null = shop default */
  salesTaxPercent?: number | null
  /** first day of storage accrual (yyyy-mm-dd); null = storage not computed */
  storageStartDate?: string | null
  /** last day of storage accrual; null = still accruing through today */
  storageEndDate?: string | null
  /** R&I charge, decimal dollars. Left out = keep; 0 = no R&I line */
  rAndI?: number | null
  /** note printed with the R&I line. Left out = keep; '' clears */
  rAndINote?: string | null
  /** day the customer signed the repair authorization (yyyy-mm-dd). Left out = keep; '' clears */
  authorizationSignedOn?: string | null
}

export type MessageKind = 'Inbound' | 'Draft' | 'Sent'
export type DraftTone = 'Cooperative' | 'Firm' | 'Escalation'
export type DraftVoice = 'Shop' | 'Customer'
export type Tactic =
  | 'None'
  | 'InfoRequest'
  | 'RedundantRequest'
  | 'Stall'
  | 'Lowball'
  | 'LiabilityShift'
  | 'Denial'
  | 'Harassment'
  | 'Other'

export interface NegMessage {
  id: string
  kind: MessageKind
  tone: DraftTone | null
  voice: DraftVoice | null
  customerAuthorized: boolean
  fromName: string | null
  fromEmail: string | null
  tactic: Tactic
  subject: string
  body: string
  analysisSummary: string | null
  occurredAt: string | null
  createdAt: string
  /** The insurer email this letter answers (null = none). Absent from an older API. */
  replyToMessageId?: string | null
}

export interface Fact {
  id: string
  factDate: string
  assertion: string
  sourceMessageId: string | null
  documentId: string | null
  createdAt: string
}

export interface NegDocument {
  id: string
  fileName: string
  contentType: string
  sizeBytes: number
  label: string | null
  createdAt: string
}

export interface CaseDetail {
  case: CaseListItem
  adjusterName: string | null
  adjusterEmail: string | null
  adjusterPhone: string | null
  vehicleDescription: string | null
  storagePerDayCents: number
  notes: string | null
  claimId: string | null
  messages: NegMessage[]
  facts: Fact[]
  documents: NegDocument[]
  /** false = no verified citations for this state yet; drafts cite no statutes */
  hasPlaybook: boolean
  /** this state's citations were checked against the official text; no attorney has signed off yet */
  playbookPendingReview?: boolean
  /** linked CRM customer — context syncs live from the CRM record when set */
  customerId: string | null
  /** TL-invoice fee override, decimal dollars; null = shop default */
  adminFee: number | null
  lotFee: number | null
  salesTaxPercent: number | null
  storageStartDate: string | null
  storageEndDate: string | null
  /** R&I charge, decimal dollars; null = none (older API: absent) */
  rAndI?: number | null
  rAndINote?: string | null
  /** day the repair authorization was signed; null = not set */
  authorizationSignedOn?: string | null
}

export interface ShopProfile {
  id: string
  name: string
  phone: string | null
  email: string | null
  address: string | null
  mailingAddress: string | null
  taxId: string | null
  contactName: string | null
  contactPhone: string | null
  /** decimal dollars — the shop's standard daily storage rate, 0 = unset */
  defaultStoragePerDay: number
  /** decimal dollars — TL-invoice defaults, 0 = unset */
  adminFee: number
  lotFee: number
  /** percent, 0 = no tax */
  salesTaxPercent: number
}

/** One generated boilerplate letter — deterministic fill-in, no AI. */
export interface GeneratedDoc {
  key: string
  title: string
  voice: DraftVoice
  scenario: string
  subject: string
  body: string
}

/** The computed Total Loss invoice (decimal dollars). */
export interface InvoiceBreakdown {
  adminFee: number
  lotFee: number
  storageStart: string | null
  storageEnd: string | null
  storageDays: number
  storagePerDay: number
  storageTotal: number
  taxPercent: number
  tax: number
  subtotal: number
  total: number
  /** R&I line, decimal dollars (0 = none; older API: absent) */
  rAndI?: number
  rAndINote?: string | null
}

export interface GeneratedDocs {
  invoice: InvoiceBreakdown
  documents: GeneratedDoc[]
  /** Details the letters were written around (no blanks are left in them). Missing on an older API. */
  missing?: MissingLetterDetail[]
}

export interface MissingLetterDetail {
  label: string
  /** set once in the shop's Settings; otherwise it belongs on the case */
  inShopProfile: boolean
}

/** A case document named on an Ask AI question. */
export interface AttachedFile {
  documentId: string
  fileName: string
}

export interface ChatMessage {
  id: string
  role: 'User' | 'Assistant'
  content: string
  createdAt: string
  /** the case documents attached to a question (empty on answers; absent from an older API) */
  attachments?: AttachedFile[] | null
}

export interface DraftRequest {
  /** omit for auto — the assistant picks the tier from the case's escalation ladder */
  tone?: DraftTone
  voice: DraftVoice
  customerAuthorized: boolean
  replyToMessageId?: string | null
  /** the owner's notes for this letter (≤ 20,000 characters) */
  instructions?: string | null
  /** case documents the assistant reads with the letter (at most 5) */
  documentIds?: string[]
  /** answers to the pre-draft questions; a null/blank answer = skipped */
  answers?: DraftAnswer[]
}

export type DraftQuestionKind = 'YesNo' | 'Date' | 'Text'

/** A fact the letter needs that the case doesn't have — asked before drafting (at most 3). */
export interface DraftQuestion {
  question: string
  /** one line: what the answer lets the letter do */
  why: string
  kind: DraftQuestionKind
}

export interface DraftAnswer {
  question: string
  kind: DraftQuestionKind
  /** 'Yes' / 'No' / 'Not sure', YYYY-MM-DD, or free text; null = skipped */
  answer: string | null
  /** true of every vehicle at the shop: kept for the shop and never asked again */
  always?: boolean
}

/** Something the shop saved for every case. `Answer`: an answer the owner marked as true of
 *  every vehicle (a question and its answer). `Preference`: how the owner wants every letter
 *  written — the sentence is in `question` and `answer` is empty. An older API sends no kind. */
export interface StandingAnswer {
  id: string
  question: string
  answer: string
  createdAt: string
  kind?: 'Answer' | 'Preference'
}

/** One thing kept from the owner's feedback for later letters on the case. `factId` is its entry
 *  in the case's saved list (deleteFact forgets it). `everyLetter`: it is about all the shop's
 *  letters, so the owner is offered to keep it for every case too. */
export interface RememberedNote {
  factId: string | null
  text: string
  everyLetter: boolean
}

export interface DraftResult {
  draft: NegMessage
  recommendsCounsel: boolean
  /** Only on a rewrite from the owner's feedback: what the assistant changed, and anything it
   *  could not do, in a sentence or two. */
  note?: string | null
  /** Only on a rewrite: what was kept from the feedback for later letters (an older API sends none). */
  remembered?: RememberedNote[] | null
}

export interface CustomerSearchResult {
  id: string
  fullName: string
  phone: string | null
  email: string | null
  vehicleLabel: string | null
  /** The customer's newest car in the garage — a new case takes its insurer and claim number
   *  and links to it. Absent on an older API. */
  latestCar?: CustomerCar | null
}

export interface CustomerCar {
  claimId: string
  roNumber: number
  insurerName: string | null
  claimNumber: string | null
  /** Two-letter state of the car's storm. */
  state: string | null
  /** The car already has a case (a car keeps one), so a new case won't link to it. */
  hasCase: boolean
  /** This car's own vehicle ("2023 Honda Accord"). Absent on an older API. */
  vehicleLabel?: string | null
}

export interface PasteExtraction {
  fromName: string | null
  fromEmail: string | null
  subject: string | null
  sentAt: string | null
  body: string
  isForward: boolean
  isThread: boolean
  /** only when explicitly written in the email — never guessed */
  claimNumber: string | null
  /** the email gave a calendar day but no time: sentAt is that day's noon, zone-less */
  sentDateOnly?: boolean
}

/** Which way a piece of correspondence went. Omitted = decided from the sender. */
export type IntakeKind = 'Inbound' | 'Sent'

export interface IntakeRequest {
  subject: string
  body: string
  fromName?: string | null
  fromEmail?: string | null
  occurredAt?: string | null
  /** fills the case's claim number when the case doesn't have one yet */
  claimNumber?: string | null
  /** 'Sent' logs a letter the shop sent (no AI read, no reply draft) */
  kind?: IntakeKind | null
}

// ---------- billing / entitlement (same contract the CRM web uses) ----------

export type PlanTier = 'Free' | 'Monthly' | 'Annual' | 'Ai'

export interface Entitlement {
  plan: string
  /** `Free` = never subscribed (every new shop starts here, card-less). */
  status: 'Trialing' | 'Active' | 'PastDue' | 'Canceled' | 'Free' | string
  entitled: boolean
  trialEndsAt: string | null
  currentPeriodEnd: string | null
  cancelAtPeriodEnd: boolean
  daysLeft: number | null
  /** Effective feature tier; missing on an older API. A card trial runs at its plan's tier.
   *  New trials are Monthly only (owner 2026-11-03: Annual is charged at once), but a shop
   *  can still be trialing Annual — a trial started before that, or a Monthly trial switched
   *  to Annual. The AI plan is bought outright and never has a trial. */
  tier?: PlanTier
}

export interface BillingState {
  billingEnabled: boolean
  entitlement: Entitlement
  /** The shop has a Stripe customer, so the portal opens (card, invoices). NOT proof of a
   *  subscription: a comped shop or an abandoned Checkout has one too. Never route a
   *  purchase on it — `POST …/billing/checkout` picks Checkout or the portal itself. */
  hasStripeCustomer: boolean
  /** A Stripe subscription that isn't canceled — a card trial or a paid plan. Missing on an
   *  older API. */
  hasLiveSubscription?: boolean
  /** The shop had DSM Negotiator cases: after the AI plan ends they stay readable. */
  hadAiPlan?: boolean
  /** A demo-call price on offer (owner 2026-12-01): until `expiresAt` the API sells DSM
   *  Negotiator to the owner at `dollars` a year, locked for life. Null / missing = none. */
  callOffer?: { id: string; dollars: number; expiresAt: string; route: 'checkout' | 'change' } | null
}

export interface MemberSummary {
  id: string
  userId: string
  displayName: string
  role: string
}

/** One fair-use window of the shop's AI allowance (GET /ai-usage). No money on purpose —
 *  shops never see dollar figures for AI use; percentUsed is still the tighter of cost% and
 *  calls%, so the bar stays honest. */
export interface AiUsageWindow {
  calls: number
  capCalls: number
  percentUsed: number
  resetsAt: string
  exceeded: boolean
}

export interface AiUsageFeature {
  feature: string
  calls: number
}

export interface AiUsageSummary {
  today: AiUsageWindow
  month: AiUsageWindow
  byFeatureThisMonth: AiUsageFeature[]
}
