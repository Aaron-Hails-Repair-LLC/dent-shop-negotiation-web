<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { copyLetter, letterToHtml } from '@/utils/letterMarkdown'
import { draftPreview } from '@/utils/draftPreview'
import type { Directive } from 'vue'
import {
  Copy, Check, Send, Inbox, Sparkles, MailPlus, Wand2, Trash2, ArrowUpRight, ArrowDownLeft,
  ChevronRight, PenLine, Reply, ChevronsDownUp, ChevronsUpDown,
} from 'lucide-vue-next'
import {
  streamDraft,
  streamRevise,
  getDraftQuestions,
  deleteMessage,
  extractPaste,
  intakeEml,
  intakePdf,
  intakeMessage,
  markSent,
  saveStandingPreference,
  setMessageKind,
} from '@/api/negotiation'
import { ApiError } from '@/api/client'
import type { CaseDetail, DraftAnswer, DraftQuestion, DraftRequest, DraftVoice, NegMessage, RememberedNote } from '@/api/types'
import { buildThreads, docketRows, oneLine, replyState, type DocketThread } from '@/utils/docket'
import { isSavedForEveryCase, noteSavedForEveryCase, savedForEveryCaseVersion } from '@/utils/savedForEveryCase'
import { formatDateTime } from '@/utils/format'
import { useAuthStore } from '@/stores/auth'
import TacticBadge from '@/components/TacticBadge.vue'
import BlanksNotice from '@/components/BlanksNotice.vue'
import DateField from '@/components/DateField.vue'
import DraftQuestions from '@/components/DraftQuestions.vue'
import DraftFeedback from '@/components/DraftFeedback.vue'
import DraftPanel from '@/components/DraftPanel.vue'
import AttachFiles from '@/components/AttachFiles.vue'
import { findBlanks } from '@/utils/placeholders'
import { readEmlPreview, type EmlPreview } from '@/utils/emlHeaders'
import { looksLikeEmlName, looksLikePdfName, tooLargeMessage, type PickedFile } from '@/utils/uploads'
import { useCaseReadOnly } from '@/utils/readOnly'

const props = defineProps<{
  detail: CaseDetail
  /** true while DraftPanel has a draft in flight — shows the skeleton card here too */
  externalDrafting?: boolean
}>()
const emit = defineEmits<{ refresh: []; counsel: [] }>()

const auth = useAuthStore()
const shopId = computed(() => auth.shopId as string)
const caseId = computed(() => props.detail.case.id)
/** The shop's plan ended: the record reads and copies; intake and every per-entry change
 *  (mark sent, re-file, remove) are hidden. */
const readOnly = useCaseReadOnly()

// Newest first: the latest email/draft is what the owner acts on, so it sits at the top
// right under the intake box — no scrolling to the bottom to find out what just happened.
const sorted = computed(() =>
  [...props.detail.messages].sort((a, b) => {
    const ta = a.occurredAt ?? a.createdAt
    const tb = b.occurredAt ?? b.createdAt
    return tb.localeCompare(ta)
  }),
)

/* ---------- the docket ----------
   One strict chronological record: №1 is the oldest entry, the top of the page is now.
   The numbers give the sequence a name — "their №4 letter", "our №3 reply" — the way a
   court docket numbers filings. */
const docketNo = computed(() => {
  const map = new Map<string, number>()
  const n = sorted.value.length
  sorted.value.forEach((m, i) => map.set(m.id, n - i))
  return map
})
/* ---------- threads + open rows ----------
   Each insurer email heads a thread with the letters written in reply to it. Every row opens
   and closes on its own; closed, it shows one line. The newest thread is open (and its newest
   letter), as is anything that just arrived; the rest wait closed until clicked. */
const threads = computed(() => buildThreads(props.detail.messages))
const rows = computed(() => docketRows(threads.value))
const threadById = computed(() => new Map(threads.value.map((t) => [t.head.id, t])))
const threadIdOf = computed(() => new Map(rows.value.map((r) => [r.m.id, r.threadId])))
function threadOf(id: string): DocketThread | undefined {
  return threadById.value.get(id)
}
function threadState(id: string) {
  const t = threadOf(id)
  return t ? replyState(t) : null
}
function summaryOf(m: NegMessage): string {
  return oneLine(m)
}
const openOverride = ref<Map<string, boolean>>(new Map())
const defaultOpen = computed(() => {
  const first = threads.value[0]
  const ids = new Set<string>()
  if (first) {
    ids.add(first.head.id)
    const lastReply = first.replies[first.replies.length - 1]
    if (lastReply) ids.add(lastReply.id)
  }
  return ids
})
function isOpen(id: string): boolean {
  return openOverride.value.get(id) ?? defaultOpen.value.has(id)
}
function setOpen(ids: string[], open: boolean) {
  const next = new Map(openOverride.value)
  for (const id of ids) next.set(id, open)
  openOverride.value = next
}
function toggle(id: string) {
  setOpen([id], !isOpen(id))
}
/** Opens a message and the thread it sits in. */
function reveal(id: string) {
  const thread = threadIdOf.value.get(id)
  setOpen(thread && thread !== id ? [thread, id] : [id], true)
}
const allOpen = computed(() => rows.value.every((r) => isOpen(r.m.id)))
function setAll(open: boolean) {
  setOpen(
    rows.value.map((r) => r.m.id),
    open,
  )
}

// The newest entry, when it's an unsent draft, is the one thing to act on.
const latestDraftId = computed(() =>
  sorted.value[0]?.kind === 'Draft' ? sorted.value[0].id : null,
)

function dirLabel(m: NegMessage): string {
  if (m.kind === 'Inbound') return '↓ Received'
  if (m.kind === 'Sent') return '↑ Sent'
  return '✦ AI draft'
}

function whenLine(m: NegMessage): string {
  const when = formatDateTime(m.occurredAt ?? m.createdAt)
  if (m.kind === 'Inbound') return `${when} · from ${fromLine(m)}`
  if (m.kind === 'Sent') {
    const to = props.detail.case.insurerName
    return to ? `${when} · to ${to}` : when
  }
  return `generated ${when} · not sent yet`
}

/* ---------- new-message highlight ---------- */
// Diff message ids across refreshes: whatever just arrived gets a highlight pulse and is
// scrolled into view, so a refresh never silently rearranges the page under the user.
const knownIds = ref<Set<string> | null>(null)
const newIds = ref<Set<string>>(new Set())
let knownCase: string | null = null

