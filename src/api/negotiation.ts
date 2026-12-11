import { api, ApiError } from './client'
import type {
  CaseDetail,
  ChatMessage,
  CaseListItem,
  CaseStatus,
  DraftQuestion,
  DraftRequest,
  DraftResult,
  StandingAnswer,
  Fact,
  GeneratedDocs,
  IntakeKind,
  IntakeRequest,
  NegDocument,
  NegMessage,
  PasteExtraction,
  UpsertCase,
} from './types'

function base(shopId: string): string {
  return `/api/shops/${shopId}/negotiation`
}

export function listCases(shopId: string): Promise<CaseListItem[]> {
  return api.get<CaseListItem[]>(`${base(shopId)}/cases`)
}

/** Cases deleted in the last 30 days (owner/manager) — restorable. */
export function listDeletedCases(shopId: string): Promise<CaseListItem[]> {
  return api.get<CaseListItem[]>(`${base(shopId)}/cases?deleted=true`)
}

/** Soft delete: gone everywhere at once, restorable for 30 days, then purged with its files. */
export function deleteCase(shopId: string, caseId: string): Promise<void> {
  return api.del<void>(`${base(shopId)}/cases/${caseId}`)
}

export function restoreCase(shopId: string, caseId: string): Promise<CaseListItem> {
  return api.post<CaseListItem>(`${base(shopId)}/cases/${caseId}/restore`, {})
}

export function createCase(shopId: string, body: UpsertCase): Promise<CaseListItem> {
  return api.post<CaseListItem>(`${base(shopId)}/cases`, body)
}

export function getCase(shopId: string, caseId: string): Promise<CaseDetail> {
  return api.get<CaseDetail>(`${base(shopId)}/cases/${caseId}`)
}

export function updateCase(
  shopId: string,
  caseId: string,
  body: UpsertCase,
  opts?: { keepalive?: boolean },
): Promise<void> {
  return api.put<void>(`${base(shopId)}/cases/${caseId}`, body, opts)
}

/** A car in the CRM garage, for the "Linked car" picker. */
export interface CarOption {
  id: string
  roNumber: number
  customer: string
  vehicle: string
  status: string
}

/** The shop's cars (the CRM's own list, the same records the Garage shows). The whole
 *  garage: load it only for the "Linked car" picker, never just to label one car. */
export function listCars(shopId: string): Promise<CarOption[]> {
  return api.get<CarOption[]>(`/api/shops/${shopId}/claims`)
}

/** The car a case is linked to — the fields the "Linked car" card shows from the CRM's
 *  single-car read (`ClaimDetailDto`). Archived cars come back too. */
export interface LinkedCar {
  id: string
  roNumber: number
  customerName: string
  vehicle: string
  status: string
  /** set when the owner archived the car (off the Garage; still this case's car) */
  archivedAt: string | null
}

export function getCar(shopId: string, claimId: string): Promise<LinkedCar> {
  return api.get<LinkedCar>(`/api/shops/${shopId}/claims/${claimId}`)
}

/** Link the case to a car (null unlinks). A car keeps one case: 409 car_has_case. The car's
 *  Letters tab then shows this case's letters to everyone on the car, sales reps included. */
export function linkCaseToCar(shopId: string, caseId: string, claimId: string | null): Promise<void> {
  return api.put<void>(`/api/shops/${shopId}/negotiation/cases/${caseId}/claim`, { claimId })
}

export function setCaseStatus(shopId: string, caseId: string, status: CaseStatus): Promise<void> {
  return api.post<void>(`${base(shopId)}/cases/${caseId}/status`, { status })
}

export function extractPaste(shopId: string, text: string): Promise<PasteExtraction> {
  return api.post<PasteExtraction>(`${base(shopId)}/intake/extract`, { text })
}

export function intakeMessage(
  shopId: string,
  caseId: string,
  body: IntakeRequest,
): Promise<NegMessage> {
  return api.post<NegMessage>(`${base(shopId)}/cases/${caseId}/intake`, body)
}

/** `kind`: omit = decide from the sender (mail from the shop's own address is logged as a
 *  letter the shop sent); 'Sent' = log a letter the shop sent; 'Inbound' = received. */
export function intakeEml(
  shopId: string,
  caseId: string,
  file: File,
  kind?: IntakeKind,
): Promise<NegMessage> {
  const form = new FormData()
  form.append('file', file)
  if (kind) form.append('kind', kind)
  return api.postForm<NegMessage>(`${base(shopId)}/cases/${caseId}/intake-eml`, form)
}

/** An insurer letter that came as a PDF: its text is read and logged like an email (analyzed when
 *  received); the PDF is kept with the case's documents. A scan with no text → 400 `pdf_no_text`. */