watch(
  () => props.detail.messages,
  async (msgs) => {
    // First load, or another case opened in the same workspace: nothing here is "new".
    if (knownIds.value === null || knownCase !== props.detail.case.id) {
      knownCase = props.detail.case.id
      knownIds.value = new Set(msgs.map((m) => m.id))
      return
    }
    const fresh = msgs.filter((m) => !knownIds.value!.has(m.id))
    if (fresh.length === 0) return
    for (const m of fresh) knownIds.value.add(m.id)
    newIds.value = new Set(fresh.map((m) => m.id))
    await nextTick()
    for (const m of fresh) reveal(m.id)
    await nextTick()
    document
      .getElementById(`msg-${fresh[0].id}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    setTimeout(() => (newIds.value = new Set()), 2600)
  },
  { immediate: true },
)

/* ---------- autogrow textareas ---------- */
// The email boxes grow with their content — the page scrolls, the textarea never does,
// so the owner can read the whole email while entering it.
function grow(el: HTMLTextAreaElement) {
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight + 2}px`
}
const vAutogrow: Directive<HTMLTextAreaElement> = {
  mounted(el) {
    el.style.overflowY = 'hidden'
    grow(el)
    el.addEventListener('input', () => grow(el))
  },
  updated(el) {
    // catches programmatic fills (extraction writing into v-model)
    grow(el)
  },
}

/* ---------- intake ---------- */

const showIntake = ref(false)
const intakeTab = ref<'paste' | 'eml'>('paste')
const inRaw = ref('')
const inSubject = ref('')
const inBody = ref('')
const inFromName = ref('')
const inFromEmail = ref('')
const inOccurredAt = ref('')
const inClaimNumber = ref('')
/** "This is a letter I sent": logged as Sent — no AI read of it, no reply drafted. */
const inSent = ref(false)
/** Which letter to write in reply once the email is in (owner 2026-12-04: the shop and customer
 *  letters belong in the paste / upload flow, not in a column of their own). */
const inReply = ref<DraftVoice | 'none'>('Shop')
const inCustomerOk = ref(false)
/** Context for the reply and the files it should read (owner 2026-12-11: the manual upload never asked for either). */
const inContext = ref('')
const inFiles = ref<string[]>([])
watch(inReply, (v) => {
  if (v !== 'Customer') inCustomerOk.value = false
})
const replyBlocked = computed(() => !inSent.value && inReply.value === 'Customer' && !inCustomerOk.value)
const submitLabel = computed(() => {
  if (inSent.value) return null
  if (inReply.value === 'none') return 'Add email'
  return inReply.value === 'Customer' ? 'Add & write customer letter' : 'Add & write shop letter'
})
const emlInput = ref<HTMLInputElement | null>(null)
const intakeBusy = ref(false)
const intakeError = ref<string | null>(null)

/* Smart paste: one box, AI fills the fields, owner confirms. The fields stay editable —
   extraction pre-fills, it never decides. */
const extractBusy = ref(false)
const fieldsVisible = ref(false)
const extractNote = ref<string | null>(null)

async function runExtraction() {
  const text = inRaw.value.trim()
  if (!text) return
  extractBusy.value = true
  intakeError.value = null
  extractNote.value = null
  try {
    const e = await extractPaste(shopId.value, text)
    inFromName.value = e.fromName ?? ''
    inFromEmail.value = e.fromEmail ?? ''
    inSubject.value = e.subject ?? ''
    inBody.value = e.body
    inClaimNumber.value = e.claimNumber ?? ''
    // datetime-local wants local "YYYY-MM-DDTHH:mm"
    inOccurredAt.value = e.sentAt ? toLocalInput(e.sentAt, e.sentDateOnly) : ''
    const notes: string[] = []
    if (e.isForward) notes.push('forward unwrapped — sender is the original author')
    if (e.isThread) notes.push('looks like a thread — only the newest message was kept')
    if (!e.sentAt) notes.push('no date found — set it if you know when it arrived')
    else if (e.sentDateOnly) notes.push('the email gave a date but no time — set to noon that day')
    if (e.claimNumber && !props.detail.case.insurerClaimNumber)
      notes.push('claim number found — it will be saved to the case')
    extractNote.value = notes.length
      ? `AI-extracted (${notes.join('; ')}). Check the fields before logging.`
      : 'AI-extracted — check the fields before logging.'
  } catch {
    // Degrade, never block: the paste becomes the body and the owner fills the rest.
    inBody.value = text
    extractNote.value = "Couldn't auto-extract — the paste was kept as the body; fill in the rest."
  } finally {
    extractBusy.value = false
    fieldsVisible.value = true
  }
}

function onPasteIntoBox() {
  // Let v-model catch up with the pasted content first.
  setTimeout(() => {
    if (inRaw.value.trim().length >= 40 && !extractBusy.value) runExtraction()
  }, 50)
}

function enterManually() {
  fieldsVisible.value = true
  extractNote.value = null
  if (!inBody.value && inRaw.value.trim()) inBody.value = inRaw.value.trim()
}

/** API date → the datetime-local field's "YYYY-MM-DDTHH:mm" in the user's zone.
 *  A date-only value is a calendar DAY: it is placed at local noon of that same day, never
 *  run through UTC — "2026-06-10" read as UTC midnight is June 9, 8 PM in New York (NEG-3).
 *  A zone-less timestamp (no "Z"/offset) is already local wall-clock time. */
function toLocalInput(iso: string, dateOnly = false): string {
  const day = /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(iso)
  if (day && (dateOnly || iso.length === 10)) return `${day[1]}T12:00`
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/* ---------- intake orchestration: save → analyze → auto-draft the shop reply ----------
   Submitting an insurer email is one visible pipeline: the email is saved and analyzed
   (one API call), then the shop-voice reply drafts automatically against it. The stepper
   replaces the form while it runs so the owner sees each stage happen. Customer-voice
   letters stay manual in DraftPanel behind the authorization checkbox. */

// 'checking' and 'questions' are the draft step's first half (owner decision 2026-10-03):
// the assistant asks up to 3 questions before it writes, so the reply has no [BLANKS].
type IntakePhase = 'idle' | 'saving' | 'analyzing' | 'checking' | 'questions' | 'drafting' | 'done'
const intakePhase = ref<IntakePhase>('idle')
/** Several files uploaded at once: which one is being saved (null for one email). */
const batchOf = ref<{ at: number; of: number } | null>(null)
const PHASE_ORDER: Record<IntakePhase, number> = {
  idle: -1,
  saving: 0,
  analyzing: 1,
  checking: 2,
  questions: 2,
  drafting: 2,
  done: 3,
}
const ALL_STEPS = computed(
  () =>
    [
      { key: 'saving', label: batchOf.value ? `Saving file ${batchOf.value.at} of ${batchOf.value.of}` : 'Saving email' },
      { key: 'analyzing', label: batchOf.value ? `Analyzing tactics (file ${batchOf.value.at} of ${batchOf.value.of})` : 'Analyzing tactics' },
      {
        key: 'drafting',
        label:
          intakePhase.value === 'checking'
            ? 'Checking what your reply needs'
            : intakePhase.value === 'questions'
              ? 'A few questions before your reply'
              : 'Drafting your reply',
      },
    ] as const,
)
// Logging a letter the shop sent is one step — no analysis, no reply.
const STEPS = computed(() =>
  inSent.value
    ? [{ key: 'saving', label: 'Logging your letter' } as const]
    : inReply.value === 'none'
      ? ALL_STEPS.value.slice(0, 2)
      : ALL_STEPS.value,
)
/** Set when the server filed an upload as the shop's own letter (it came from the shop's address). */
const loggedAsSentNote = ref<string | null>(null)

function stepState(step: IntakePhase): 'todo' | 'active' | 'done' {
  const cur = PHASE_ORDER[intakePhase.value]
  const s = PHASE_ORDER[step]
  return cur === s ? 'active' : cur > s ? 'done' : 'todo'
}

const draftFailNote = ref<string | null>(null)
const intakeCard = ref<HTMLElement | null>(null)

/** The questions the assistant asked before the reply; answering resolves the wait. */
const intakeQuestions = ref<DraftQuestion[] | null>(null)
let answerQuestions: ((answers: DraftAnswer[]) => void) | null = null
function onIntakeAnswers(answers: DraftAnswer[]) {
  answerQuestions?.(answers)
  answerQuestions = null
}

/** The email whose reply the intake is writing: the letter appears under it. */
const intakeFor = ref<string | null>(null)

async function autoDraftReply(inbound: NegMessage, voice: DraftVoice) {
  // Tone is omitted: the assistant reads the escalation ladder (including the tactic it
  // just classified on this inbound) and picks the tier the facts support.
  intakeFor.value = inbound.id
  reveal(inbound.id)
  const request: DraftRequest = {
    voice,
    customerAuthorized: voice === 'Customer' && inCustomerOk.value,
    replyToMessageId: inbound.id,
    instructions: inContext.value.trim() || null,
    ...(inFiles.value.length ? { documentIds: [...inFiles.value] } : {}),
  }
  intakePhase.value = 'checking'
  let questions: DraftQuestion[] = []
  try {
    questions = await getDraftQuestions(shopId.value, caseId.value, request)
  } catch {
    // An older API or a hiccup: draft without questions — a real refusal (litigation,
    // usage cap) comes back from the draft call below with its own message.
  }
  let answers: DraftAnswer[] = []
  if (questions.length) {
    intakeQuestions.value = questions
    intakePhase.value = 'questions'
    answers = await new Promise<DraftAnswer[]>((resolve) => (answerQuestions = resolve))
    intakeQuestions.value = null
  }
  intakePhase.value = 'drafting'
  try {
    draftPreview.value = ''
    const result = await streamDraft(shopId.value, caseId.value, { ...request, answers }, (text) => {
      draftPreview.value += text
    })
    if (result.recommendsCounsel) emit('counsel')
  } catch (e) {
    // Non-fatal: the email is already saved — only the automatic draft failed. Surface the
    // server's actual reason (litigation, citation check, no authorization…) instead of a
    // generic note that may point at a panel the litigation state has disabled.
    const reason = e instanceof ApiError ? e.message : null
    draftFailNote.value = reason
      ? `The email was saved, but the automatic reply draft failed: ${reason}`
      : 'The email was saved, but the automatic reply draft failed — use “Shop letter” or “Customer letter” under the email to try again.'
  }
  draftPreview.value = ''
  intakeFor.value = null
  emit('refresh')
}

/** One intake: a label for errors ("Kemper letter.pdf") and the call that saves it. */
type IntakeJob = { label: string; run: () => Promise<NegMessage> }

async function runIntake(intake: () => Promise<NegMessage>): Promise<boolean> {
  return (await runIntakes([{ label: '', run: intake }])).length === 0
}

/** Saves each job in turn (owner 2026-12-07: "upload multiple files … to draft a response that
 *  takes them all into consideration"), then writes ONE reply, to the newest insurer letter of
 *  the batch — the draft reads every letter on the case. Returns the labels that failed. */
async function runIntakes(jobs: IntakeJob[]): Promise<string[]> {
  if (readOnly.value || jobs.length === 0) return jobs.map((j) => j.label)
  intakeBusy.value = true
  intakeError.value = null
  draftFailNote.value = null
  loggedAsSentNote.value = null
  intakePhase.value = 'saving'
  // The tall form collapses into the small stepper, which yanks the page height out from
  // under the user (they were scrolled to the submit button at the bottom of the form).
  // Follow the collapse: jump the stepper — the whole show — into view. Instant, not
  // smooth: the same-frame layout shrink cancels a smooth animation, leaving the user
  // stranded at the (new) bottom of the page.
  await nextTick()
  intakeCard.value?.scrollIntoView({ block: 'start' })
  const failed: string[] = []
  const errors: string[] = []
  const inbound: NegMessage[] = []
  let ownLetter = false
  try {
    for (let i = 0; i < jobs.length; i++) {
      batchOf.value = jobs.length > 1 ? { at: i + 1, of: jobs.length } : null
      intakePhase.value = 'saving'
      // Save + analysis are one server call; flip the label once the save has surely landed
      // so the stepper narrates what the server is actually doing.
      const analyzeTimer = setTimeout(() => {
        if (intakePhase.value === 'saving' && !inSent.value) intakePhase.value = 'analyzing'
      }, 900)
      try {
        const saved = await jobs[i].run()
        if (saved.kind === 'Inbound') inbound.push(saved)
        else if (!inSent.value) ownLetter = true
      } catch (e) {
        const why = e instanceof ApiError ? e.message : 'Intake failed.'
        failed.push(jobs[i].label)
        errors.push(jobs[i].label ? `${jobs[i].label}: ${why}` : why)
      } finally {
        clearTimeout(analyzeTimer)
      }
    }
    batchOf.value = null
    if (failed.length === jobs.length) {
      intakeError.value = errors.join(' ')
      intakePhase.value = 'idle'
      return failed
    }
    emit('refresh') // the emails appear (highlighted, on top) while the draft is written
    // Only mail FROM the insurer gets a reply drafted. The shop's own letter — logged on
    // purpose, or recognized by the server from the shop's address — just joins the record.
    if (inbound.length && inReply.value !== 'none') {
      const newest = inbound.reduce((a, b) => (time(b) >= time(a) ? b : a))
      await autoDraftReply(newest, inReply.value)
    } else if (ownLetter && !inbound.length)
      loggedAsSentNote.value =
        'That email came from your own address, so it was logged as a letter your shop sent. Wrong? Use “File as received” on it.'
    if (failed.length) {
      // Some files went in: keep the form open on the ones that didn't.
      intakeError.value = `Not added: ${errors.join(' ')}`
      intakePhase.value = 'idle'
      return failed
    }
    intakePhase.value = 'done'
    setTimeout(() => {
      intakePhase.value = 'idle'
      showIntake.value = false
    }, 1200)
    return failed
  } finally {
    batchOf.value = null
    intakeBusy.value = false
  }
}

function time(m: NegMessage): number {
  const t = Date.parse(m.occurredAt ?? '')
  return Number.isNaN(t) ? 0 : t
}

async function submitPaste() {
  const ok = await runIntake(() =>
    intakeMessage(shopId.value, caseId.value, {
      subject: inSubject.value.trim(),
      body: inBody.value,
      fromName: inFromName.value.trim() || null,
      fromEmail: inFromEmail.value.trim() || null,
      occurredAt: inOccurredAt.value ? new Date(inOccurredAt.value).toISOString() : null,
      claimNumber: inClaimNumber.value.trim() || null,
      kind: inSent.value ? 'Sent' : null,
    }),
  )
  if (ok) {
    inRaw.value = ''
    inSubject.value = ''
    inBody.value = ''
    inFromName.value = ''
    inFromEmail.value = ''
    inOccurredAt.value = ''
    inClaimNumber.value = ''
    inContext.value = ''
    inFiles.value = []
    fieldsVisible.value = false
    extractNote.value = null
  }
}

/* Preview what the chosen files are before they're uploaded and drafted against. Emails
   (.eml) and letters that came as PDFs, several at once (owner 2026-12-07). */
const emlPreview = ref<EmlPreview | null>(null)
const emlPreviewNote = ref<string | null>(null)
/** The files picked, each with what it is; the upload button stays off until every one is usable. */
const pickedFiles = ref<PickedFile[]>([])
const emlReady = computed(() => pickedFiles.value.length > 0 && pickedFiles.value.every((f) => f.kind !== 'bad'))
async function onEmlChosen() {
  emlPreview.value = null
  emlPreviewNote.value = null
  intakeError.value = null
  pickedFiles.value = []
  const files = Array.from(emlInput.value?.files ?? [])
  if (!files.length) return
  const picked: PickedFile[] = []
  for (const file of files) picked.push(await pickFile(file))
  pickedFiles.value = picked
  if (picked.length === 1 && picked[0].preview) emlPreview.value = picked[0].preview
  const bad = picked.filter((f) => f.kind === 'bad')
  if (bad.length) emlPreviewNote.value = bad.map((f) => (picked.length > 1 ? `${f.file.name}: ${f.note}` : f.note)).join(' ')
}

async function pickFile(file: File): Promise<PickedFile> {
  const big = tooLargeMessage(file)
  if (big) return { file, kind: 'bad', note: big }
  if (looksLikePdfName(file)) return { file, kind: 'pdf' }
  try {
    const p = await readEmlPreview(file)
    if (!p.from && !p.subject)
      return {
        file,
        kind: 'bad',
        note: looksLikeEmlName(file)
          ? "This file doesn't read as an email — export the message from your mail client again (Gmail: ⋮ → Download message)."
          : 'This isn’t an email (.eml) or a PDF letter. In Gmail open the message → ⋮ → Download message, or save the attached letter as a PDF.',
      }
    return { file, kind: 'eml', preview: p }
  } catch {
    return { file, kind: 'bad', note: "Couldn't read that file — pick it again." }
  }
}

async function submitEml() {
  if (!pickedFiles.value.length) {
    intakeError.value = 'Choose an .eml or PDF file first.'
    return
  }
  if (!emlReady.value) return
  const kind = inSent.value ? ('Sent' as const) : undefined
  const jobs = pickedFiles.value.map((f) => ({
    label: pickedFiles.value.length > 1 ? f.file.name : '',
    run: () =>
      f.kind === 'pdf'
        ? intakePdf(shopId.value, caseId.value, f.file, kind)
        : intakeEml(shopId.value, caseId.value, f.file, kind),
  }))
  const failed = await runIntakes(jobs)
  if (failed.length === 0 && emlInput.value) {
    emlInput.value.value = ''
    emlPreview.value = null
    pickedFiles.value = []
  } else if (failed.length < jobs.length) {
    // Keep only the files that didn't go in, so "Upload" again doesn't add the others twice.
    pickedFiles.value = pickedFiles.value.filter((f) => failed.includes(f.file.name))
    if (emlInput.value) emlInput.value.value = ''
  }
}

/* ---------- feedback on a draft: the same letter, written again ----------
   The owner reads a draft and says what it got wrong or left out; the assistant writes that
   letter again with it fixed and the rewrite takes the draft's place (owner 2026-11-21). */
/** A case in litigation gets no new correspondence from the assistant, rewrites included. */
const canRevise = computed(() => !readOnly.value && props.detail.case.status !== 'Litigation')
/** The draft being written again right now. */
const revisingId = ref<string | null>(null)
const reviseError = ref<{ id: string; text: string } | null>(null)
/** What the assistant says it changed (and couldn't), and what it kept from the feedback for
 *  the next letters on this case (owner 2026-11-22: "remember for later letters in the same
 *  cases"), shown on the rewritten draft until the page reloads. */
const revisedNote = ref<{ id: string; text: string | null; remembered: RememberedNote[] } | null>(null)

/* A wish about ALL the shop's letters ("Sign as …") can be kept for every case — by the owner's
   own click only: a sentence about one claim must never reach another customer's letter. */
const savingForEvery = ref<string | null>(null)
const everyError = ref<string | null>(null)
/** The "Saved for every case" label of each row, by its sentence: it takes the keyboard focus
 *  when the button it replaces goes away. */
const everyDone = new Map<string, HTMLElement>()
function setEveryDone(text: string, el: unknown) {
  if (el instanceof HTMLElement) everyDone.set(text, el)
  else everyDone.delete(text)
}
async function saveForEveryCase(note: RememberedNote) {
  if (readOnly.value || savingForEvery.value) return
  savingForEvery.value = note.text
  everyError.value = null
  try {
    await saveStandingPreference(shopId.value, note.text)
    noteSavedForEveryCase(note.text)
    savedForEveryCaseVersion.value++
    void nextTick(() => everyDone.get(note.text)?.focus())
  } catch (e) {
    everyError.value = e instanceof ApiError ? e.message : 'That could not be saved. Try again.'
  } finally {
    savingForEvery.value = null
  }
}

/* What the note lists as saved for this case is only what the case still has: a sentence the
   owner removed in the draft panel leaves the note too. A fact counts as removed once it has
   been seen on the case and is gone (the case reloads a moment after the rewrite). */
const seenFacts = new Set<string>()
const keptRows = computed(() => {
  const onCase = new Set(props.detail.facts.map((f) => f.id))
  for (const id of onCase) seenFacts.add(id)
  return (revisedNote.value?.remembered ?? []).filter(
    (r) => !r.factId || onCase.has(r.factId) || !seenFacts.has(r.factId),
  )
})

async function onRevise(m: NegMessage, feedback: string, documentIds: string[] = []) {
  if (!canRevise.value || draftingVisible.value) return
  revisingId.value = m.id
  reviseError.value = null
  draftPreview.value = ''
  try {
    const result = await streamRevise(
      shopId.value,
      caseId.value,
      m.id,
      feedback,
      (text) => {
        draftPreview.value += text
      },
      documentIds,
    )
    const remembered = result.remembered ?? []
    revisedNote.value =
      result.note || remembered.length ? { id: result.draft.id, text: result.note ?? null, remembered } : null
    everyError.value = null
    if (result.recommendsCounsel) emit('counsel')
    emit('refresh')
  } catch (e) {
    reviseError.value = {
      id: m.id,
      text: e instanceof ApiError ? e.message : 'The letter could not be rewritten. Try again.',
    }
  } finally {
    draftPreview.value = ''
    revisingId.value = null
  }
}

// The skeleton card shows whenever ANY draft is being written — the auto-draft here, a
// manual one from DraftPanel, or a rewrite from the owner's feedback.
const draftingVisible = computed(
  () =>
    intakePhase.value === 'drafting' ||
    !!props.externalDrafting ||
    composerDrafting.value ||
    revisingId.value !== null,
)

/* ---------- writing a letter, under the email it answers ----------
   "Shop letter" / "Customer letter" under an email opens the letter box right there, for that
   email; "Write a letter" at the top opens one that answers no email in particular. One box at
   a time. (Owner 2026-12-04: the letters "need to be built into the email … reply feature",
   not sit in the right-hand column.) */
const composer = ref<{ replyTo: string | null; voice: DraftVoice | null } | null>(null)
const composerDrafting = ref(false)
const canWrite = computed(() => !readOnly.value && props.detail.case.status !== 'Litigation')
function openComposer(replyTo: string | null, voice: DraftVoice | null) {
  if (composerDrafting.value) return
  composer.value = { replyTo, voice }
  if (replyTo) reveal(replyTo)
  void nextTick(() =>
    document.querySelector('.composer-entry')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }),
  )
}
// Another case opened in the same workspace: nothing of the previous one's rows or letter box stays.
watch(caseId, () => {
  composer.value = null
  openOverride.value = new Map()
})
watch(composer, (c) => {
  if (!c) composerDrafting.value = false
})
/** Where the letter being written will land: under this email's thread, or (null) at the top. */
const draftingIn = computed<string | null>(() => {
  let id: string | null = null
  if (revisingId.value) id = threadIdOf.value.get(revisingId.value) ?? null
  else if (intakePhase.value === 'drafting') id = intakeFor.value
  else if (composerDrafting.value) id = composer.value?.replyTo ?? null
  return id && threadById.value.has(id) && isOpen(id) ? id : null
})

/* ---------- per-message actions ---------- */

const copiedId = ref<string | null>(null)
async function copyMessage(m: NegMessage) {
  try {
    await copyLetter(m.subject, m.body)
    copiedId.value = m.id
    setTimeout(() => {
      if (copiedId.value === m.id) copiedId.value = null
    }, 2000)
  } catch {
    /* clipboard unavailable */
  }
}

const sendingId = ref<string | null>(null)
const actionError = ref<string | null>(null)
/* Marking a draft sent is permanent (there is no un-send), so it asks first. */
const confirmSendId = ref<string | null>(null)
async function onMarkSent(m: NegMessage) {
  confirmSendId.value = null
  if (readOnly.value) return
  sendingId.value = m.id
  actionError.value = null
  try {
    await markSent(shopId.value, caseId.value, m.id)
    emit('refresh')
  } catch (e) {
    actionError.value = e instanceof ApiError ? e.message : 'Could not mark as sent.'
  } finally {
    sendingId.value = null
  }
}

/* Remove an entry (asks first) and re-file an email's direction (NEG-8). */
const confirmDeleteId = ref<string | null>(null)
const busyId = ref<string | null>(null)
async function onDelete(m: NegMessage) {
  confirmDeleteId.value = null
  if (readOnly.value) return
  busyId.value = m.id
  actionError.value = null
  try {
    await deleteMessage(shopId.value, caseId.value, m.id)
    emit('refresh')
  } catch (e) {
    actionError.value = e instanceof ApiError ? e.message : 'Could not remove it.'
  } finally {
    busyId.value = null
  }
}
async function onRefile(m: NegMessage, kind: 'Inbound' | 'Sent') {
  if (readOnly.value) return
  busyId.value = m.id
  actionError.value = null
  try {
    await setMessageKind(shopId.value, caseId.value, m.id, kind)
    emit('refresh')
  } catch (e) {
    actionError.value = e instanceof ApiError ? e.message : 'Could not re-file it.'
  } finally {
    busyId.value = null
  }
}
function deleteQuestion(m: NegMessage): string {
  if (m.kind === 'Draft') return 'Discard this draft?'
  if (m.kind === 'Sent') return 'Remove this sent letter from the record?'
  return 'Remove this email from the record?'
}

/* Long email bodies are clamped with an explicit control to read the whole thing —
   no hidden inner scrolling (a scroll box inside the page traps phones). Drafts are what
   the owner acts on, so they always show in full. */
function isClamped(m: NegMessage): boolean {
  return m.kind !== 'Draft' && m.body.length > LONG_BODY && !expandedIds.value.has(m.id)
}
const LONG_BODY = 700
const expandedIds = ref<Set<string>>(new Set())
function toggleExpand(id: string) {
  const s = new Set(expandedIds.value)
  if (s.has(id)) s.delete(id)
  else s.add(id)
  expandedIds.value = s
}

function fromLine(m: NegMessage): string {
  if (m.fromName && m.fromEmail) return `${m.fromName} <${m.fromEmail}>`
  return m.fromName || m.fromEmail || 'Insurer'
}
</script>

<template>
  <div class="timeline">
    <div class="seclbl">
      Negotiation <span class="sub">the case record — №1 is where it started, the top is now</span>
    </div>

    <!-- intake trigger: the paste strip -->
    <button v-if="!showIntake && !readOnly" class="paste-strip" @click="showIntake = true">
      <span>New letter from the adjuster? Paste it — the assistant names the tactic and drafts your reply.</span>
      <span class="btn"><MailPlus :size="15" /> Add insurer email</span>
    </button>

    <!-- intake panel -->
    <div v-if="showIntake && !readOnly" ref="intakeCard" class="card intake">
      <!-- pipeline stepper replaces the form while the email is processed -->
      <div v-if="intakePhase !== 'idle'" class="intake-progress">
        <div v-for="s in STEPS" :key="s.key" class="pstep" :class="stepState(s.key)">
          <span class="pstep-marker">
            <Check v-if="stepState(s.key) === 'done'" :size="12" />
            <span v-else-if="stepState(s.key) === 'active'" class="spinner"></span>
            <span v-else class="pstep-dot"></span>
          </span>
          <span>{{ s.label }}</span>
        </div>
        <DraftQuestions
          v-if="intakePhase === 'questions' && intakeQuestions"
          :questions="intakeQuestions"
          class="intake-questions"
          @submit="onIntakeAnswers"
        />
        <p v-if="intakePhase === 'done'" class="pstep-done-note">
          {{
            inSent || loggedAsSentNote
              ? 'Done — your letter is on the record at the top of the timeline.'
              : inReply === 'none'
                ? 'Done — your email is at the top of the timeline.'
                : "Done — your email is at the top of the timeline, with the reply under it."
          }}
        </p>
      </div>

      <template v-else>
        <div class="tabs">
          <button :class="{ active: intakeTab === 'paste' }" @click="intakeTab = 'paste'">
            Paste email
          </button>
          <button :class="{ active: intakeTab === 'eml' }" @click="intakeTab = 'eml'">
            Upload .eml / PDF
          </button>
        </div>
        <label class="sent-toggle">
          <input v-model="inSent" type="checkbox" />
          <span>
            <b>This is a letter my shop sent</b> — log it on the record as sent (no AI read, no reply
            drafted). Email from your own address is recognized automatically.
          </span>
        </label>

        <!-- the reply is part of adding the email (owner 2026-12-04) -->
        <fieldset v-if="!inSent" class="reply-pick">
          <legend>Then write a reply</legend>
          <div class="reply-options">
            <label class="reply-option" :class="{ selected: inReply === 'Shop' }">
              <input v-model="inReply" type="radio" name="intake-reply" value="Shop" />
              <span><b>Shop letter</b><small>From your shop to the adjuster</small></span>
            </label>
            <label class="reply-option" :class="{ selected: inReply === 'Customer' }">
              <input v-model="inReply" type="radio" name="intake-reply" value="Customer" />
              <span><b>Customer letter</b><small>For your customer to send in their name</small></span>
            </label>
            <label class="reply-option" :class="{ selected: inReply === 'none' }">
              <input v-model="inReply" type="radio" name="intake-reply" value="none" />
              <span><b>Not yet</b><small>Just add the email and its AI read</small></span>
            </label>
          </div>
          <label v-if="inReply === 'Customer'" class="authz">
            <input v-model="inCustomerOk" type="checkbox" />
            <span>The customer authorized a letter in their name <em>(required)</em></span>
          </label>
          <div v-if="inReply !== 'none'" class="reply-context">
            <label class="field">
              <span>Anything the reply should know? <small>(optional)</small></span>
              <textarea
                v-model="inContext"
                v-autogrow
                rows="2"
                maxlength="20000"
                placeholder="What happened on the phone, what you want, facts the email doesn’t show. e.g. “Adjuster agreed to $200/day storage by phone on 12/10.”"
              />
            </label>
            <AttachFiles
              id="intake-context-files"
              v-model="inFiles"
              :documents="detail.documents"
              :case-id="caseId"
              :disabled="intakeBusy"
              @uploaded="emit('refresh')"
            />
            <p class="faint">Attach the signed DTP, photos, the estimate or anything else. The reply reads them.</p>
          </div>
        </fieldset>

        <form v-if="intakeTab === 'paste'" @submit.prevent="submitPaste">
          <label class="field">
            <span>Paste the email</span>
            <textarea
              v-model="inRaw"
              v-autogrow
              rows="6"
              placeholder="Paste the whole email straight from Gmail or Outlook — headers, forwards and all. The fields below fill themselves."
              @paste="onPasteIntoBox"
            />
          </label>
          <div class="extract-row">
            <p v-if="extractBusy" class="faint"><span class="spinner"></span> Reading the email…</p>
            <p v-else-if="extractNote" class="extract-note">
              <Wand2 :size="13" class="extract-icon" /> {{ extractNote }}
            </p>
            <p v-else class="faint">
              Fields fill automatically when you paste —
              <a href="#" @click.prevent="enterManually">or enter them manually</a>.
            </p>
            <button
              v-if="inRaw.trim() && !extractBusy"
              class="btn btn-sm"
              type="button"
              @click="runExtraction"
            >
              <Wand2 :size="13" /> Re-extract
            </button>
          </div>

          <div v-if="fieldsVisible" class="form-grid">
            <label class="field">
              <span>From name</span>
              <input v-model="inFromName" type="text" placeholder="Jane Adjuster" />
            </label>
            <label class="field">
              <span>From email</span>
              <input v-model="inFromEmail" type="email" placeholder="jane@insurer.com" />
            </label>
            <label class="field full">
              <span>Subject *</span>
              <input v-model="inSubject" type="text" required />
            </label>
            <label class="field full">
              <span>Body *</span>
              <textarea v-model="inBody" v-autogrow rows="6" required />
            </label>
            <label class="field">
              <span>Received</span>
              <DateField v-model="inOccurredAt" type="datetime-local" label="Received" />
            </label>
            <label class="field">
              <span>Claim #</span>
              <input v-model="inClaimNumber" type="text" placeholder="e.g. 55-1234-X67" />
              <span v-if="inClaimNumber && !detail.case.insurerClaimNumber" class="field-hint">
                Will be saved to the case
              </span>
            </label>
          </div>
          <p v-if="intakeError" class="error-text">{{ intakeError }}</p>
          <div class="intake-actions">
            <button class="btn btn-ghost" type="button" @click="showIntake = false">Cancel</button>
            <button class="btn btn-primary" type="submit" :disabled="intakeBusy || !fieldsVisible || replyBlocked">
              {{ submitLabel ?? 'Log sent letter' }}
            </button>
          </div>
        </form>

        <form v-else @submit.prevent="submitEml">
          <label class="field">
            <span>Emails (.eml) or PDF letters — pick several at once (max 25 MB each)</span>
            <input
              ref="emlInput"
              type="file"
              accept=".eml,message/rfc822,.pdf,application/pdf"
              multiple
              required
              @change="onEmlChosen"
            />
          </label>
          <ul v-if="pickedFiles.length > 1" class="picked-files" aria-label="The files you picked">
            <li v-for="f in pickedFiles" :key="f.file.name + f.file.size">
              {{ f.file.name }}
              <span class="faint">
                — {{ f.kind === 'pdf' ? 'PDF letter' : f.kind === 'eml' ? (f.preview?.subject ?? 'email') : 'can’t be added' }}
              </span>
            </li>
          </ul>
          <dl v-if="emlPreview" class="eml-preview" aria-label="The email you picked">
            <div><dt>From</dt><dd>{{ emlPreview.from ?? '—' }}</dd></div>
            <div><dt>Subject</dt><dd>{{ emlPreview.subject ?? '—' }}</dd></div>
            <div><dt>Sent</dt><dd>{{ emlPreview.date ?? '—' }}</dd></div>
          </dl>
          <p v-if="emlPreview?.forwardedBy" class="faint fwd-note">
            Forwarded by {{ emlPreview.forwardedBy }} — the original sender above is what gets logged.
          </p>
          <p v-if="emlPreviewNote" class="warn-note">{{ emlPreviewNote }}</p>
          <p class="faint">
            Export the email from your mail client as .eml — sender, date, subject and body are read
            automatically. Forwarded emails are unwrapped to the original. A letter the insurer attached
            as a PDF can go in as it is: its text is read like an email (a scanned PDF with no text goes
            under Uploads instead). With several files, one reply is written that answers them all.
          </p>
          <p v-if="intakeError" class="error-text">{{ intakeError }}</p>
          <div class="intake-actions">
            <button class="btn btn-ghost" type="button" @click="showIntake = false">Cancel</button>
            <button class="btn btn-primary" type="submit" :disabled="intakeBusy || !emlReady || replyBlocked">
              {{
                inSent
                  ? pickedFiles.length > 1 ? `Upload & log ${pickedFiles.length} sent letters` : 'Upload & log sent letter'
                  : (submitLabel ?? '').replace('Add', pickedFiles.length > 1 ? `Upload ${pickedFiles.length} files` : 'Upload').replace('Upload email', 'Upload')
              }}
            </button>
          </div>
        </form>
      </template>
    </div>

    <div v-if="sorted.length || canWrite" class="docket-tools">
      <button
        v-if="canWrite && !(composer && composer.replyTo === null)"
        type="button"
        class="btn btn-sm"
        data-tour="ws-draft"
        :disabled="composerDrafting"
        @click="openComposer(null, null)"
      >
        <PenLine :size="14" /> Write a letter
      </button>
      <span class="tools-gap"></span>
      <button v-if="rows.length > 1" type="button" class="btn btn-ghost btn-sm" @click="setAll(!allOpen)">
        <component :is="allOpen ? ChevronsDownUp : ChevronsUpDown" :size="14" />
        {{ allOpen ? 'Close all' : 'Open all' }}
      </button>
    </div>

    <p v-if="actionError" class="error-text">{{ actionError }}</p>
    <p v-if="draftFailNote" class="warn-note">{{ draftFailNote }}</p>
    <p v-if="loggedAsSentNote" class="warn-note">{{ loggedAsSentNote }}</p>

    <!-- messages -->
    <div v-if="sorted.length === 0 && !draftingVisible" class="card empty-timeline">
      <Inbox :size="26" class="muted" />
      <p v-if="readOnly" class="muted">No correspondence on this case.</p>
      <p v-else class="muted">
        No correspondence yet. Add the insurer's first email — the assistant reads it, flags the
        tactic, and drafts your reply.
      </p>
    </div>

    <div class="docket">
      <!-- a letter not tied to one email is being written: it lands at the top -->
      <template v-if="!draftingIn">
        <div v-if="draftingVisible" class="entry you latest" >
          <span class="node writing"><Sparkles :size="13" /></span>
          <div class="ehead static"><span class="dir draft-dir">✦ AI draft</span></div>
          <div class="card msg draft drafting-skeleton">
            <p class="drafting-note">
              <span class="spinner"></span>
              {{ revisingId ? 'Writing the letter again with your changes…' : 'Writing your reply…' }}
            </p>
            <!-- eslint-disable-next-line vue/no-v-html -- letterToHtml escapes the text first -->
            <div v-if="draftPreview" class="drafting-text" v-html="letterToHtml(draftPreview)"></div>
            <template v-else>
              <div class="shimmer-line" style="width: 92%"></div>
              <div class="shimmer-line" style="width: 78%"></div>
              <div class="shimmer-line" style="width: 85%"></div>
            </template>
          </div>
        </div>
      </template>

      <!-- a letter being written from the box at the top -->
      <div v-if="composer && composer.replyTo === null" class="entry you composer-entry">
        <span class="node"><PenLine :size="13" /></span>
        <DraftPanel
          :key="'new'"
          class="composer"
          :detail="detail"
          :preset-voice="composer.voice ?? undefined"
          closable
          @refresh="emit('refresh')"
          @counsel="emit('counsel')"
          @drafting="composerDrafting = $event"
          @written="composer = null"
          @close="composer = null"
        />
      </div>

      <!-- one row per email or letter (owner 2026-12-04: "a dropdown for each email"); the
           letters written in reply to an email sit under it, with its own reply box -->
      <template v-for="{ m, threadId, depth, last } in rows" :key="m.id">
        <article
          v-show="depth === 0 || isOpen(threadId)"
          :id="`msg-${m.id}`"
          class="entry"
          :class="{
            them: m.kind === 'Inbound',
            you: m.kind !== 'Inbound',
            sentE: m.kind === 'Sent',
            reply: depth === 1,
            open: isOpen(m.id),
            latest: m.id === latestDraftId && !draftingVisible,
          }"
        >
          <span class="node">{{ docketNo.get(m.id) }}</span>
          <button
            type="button"
            class="ehead"
            :aria-expanded="isOpen(m.id)"
            :aria-controls="`body-${m.id}`"
            @click="toggle(m.id)"
          >
            <ChevronRight :size="15" class="chev" aria-hidden="true" />
            <span class="ehead-main">
              <span class="ehead-top">
                <span class="dir">{{ dirLabel(m) }}</span>
                <span class="when">{{ whenLine(m) }}</span>
              </span>
              <span class="ehead-subject">{{ m.subject || '(no subject)' }}</span>
              <span v-if="!isOpen(m.id)" class="ehead-summary">{{ summaryOf(m) }}</span>
            </span>
            <span class="ehead-pills">
              <TacticBadge v-if="m.kind === 'Inbound' && m.tactic !== 'None'" :tactic="m.tactic" />
              <span v-if="m.voice && m.kind !== 'Inbound'" class="pill pill-gray">
                {{ m.voice === 'Customer' ? 'Customer letter' : 'Shop letter' }}
              </span>
              <span v-if="m.kind === 'Draft'" class="pill pill-amber">Not sent</span>
              <template v-if="depth === 0 && threadOf(m.id)">
                <span v-if="threadState(m.id) === 'sent'" class="pill pill-green">Replied</span>
                <span v-else-if="threadState(m.id) === 'drafted'" class="pill pill-amber">Reply not sent</span>
                <span v-else-if="threadState(m.id) === 'none'" class="pill pill-gray">No reply yet</span>
                <span v-if="!isOpen(m.id) && threadOf(m.id)!.replies.length" class="pill pill-gray">
                  {{ threadOf(m.id)!.replies.length }} {{ threadOf(m.id)!.replies.length === 1 ? 'letter' : 'letters' }}
                </span>
              </template>
            </span>
          </button>
            <div
              v-show="isOpen(m.id)"
              :id="`body-${m.id}`"
              class="card msg"
              :class="{
                draft: m.kind === 'Draft',
                sent: m.kind === 'Sent',
                'is-new': newIds.has(m.id),
                revising: revisingId === m.id,
              }"
            >
              <p v-if="m.id === latestDraftId" class="msg-head"><span class="latest-pill">⚡ Latest — review &amp; send</span></p>

              <!-- the assistant's answer to the owner's feedback, on the letter it rewrote -->
              <div v-if="m.kind === 'Draft' && revisedNote?.id === m.id" class="ai-read revised-note" role="status">
                <Sparkles :size="14" class="ai-icon" />
                <div>
                  <p class="ai-label">Rewritten from your feedback</p>
                  <p v-if="revisedNote.text">{{ revisedNote.text }}</p>
                  <!-- what the next letters on this case will already know -->
                  <template v-if="keptRows.length">
                    <p class="kept-title">Saved for this case, so you don't have to say it again:</p>
                    <ul class="kept">
                      <li v-for="r in keptRows" :key="r.text">
                        <span class="kept-text">{{ r.text }}</span>
                        <template v-if="r.everyLetter && !readOnly">
                          <span
                            v-if="isSavedForEveryCase(r.text)"
                            :ref="(el) => setEveryDone(r.text, el)"
                            class="kept-done"
                            tabindex="-1"
                          ><Check :size="12" /> Saved for every case</span>
                          <button
                            v-else
                            type="button"
                            class="btn btn-sm kept-every"
                            :disabled="savingForEvery !== null"
                            @click="saveForEveryCase(r)"
                          >
                            <span v-if="savingForEvery === r.text" class="spinner"></span>
                            Save for every case
                          </button>
                        </template>
                      </li>
                    </ul>
                    <p v-if="everyError" class="error-text" role="alert">{{ everyError }}</p>
                    <p class="kept-hint">To remove one, open “Saved for this case” in the Generate new correspondence box.</p>
                  </template>
                </div>
              </div>

          <!-- Letters are light Markdown (bold headings, bullets); letterToHtml escapes first, so
               inbound email text can never become markup. -->
          <!-- our own letters (drafts, sent) highlight any blank the drafter left; the insurer's
               text is shown exactly as received -->
          <BlanksNotice
            v-if="m.kind === 'Draft'"
            :blanks="findBlanks(m.subject, m.body)"
            what="new drafts"
            class="draft-blanks"
          />
          <div
            class="msg-body"
            :class="{ clamped: isClamped(m) }"
            v-html="letterToHtml(m.body, { highlightBlanks: m.kind !== 'Inbound' })"
          ></div>
          <button
            v-if="m.kind !== 'Draft' && m.body.length > LONG_BODY"
            class="btn btn-ghost btn-sm expand-toggle"
            type="button"
            @click="toggleExpand(m.id)"
          >
            {{ expandedIds.has(m.id) ? 'Collapse' : 'Read the full email' }}
          </button>

          <!-- read the letter, then say what it got wrong or left out: the assistant writes it again -->
          <DraftFeedback
            v-if="m.kind === 'Draft' && canRevise"
            :id="m.id"
            :busy="revisingId === m.id"
            :blocked="draftingVisible && revisingId !== m.id"
            :error="reviseError?.id === m.id ? reviseError.text : null"
            :documents="detail.documents"
            :case-id="detail.case.id"
            @submit="(text, ids) => onRevise(m, text, ids)"
            @uploaded="emit('refresh')"
          />

          <!-- "Why this draft" removed per owner feedback — the rationale stays internal;
               only inbound emails keep their AI read (tactic + suggested next step). -->
          <div v-if="m.analysisSummary && m.kind === 'Inbound'" class="ai-read">
            <Sparkles :size="14" class="ai-icon" />
            <div>
              <p class="ai-label">AI read</p>
              <p>{{ m.analysisSummary }}</p>
            </div>
          </div>

          <footer v-if="confirmDeleteId === m.id && !readOnly" class="msg-actions confirm-send" role="alertdialog" :aria-labelledby="`confirm-del-${m.id}`">
            <p :id="`confirm-del-${m.id}`" class="confirm-q">
              {{ deleteQuestion(m) }}
              <span>It's removed from the case timeline{{ m.kind === 'Inbound' ? ', with the facts read from it' : '' }}. The removal is kept in the activity log.</span>
            </p>
            <div class="msg-buttons">
              <button class="btn btn-sm" @click="confirmDeleteId = null">Keep it</button>
              <button class="btn btn-danger btn-sm" :disabled="busyId === m.id" @click="onDelete(m)">
                <Trash2 :size="14" /> Remove
              </button>
            </div>
          </footer>
          <footer v-else-if="m.kind === 'Draft' && confirmSendId === m.id && !readOnly" class="msg-actions confirm-send" role="alertdialog" :aria-labelledby="`confirm-${m.id}`">
            <p :id="`confirm-${m.id}`" class="confirm-q">
              Did you send this from your own mailbox?
              <span>It moves to the docket as sent{{ detail.case.insurerName ? ` to ${detail.case.insurerName}` : '' }}. This can't be undone.</span>
            </p>
            <div class="msg-buttons">
              <button class="btn btn-sm" @click="confirmSendId = null">Not yet</button>
              <button class="btn btn-primary btn-sm" @click="onMarkSent(m)">
                <Send :size="14" /> Yes, mark as sent
              </button>
            </div>
          </footer>
          <footer v-else-if="m.kind === 'Draft'" class="msg-actions">
            <p class="legal-note">
              Not legal advice — review and edit this draft before sending it yourself.
            </p>
            <div class="msg-buttons">
              <button class="btn btn-sm" @click="copyMessage(m)">
                <Check v-if="copiedId === m.id" :size="14" />
                <Copy v-else :size="14" />
                {{ copiedId === m.id ? 'Copied' : 'Copy' }}
              </button>
              <template v-if="!readOnly">
                <!-- while this draft is being written again, discarding it or marking it sent waits:
                     the rewrite is about to take its place -->
                <button class="btn btn-ghost btn-sm" title="Discard draft" aria-label="Discard draft" :disabled="revisingId === m.id" @click="confirmDeleteId = m.id">
                  <Trash2 :size="14" />
                </button>
                <button class="btn btn-primary btn-sm" :disabled="sendingId === m.id || revisingId === m.id" @click="confirmSendId = m.id">
                  <span v-if="sendingId === m.id" class="spinner"></span>
                  <Send v-else :size="14" />
                  Mark as sent
                </button>
              </template>
            </div>
          </footer>
          <footer v-else-if="m.kind === 'Sent'" class="msg-actions">
            <div></div>
            <div class="msg-buttons">
              <button class="btn btn-sm" @click="copyMessage(m)">
                <Check v-if="copiedId === m.id" :size="14" />
                <Copy v-else :size="14" />
                {{ copiedId === m.id ? 'Copied' : 'Copy' }}
              </button>
              <template v-if="!readOnly">
                <button
                  v-if="m.tone === null"
                  class="btn btn-ghost btn-sm"
                  :disabled="busyId === m.id"
                  title="This was received from the insurer, not sent by the shop"
                  @click="onRefile(m, 'Inbound')"
                >
                  <ArrowDownLeft :size="14" /> File as received
                </button>
                <button class="btn btn-ghost btn-sm" title="Remove from the record" aria-label="Remove from the record" @click="confirmDeleteId = m.id">
                  <Trash2 :size="14" />
                </button>
              </template>
            </div>
          </footer>
          <footer v-else-if="m.kind === 'Inbound' && !readOnly" class="msg-actions">
            <div></div>
            <div class="msg-buttons">
              <button
                class="btn btn-ghost btn-sm"
                :disabled="busyId === m.id"
                title="Your shop sent this letter — it isn't from the insurer"
                @click="onRefile(m, 'Sent')"
              >
                <ArrowUpRight :size="14" /> We sent this
              </button>
              <button class="btn btn-ghost btn-sm" title="Remove from the record" aria-label="Remove from the record" @click="confirmDeleteId = m.id">
                <Trash2 :size="14" />
              </button>
            </div>
          </footer>
            </div>
        </article>

        <template v-if="last && isOpen(threadId)">
          <!-- the letter being written in reply to this email shows here, under it -->
          <template v-if="draftingIn === threadId">
            <div v-if="draftingVisible" class="entry you latest reply">
          <span class="node writing"><Sparkles :size="13" /></span>
          <div class="ehead static"><span class="dir draft-dir">✦ AI draft</span></div>
          <div class="card msg draft drafting-skeleton">
            <p class="drafting-note">
              <span class="spinner"></span>
              {{ revisingId ? 'Writing the letter again with your changes…' : 'Writing your reply…' }}
            </p>
            <!-- eslint-disable-next-line vue/no-v-html -- letterToHtml escapes the text first -->
            <div v-if="draftPreview" class="drafting-text" v-html="letterToHtml(draftPreview)"></div>
            <template v-else>
              <div class="shimmer-line" style="width: 92%"></div>
              <div class="shimmer-line" style="width: 78%"></div>
              <div class="shimmer-line" style="width: 85%"></div>
            </template>
          </div>
        </div>
          </template>
          <div v-if="composer && composer.replyTo === threadId" class="entry you reply composer-entry">
            <span class="node"><PenLine :size="13" /></span>
            <DraftPanel
              :key="threadId"
              class="composer"
              :detail="detail"
              :reply-to="threadId"
              :preset-voice="composer.voice ?? undefined"
              closable
              @refresh="emit('refresh')"
              @counsel="emit('counsel')"
              @drafting="composerDrafting = $event"
              @written="composer = null"
              @close="composer = null"
            />
          </div>
          <div
            v-else-if="canWrite && threadOf(threadId)?.head.kind === 'Inbound' && !(intakeFor === threadId && draftingVisible)"
            class="entry reply reply-bar"
          >
            <span class="node small" aria-hidden="true"><Reply :size="12" /></span>
            <span class="reply-bar-label">Reply to this email:</span>
            <button type="button" class="btn btn-sm" @click="openComposer(threadId, 'Shop')">
              <PenLine :size="13" /> Shop letter
            </button>
            <button type="button" class="btn btn-sm" @click="openComposer(threadId, 'Customer')">
              <PenLine :size="13" /> Customer letter
            </button>
          </div>
        </template>
      </template>
    </div>
  </div>
</template>

<style scoped>
.timeline {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.seclbl {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.seclbl .sub {
  font-weight: 400;
  font-size: 12.5px;
  letter-spacing: 0;
  text-transform: none;
  color: var(--text-faint);
}
.paste-strip {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  background: none;
  padding: 14px 18px;
  font: inherit;
  font-size: 13.5px;
  color: var(--text-faint);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}
.paste-strip:hover {
  border-color: var(--accent);
  color: var(--text-muted);
}
.tabs {
  display: flex;
  gap: 4px;
  border-bottom: 1px solid var(--border-soft);
  margin-bottom: 14px;
}
.tabs button {
  background: none;
  border: none;
  color: var(--text-muted);
  font: inherit;
  font-weight: 600;
  font-size: 13px;
  padding: 6px 12px;
  cursor: pointer;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
}
.tabs button.active {
  color: var(--accent);
  border-bottom-color: var(--accent);
}
.intake-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 6px;
}
.extract-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  margin: -4px 0 12px;
  font-size: 12.5px;
}
.extract-note {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #a3abff;
  font-size: 12.5px;
  font-weight: 600;
}
.extract-icon {
  flex-shrink: 0;
}
.field-hint {
  font-size: 11.5px;
  color: var(--green);
  font-weight: 600;
  margin-top: 3px;
}
/* pipeline stepper */
.intake-progress {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 8px 4px;
}
.pstep {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-faint);
}
.pstep.active {
  color: var(--text);
}
.pstep.done {
  color: var(--green);
}
.pstep-marker {
  width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.pstep-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--border);
}
.intake-questions {
  margin-top: 4px;
}
.pstep-done-note {
  font-size: 12.5px;
  color: var(--green);
  font-weight: 600;
  margin-top: 2px;
}
.warn-note {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--amber);
}
.empty-timeline {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 36px 20px;
  text-align: center;
}
.intake {
  /* clear the sticky topbar when scrolled into view */
  scroll-margin-top: 70px;
  container-type: inline-size;
}
/* datetime-local needs ~210px; two columns in a narrow card would clip it */
@container (max-width: 460px) {
  .form-grid {
    grid-template-columns: 1fr;
  }
}
/* ---------- the docket spine ---------- */
.docket {
  position: relative;
  padding-left: 42px;
}
.docket::before {
  content: '';
  position: absolute;
  left: 15px;
  top: 12px;
  bottom: 12px;
  width: 2px;
  background: var(--border);
}
.entry {
  position: relative;
  margin-bottom: 22px;
}
.entry:last-child {
  margin-bottom: 0;
}
.node {
  position: absolute;
  left: -42px;
  top: 0;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: var(--panel);
  border: 1.5px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--mono);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-muted);
  z-index: 1;
}
.entry.you .node {
  border-color: color-mix(in srgb, var(--accent) 60%, transparent);
  color: var(--accent);
}
.entry.sentE .node {
  border-color: color-mix(in srgb, var(--green) 60%, transparent);
  color: var(--green);
}
.entry.latest .node {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--panel);
}
.node.writing {
  animation: pulse 1.4s infinite;
}
.ehead.static {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
  margin: 5px 0 8px;
}
/* the row: one line per email / letter, opened with a click */
button.ehead {
  appearance: none;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  min-width: 0;
  text-align: left;
  font: inherit;
  color: var(--text);
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 10px 14px;
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s;
}
button.ehead:hover {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
}
button.ehead:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.entry.open > button.ehead {
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
  border-bottom-color: var(--border-soft);
}
.entry.open > .msg {
  border-top-left-radius: 0;
  border-top-right-radius: 0;
  border-top: 0;
}
.chev {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--text-faint);
  transition: transform 0.15s;
}
.entry.open > button.ehead .chev {
  transform: rotate(90deg);
}
@media (prefers-reduced-motion: reduce) {
  .chev {
    transition: none;
  }
}
.ehead-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-width: 0;
}
.ehead-top {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}
.ehead-subject {
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.ehead-summary {
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.ehead-pills {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  max-width: 45%;
}
@media (max-width: 640px) {
  button.ehead {
    flex-wrap: wrap;
  }
  .ehead-pills {
    max-width: none;
    justify-content: flex-start;
    flex-basis: 100%;
    padding-left: 25px;
  }
}
/* letters written in reply to an email sit under it */
.entry.reply {
  margin-left: 26px;
  margin-top: -12px;
}
.entry.reply .node {
  left: -68px;
  width: 26px;
  height: 26px;
  top: 6px;
  font-size: 11.5px;
}
.entry.reply::before {
  content: '';
  position: absolute;
  left: -16px;
  top: -10px;
  width: 12px;
  height: 28px;
  border-left: 2px solid var(--border);
  border-bottom: 2px solid var(--border);
  border-bottom-left-radius: 8px;
}
.node.small {
  color: var(--text-faint);
}
@media (max-width: 640px) {
  .entry.reply {
    margin-left: 12px;
  }
  .entry.reply .node {
    left: -54px;
  }
  .entry.reply::before {
    left: -10px;
    width: 8px;
  }
  button.ehead {
    padding: 10px 12px;
  }
}
.reply-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 4px 0;
}
.reply-bar-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-muted);
  margin-right: 2px;
}
.composer-entry .composer {
  margin: 0;
}
.docket-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.tools-gap {
  flex: 1;
}
/* the reply picked while adding the email */
.reply-context {
  margin-top: 10px;
  display: grid;
  gap: 8px;
}
.reply-pick {
  border: 0;
  margin: 0 0 14px;
  padding: 0;
  min-width: 0;
}
.reply-pick legend {
  padding: 0;
  margin-bottom: 6px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.reply-options {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
@media (max-width: 640px) {
  .reply-options {
    grid-template-columns: minmax(0, 1fr);
  }
}
.reply-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
  cursor: pointer;
  font-size: 13px;
}
.reply-option.selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, transparent);
}
.reply-option input {
  margin-top: 3px;
  flex-shrink: 0;
}
.reply-option span {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.reply-option small {
  font-size: 11.5px;
  color: var(--text-muted);
}
.reply-pick .authz {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 8px;
  font-size: 12.5px;
}
.reply-pick .authz input {
  margin-top: 2px;
}
.dir {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.entry.you .dir {
  color: var(--accent);
}
.entry.sentE .dir {
  color: var(--green);
}
.when {
  font-size: 12px;
  color: var(--text-faint);
}
@keyframes pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.4;
  }
}
.latest-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: var(--accent);
  color: var(--panel);
  border-radius: 999px;
  padding: 3px 12px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.msg,