export function intakePdf(
  shopId: string,
  caseId: string,
  file: File,
  kind?: IntakeKind,
): Promise<NegMessage> {
  const form = new FormData()
  form.append('file', file)
  if (kind) form.append('kind', kind)
  return api.postForm<NegMessage>(`${base(shopId)}/cases/${caseId}/intake-pdf`, form)
}

/** Remove a timeline entry (received email, sent letter or draft) — audited server-side. */
export function deleteMessage(shopId: string, caseId: string, messageId: string): Promise<void> {
  return api.del(`${base(shopId)}/cases/${caseId}/messages/${messageId}`)
}

/** Re-file an email as received from the insurer or sent by the shop. */
export function setMessageKind(
  shopId: string,
  caseId: string,
  messageId: string,
  kind: 'Inbound' | 'Sent',
): Promise<NegMessage> {
  return api.post<NegMessage>(`${base(shopId)}/cases/${caseId}/messages/${messageId}/kind`, { kind })
}

export function createDraft(
  shopId: string,
  caseId: string,
  body: DraftRequest,
): Promise<DraftResult> {
  return api.post<DraftResult>(`${base(shopId)}/cases/${caseId}/drafts`, body)
}

/** {@link createDraft} that reports the letter's text as it is written. */
export async function streamDraft(
  shopId: string,
  caseId: string,
  body: DraftRequest,
  onText: (text: string) => void,
): Promise<DraftResult> {
  try {
    return await api.postStream<DraftResult>(`${base(shopId)}/cases/${caseId}/drafts/stream`, body, onText)
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return createDraft(shopId, caseId, body) // an older API
    throw e
  }
}

/** The owner read a draft and says what it got wrong or left out: the assistant writes that
 *  letter again with it fixed (same voice, same email answered), reporting the text as it is
 *  written. The rewritten draft takes the old one's place, so `draft.id` is new; `note` says
 *  what changed. */
export function streamRevise(
  shopId: string,
  caseId: string,
  messageId: string,
  feedback: string,
  onText: (text: string) => void,
  documentIds: string[] = [],
): Promise<DraftResult> {
  return api.postStream<DraftResult>(
    `${base(shopId)}/cases/${caseId}/messages/${messageId}/revise/stream`,
    documentIds.length ? { feedback, documentIds } : { feedback },
    onText,
  )
}

/** Ask AI: the case's conversation with the assistant, oldest first. */
export function getChat(shopId: string, caseId: string): Promise<ChatMessage[]> {
  return api.get<ChatMessage[]>(`${base(shopId)}/cases/${caseId}/chat`)
}

/** Ask the assistant for advice on the case. `documentIds` are case documents (upload them
 *  first) it reads with this question; the answer comes back saved. */
export function askAi(
  shopId: string,
  caseId: string,
  message: string,
  documentIds: string[] = [],
): Promise<ChatMessage> {
  return api.post<ChatMessage>(
    `${base(shopId)}/cases/${caseId}/chat`,
    documentIds.length ? { message, documentIds } : { message },
  )
}

export function getStandingAnswers(shopId: string): Promise<StandingAnswer[]> {
  return api.get<StandingAnswer[]>(`${base(shopId)}/standing-answers`)
}

export function deleteStandingAnswer(shopId: string, id: string): Promise<void> {
  return api.del(`${base(shopId)}/standing-answers/${id}`)
}

/** Keep a wish about the shop's letters for EVERY case ("Sign as …"). Offered after a rewrite
 *  when part of the owner's feedback was about all their letters; nothing becomes shop-wide
 *  without this call. Saving the same sentence again returns the one already kept. */
export function saveStandingPreference(shopId: string, text: string): Promise<StandingAnswer> {
  return api.post<StandingAnswer>(`${base(shopId)}/standing-answers`, { text })
}

/** Step one of drafting: up to 3 questions about facts the letter needs (empty = draft now).
 *  Same body as createDraft; the answers then ride on createDraft. */
export async function getDraftQuestions(
  shopId: string,
  caseId: string,
  body: DraftRequest,
): Promise<DraftQuestion[]> {
  const res = await api.post<{ questions: DraftQuestion[] }>(
    `${base(shopId)}/cases/${caseId}/drafts/questions`,
    body,
  )
  return res.questions ?? []
}

export function getGeneratedDocs(shopId: string, caseId: string): Promise<GeneratedDocs> {
  return api.get<GeneratedDocs>(`${base(shopId)}/cases/${caseId}/generated`)
}

/** Email one of the case's "Customer forwards" letters to the customer (the API composes it from
 *  the case; replies go to the shop). 400 `customer_no_email` when the customer has none. */
export function emailLetterToCustomer(
  shopId: string,
  caseId: string,
  key: string,
): Promise<{ to: string; sentAt: string }> {
  return api.post<{ to: string; sentAt: string }>(
    `${base(shopId)}/cases/${caseId}/generated/${encodeURIComponent(key)}/email-customer`,
  )
}

export async function downloadInvoicePdf(
  shopId: string,
  caseId: string,
  customerName: string | null,
): Promise<void> {
  const { blob, filename } = await api.download(`${base(shopId)}/cases/${caseId}/generated/invoice.pdf`)
  // Prefer the server's name (Content-Disposition); fall back to the same rule locally.
  const name = customerName?.replace(/\s+/g, ' ').trim()
  saveBlob(blob, filename ?? (name ? `TL ${name}.pdf` : 'total-loss-invoice.pdf'))
}

export function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export function markSent(shopId: string, caseId: string, messageId: string): Promise<NegMessage> {
  return api.post<NegMessage>(`${base(shopId)}/cases/${caseId}/messages/${messageId}/mark-sent`)
}

export function addFact(
  shopId: string,
  caseId: string,
  body: { factDate: string; assertion: string; documentId?: string | null },
): Promise<Fact> {
  return api.post<Fact>(`${base(shopId)}/cases/${caseId}/facts`, body)
}

export function deleteFact(shopId: string, caseId: string, factId: string): Promise<void> {
  return api.del(`${base(shopId)}/cases/${caseId}/facts/${factId}`)
}

export function uploadDocument(
  shopId: string,
  caseId: string,
  file: File,
  label?: string,
): Promise<NegDocument> {
  const form = new FormData()
  form.append('file', file)
  if (label) form.append('label', label)
  return api.postForm<NegDocument>(`${base(shopId)}/cases/${caseId}/documents`, form)
}

export async function downloadDocument(
  shopId: string,
  caseId: string,
  doc: NegDocument,
): Promise<void> {
  const { blob } = await api.download(`${base(shopId)}/cases/${caseId}/documents/${doc.id}`)
  saveBlob(blob, doc.fileName)
}

export function deleteDocument(shopId: string, caseId: string, documentId: string): Promise<void> {
  return api.del(`${base(shopId)}/cases/${caseId}/documents/${documentId}`)
}

/* ---------- the customer's Direction to Pay (DTP) ----------
   The signed DTP lives on the linked CRM car as a file with docType `SignedDtp` (the car's
   paperwork checklist reads the same thing: the newest copy is the car's). Insurers ask for it
   on nearly every total loss, so the case header offers it. These are the CRM's own car-file
   and document endpoints; the API decides who may read them. */

/** One file on a CRM car (the API's `FileDto`, the fields used here). */
export interface CarFile {
  id: string
  fileName: string
  contentType: string
  docType: string
  createdAt: string
}

/** The car's signed DTP — the newest `SignedDtp` file — or null when none was uploaded. */
export async function findSignedDtp(shopId: string, claimId: string): Promise<CarFile | null> {
  const files = await api.get<CarFile[]>(`/api/shops/${shopId}/claims/${claimId}/files`)
  return newestSignedDtp(files)
}

/** Pure: the newest `SignedDtp` among a car's files. */
export function newestSignedDtp(files: CarFile[]): CarFile | null {
  let best: CarFile | null = null
  for (const f of files) {
    if (f.docType !== 'SignedDtp') continue
    if (!best || f.createdAt > best.createdAt) best = f
  }
  return best
}

/** "DTP Jane Doe.pdf" — the customer's name and the stored file's own extension. */
export function dtpFileName(file: Pick<CarFile, 'fileName'>, customerName: string | null): string {
  const ext = /\.[A-Za-z0-9]{1,5}$/.exec(file.fileName)?.[0] ?? ''
  const name = customerName?.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()
  return name ? `DTP ${name}${ext}` : file.fileName
}

export async function downloadSignedDtp(
  shopId: string,
  claimId: string,
  file: CarFile,
  customerName: string | null,
): Promise<void> {
  const { blob } = await api.download(`/api/shops/${shopId}/claims/${claimId}/files/${file.id}`)
  saveBlob(blob, dtpFileName(file, customerName))
}

/** Upload the customer's signed DTP to the car (filed with the car's intake paperwork). */
export function uploadSignedDtp(shopId: string, claimId: string, file: File): Promise<CarFile> {
  const form = new FormData()
  form.append('file', file)
  form.append('docType', 'SignedDtp')
  return api.postForm<CarFile>(`/api/shops/${shopId}/claims/${claimId}/files`, form)
}

/** The blank DTP for the customer to sign, filled in from the car (the CRM's own PDF). */
export async function downloadBlankDtp(shopId: string, claimId: string, customerName: string | null): Promise<void> {
  const { blob, filename } = await api.download(`/api/shops/${shopId}/claims/${claimId}/documents/dtp.pdf`)
  const name = customerName?.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()
  saveBlob(blob, filename ?? (name ? `DTP to sign ${name}.pdf` : 'direction-to-pay.pdf'))
}