.entry {
  scroll-margin-top: 70px;
}
/* the AI draft card: gradient hairline — the one signature flourish */
.msg.draft {
  border: 1px solid transparent;
  background:
    linear-gradient(var(--panel), var(--panel)) padding-box,
    linear-gradient(135deg, rgba(123, 135, 255, 0.55), rgba(74, 219, 192, 0.35)) border-box;
}
.msg.sent {
  border-color: rgba(61, 214, 140, 0.3);
  background:
    linear-gradient(rgba(61, 214, 140, 0.04), rgba(61, 214, 140, 0.04)),
    var(--panel);
}
.msg.is-new {
  animation: msg-flash 2.4s ease;
}
/* this draft is being written again: the rewrite above is about to take its place */
.msg.revising > :not(.df) {
  opacity: 0.55;
}
.revised-note {
  margin: 0 0 12px;
}
.kept-title {
  margin-top: 8px;
  font-weight: 600;
}
.kept {
  list-style: none;
  margin: 4px 0 0;
  padding: 0;
}
.kept li {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 4px 0;
}
.kept-text {
  min-width: 0;
  overflow-wrap: anywhere;
}
.kept-every {
  flex-shrink: 0;
}
.kept-done {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--green);
}
.kept-hint {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-muted);
}
@media (max-width: 520px) {
  .kept li {
    flex-direction: column;
    gap: 4px;
  }
}
@keyframes msg-flash {
  0% {
    box-shadow: 0 0 0 2px var(--accent);
  }
  60% {
    box-shadow: 0 0 0 2px var(--accent);
  }
  100% {
    box-shadow: 0 0 0 0 transparent;
  }
}
/* drafting skeleton */
.drafting-skeleton {
  border-style: dashed;
}
.drafting-text {
  font-size: 13.5px;
  line-height: 1.55;
}
.drafting-note {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--violet);
  margin: 6px 0 10px;
}
.shimmer-line {
  height: 11px;
  border-radius: 6px;
  margin-bottom: 8px;
  background: linear-gradient(
    90deg,
    rgba(123, 135, 255, 0.1) 25%,
    rgba(123, 135, 255, 0.25) 50%,
    rgba(123, 135, 255, 0.1) 75%
  );
  background-size: 200% 100%;
  animation: shimmer 1.4s infinite;
}
@keyframes shimmer {
  0% {
    background-position: 200% 0;
  }
  100% {
    background-position: -200% 0;
  }
}
.msg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 6px;
  flex-wrap: wrap;
}
.msg-badges {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.msg-badges .pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.msg-from {
  margin-bottom: 4px;
}
.msg-subject {
  font-size: 14.5px;
  margin-bottom: 8px;
}
.picked-files {
  margin: 0 0 10px;
  padding-left: 18px;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.eml-preview {
  margin: 0 0 10px;
  padding: 10px 12px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--bg-raised);
  font-size: 13px;
  display: grid;
  gap: 4px;
}
.eml-preview div {
  display: flex;
  gap: 10px;
}
.eml-preview dt {
  width: 58px;
  flex-shrink: 0;
  color: var(--text-faint);
}
.eml-preview dd {
  margin: 0;
  color: var(--text);
  word-break: break-word;
}
.draft-blanks {
  margin: 4px 0 10px;
}
.msg-body {
  font-family: inherit;
  font-size: 13.5px;
  line-height: 1.55;
  color: var(--text);
  word-break: break-word;
  margin: 0;
  background: var(--bg-raised);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  padding: 12px;
}
/* a long insurer email shows its first part, faded, with "Read the full email" below —
   never a scroll box inside the page */
.msg-body.clamped {
  max-height: 300px;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, #000 75%, transparent);
  mask-image: linear-gradient(to bottom, #000 75%, transparent);
}
/* v-html content is unscoped — style the rendered letter through :deep() */
.msg-body :deep(p:last-child),
.msg-body :deep(ul:last-child),
.msg-body :deep(ol:last-child) {
  margin-bottom: 0;
}
.msg-body :deep(strong) {
  font-weight: 700;
  color: var(--text);
}
.msg-body :deep(li) {
  margin-bottom: 4px;
}
.expand-toggle {
  margin-top: 6px;
}
.ai-read {
  display: flex;
  gap: 10px;
  margin-top: 10px;
  background: var(--accent-soft);
  border: 1px solid rgba(123, 135, 255, 0.25);
  border-radius: var(--radius-sm);
  padding: 10px 12px;
  font-size: 13px;
}
.ai-icon {
  color: var(--accent);
  flex-shrink: 0;
  margin-top: 2px;
}
.ai-label {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #a3abff;
  margin-bottom: 2px;
}
.msg-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
  flex-wrap: wrap;
}
.confirm-send {
  border-top: 1px solid var(--border-soft);
  padding-top: 12px;
}
.confirm-q {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
}
.confirm-q span {
  display: block;
  font-weight: 400;
  font-size: 12.5px;
  color: var(--text-muted);
}
.legal-note {
  font-size: 12px;
  font-weight: 600;
  color: var(--amber);
}
.msg-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.sent-toggle {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: -4px 0 14px;
  font-size: 12.5px;
  color: var(--text-muted);
  cursor: pointer;
}
.sent-toggle input {
  margin-top: 2px;
  flex-shrink: 0;
}
.sent-toggle b {
  color: var(--text);
}
.fwd-note {
  margin: -4px 0 8px;
  font-size: 12px;
}
</style>
