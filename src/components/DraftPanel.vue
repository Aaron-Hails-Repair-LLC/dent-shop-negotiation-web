<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { PenLine, Sparkles, X } from 'lucide-vue-next'
import { deleteFact, deleteStandingAnswer, getDraftQuestions, getStandingAnswers, streamDraft } from '@/api/negotiation'
import { ApiError } from '@/api/client'
import type { CaseDetail, DraftAnswer, DraftQuestion, DraftRequest, DraftVoice, StandingAnswer } from '@/api/types'
import { formatDateTime } from '@/utils/format'
import { useAuthStore } from '@/stores/auth'
import { useCaseReadOnly } from '@/utils/readOnly'
import { draftPreview } from '@/utils/draftPreview'
import { everyCaseWishes, saidByOwner, savedForEveryCaseVersion } from '@/utils/savedForEveryCase'
import DraftQuestions from '@/components/DraftQuestions.vue'
import AttachFiles from '@/components/AttachFiles.vue'
import { MAX_LETTER_NOTES, letterLabel, notesHint } from '@/utils/letterChoice'

const props = defineProps<{
  detail: CaseDetail
  /** The insurer email this letter answers, fixed by where the box was opened (under that
   *  email on the timeline, owner 2026-12-04). Left out: the box asks which email. */
  replyTo?: string
  /** The letter picked on the button that opened the box. */
  presetVoice?: DraftVoice
  /** Shown inside the timeline: a ✕ to close it. */
  closable?: boolean
}>()
const emit = defineEmits<{
  refresh: []
  counsel: []
  close: []
  /** the letter was written and saved */
  written: []
  /** mirrors the busy state so the timeline can show a "drafting" skeleton card */
  drafting: [busy: boolean]
}>()

const auth = useAuthStore()
const shopId = computed(() => auth.shopId as string)
const caseId = computed(() => props.detail.case.id)
/** The shop's plan ended: no new drafts (the letters already written stay readable). */
const readOnly = useCaseReadOnly()

const standing = ref<StandingAnswer[]>([])

async function loadStanding() {
  try {
    standing.value = await getStandingAnswers(shopId.value)
  } catch {
    standing.value = [] // an older API: nothing to manage
  }
}
watch(shopId, loadStanding, { immediate: true })
// Something was saved for every case from a rewritten draft ("Save for every case").
watch(savedForEveryCaseVersion, loadStanding)
// The note on a rewritten draft shows which of its wishes are saved for every case: it reads
// this list, so removing one here takes "Saved for every case" away there too.
watch(
  standing,
  (rows) => {
    everyCaseWishes.value = new Set(rows.filter((a) => !a.answer).map((a) => a.question.trim().toLowerCase()))
  },
  { immediate: true },
)

/** What the owner told the assistant about THIS case: answers to its questions, and what they
 *  said about an earlier letter (owner 2026-11-22: "remember for later letters in the same
 *  cases"). Every later letter on the case is written knowing these; removing one forgets it. */
const saidOnCase = computed(() =>
  // In the order they were said: the API sorts facts by their date, and everything said on
  // one day shares it.
  [...props.detail.facts]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .flatMap((f) => {
      // Removed a moment ago: gone from the list at once, before the case has reloaded.
      if (removedSaid.value.has(f.id)) return []
      const text = saidByOwner(f)
      return text === null ? [] : [{ id: f.id, text }]
    }),
)
const removingSaid = ref<string | null>(null)
const removedSaid = ref<Set<string>>(new Set())
/** A removal that failed is said next to the list it was pressed in. */
const savedError = ref<string | null>(null)
const saidSummary = ref<HTMLElement | null>(null)
const standingSummary = ref<HTMLElement | null>(null)
/** The pressed Remove button goes away with its row: keyboard focus moves to the list's heading
 *  instead of being dropped to the top of the page. */
function focusSoon(el: () => HTMLElement | null) {
  void nextTick(() => el()?.focus())
}
async function removeSaid(id: string) {
  if (readOnly.value || removingSaid.value) return
  removingSaid.value = id
  savedError.value = null
  try {
    await deleteFact(shopId.value, caseId.value, id)
  } catch (e) {
    // Already gone (removed in another tab, or pressed twice): that is what was asked for.
    if (!(e instanceof ApiError && e.status === 404)) {
      savedError.value = e instanceof ApiError ? e.message : 'That could not be removed. Try again.'
      removingSaid.value = null
      return
    }
  }
  removedSaid.value = new Set(removedSaid.value).add(id)
  removingSaid.value = null
  emit('refresh')
  focusSoon(() => saidSummary.value)
}

async function removeStanding(id: string) {
  savedError.value = null
  try {
    await deleteStandingAnswer(shopId.value, id)
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) {
      savedError.value = e instanceof ApiError ? e.message : 'That could not be removed. Try again.'
      return
    }
  }
  standing.value = standing.value.filter((a) => a.id !== id)
  focusSoon(() => standingSummary.value)
}

/** Who the letter is from. Nothing is picked until the owner picks (owner 2026-12-02: "it's
 *  confusing if we need to draft a customer letter or shop letter, that should be a selection
 *  before you click write letter"). */
const voice = ref<DraftVoice | null>(props.presetVoice ?? null)
watch(
  () => props.presetVoice,
  (v) => {
    if (v) voice.value = v
  },
)
const customerAuthorized = ref(false)
/** The owner's notes for this letter (sent as `instructions`). */
const instructions = ref('')
/** Case documents the assistant reads with this letter (owner 2026-12-02). */
const files = ref<string[]>([])
const notesBox = ref<HTMLTextAreaElement | null>(null)
const notesTooLong = computed(() => instructions.value.length > MAX_LETTER_NOTES)
const notesNote = computed(() => notesHint(instructions.value.length))
/** The notes box grows with what is typed or pasted, up to 60% of the window, then scrolls. */
function growNotes() {
  const el = notesBox.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight + 2}px`
}
/** Several boxes can be open on one page (one per email): their ids must differ. */
const notesId = `draft-notes-${props.replyTo ?? 'new'}`
const replyToMessageId = ref(props.replyTo ?? '')

const inboundMessages = computed(() =>
  props.detail.messages
    .filter((m) => m.kind === 'Inbound')
    .sort((a, b) => (b.occurredAt ?? b.createdAt).localeCompare(a.occurredAt ?? a.createdAt)),
)

// Default to replying to the newest insurer email — the common case. Tracks new arrivals;
// a deliberate "Latest context" pick survives refreshes of the same message list.
watch(
  () => inboundMessages.value[0]?.id,
  (newest, previous) => {
    if (!newest || props.replyTo) return
    if (!replyToMessageId.value || replyToMessageId.value === previous) {
      replyToMessageId.value = newest
    }
  },
  { immediate: true },
)

const isLitigation = computed(() => props.detail.case.status === 'Litigation')

const busy = ref(false)
/** 'checking' = asking the server what the letter needs; 'drafting' = writing it */
const step = ref<'checking' | 'drafting' | null>(null)
const error = ref<string | null>(null)
/** Pre-draft questions waiting for the owner; the request they belong to rides along. */
const pending = ref<{ questions: DraftQuestion[]; request: DraftRequest } | null>(null)

watch(voice, (v) => {
  if (v !== 'Customer') customerAuthorized.value = false
})

const canSubmit = computed(() => {
  if (busy.value || isLitigation.value || readOnly.value) return false
  if (voice.value === null) return false
  if (voice.value === 'Customer' && !customerAuthorized.value) return false
  if (notesTooLong.value) return false
  return true
})

// No tone picker: tone is omitted so the assistant reads the escalation ladder and picks
// the tier the facts support. Its choice comes back as the badge on the draft card.
// Two steps (owner decision 2026-10-03): first the assistant asks up to 3 questions about
// facts the letter needs, then it writes a letter with no [BLANKS] in it.
/** The letter as the panel shows it right now. Read again when the answers go in, so a
 *  voice (or reply-to, or instruction) changed while the questions were open is the one
 *  the letter is written in — the questions are about facts, not about who signs. */
function currentRequest(): DraftRequest {
  return {
    voice: voice.value ?? 'Shop',
    customerAuthorized: customerAuthorized.value,
    replyToMessageId: replyToMessageId.value || null,
    instructions: instructions.value.trim() || null,
    ...(files.value.length ? { documentIds: [...files.value] } : {}),
  }
}

/** What the buttons write: the voice is named on them so nobody drafts the wrong one. */
const letterName = computed(() => letterLabel(voice.value))

async function generate() {
  if (readOnly.value || !canSubmit.value) return
  const request = currentRequest()
  busy.value = true
  step.value = 'checking'
  error.value = null
  pending.value = null
  let questions: DraftQuestion[] = []
  try {
    questions = await getDraftQuestions(shopId.value, caseId.value, request)
  } catch (e) {
    // A refusal (litigation, no authorization, usage cap) is the draft's refusal too — show
    // it. Anything else (an older API, a hiccup) just drafts without questions.
    if (e instanceof ApiError && [400, 402, 403, 429].includes(e.status)) {
      error.value = e.message
      busy.value = false
      step.value = null
      return
    }
  }
  if (questions.length) {
    pending.value = { questions, request }
    busy.value = false
    step.value = null
    return
  }
  await write(request, [])
}

async function write(request: DraftRequest, answers: DraftAnswer[]) {
  if (readOnly.value) return
  busy.value = true
  step.value = 'drafting'
  emit('drafting', true)
  error.value = null
  try {
    draftPreview.value = ''
    const result = await streamDraft(shopId.value, caseId.value, { ...request, answers }, (text) => {
      draftPreview.value += text
    })
    instructions.value = ''
    files.value = []
    void nextTick(growNotes)
    pending.value = null
    if (result.recommendsCounsel) emit('counsel')
    if (answers.some((a) => a.always)) void loadStanding()
    emit('refresh')
    emit('written')
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : 'Draft generation failed.'
  } finally {
    draftPreview.value = ''
    busy.value = false
    step.value = null
    emit('drafting', false)
  }
}

function answer(answers: DraftAnswer[]) {
  if (!pending.value || !canSubmit.value) return
  void write(currentRequest(), answers)
}
</script>

<template>
  <section class="card draft-panel">
    <div class="panel-title">
      <span><PenLine :size="13" class="title-icon" /> {{ replyTo ? 'Reply to this email' : 'Generate new correspondence' }}</span>
      <button v-if="closable && !busy" type="button" class="btn btn-ghost btn-sm close-x" aria-label="Close" @click="emit('close')">
        <X :size="14" />
      </button>
    </div>

    <div v-if="isLitigation" class="notice-amber">
      This case is in litigation — the assistant no longer drafts correspondence. Your attorney
      handles communication from here.
    </div>

    <div v-else-if="readOnly" class="notice-amber">
      Your DSM Negotiator plan has ended, so new drafts are off. The letters on this case stay
      here to read and copy.
      <RouterLink to="/upgrade">Renew to draft again</RouterLink>
    </div>

    <template v-else>
      <div v-if="!detail.case.state" class="notice-amber no-playbook">
        This case has no state yet, so drafts won’t cite any state law. Set the
        <strong>State</strong> in Case details and the letters can cite it.
      </div>

      <div v-else-if="!detail.hasPlaybook" class="notice-amber no-playbook">
        No attorney-reviewed citations for <strong>{{ detail.case.state }}</strong> yet — drafts
        will argue from your documented facts but won’t cite statutes. State law coverage is
        expanding.
      </div>

      <div v-if="detail.hasPlaybook && detail.playbookPendingReview" class="notice-amber no-playbook">
        <strong>{{ detail.case.state }}</strong> citations were checked against the official text
        but haven't had attorney review yet. Read them before you send.
      </div>

      <details v-if="saidOnCase.length" class="standing said-on-case">
        <summary ref="saidSummary">Saved for this case ({{ saidOnCase.length }})</summary>
        <p class="standing-hint">What you told the assistant about this case. Every letter on it is written knowing these.</p>
        <ul>
          <li v-for="f in saidOnCase" :key="f.id">
            <span>{{ f.text }}</span>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="readOnly || removingSaid !== null"
              @click="removeSaid(f.id)"
            >
              Remove
            </button>
          </li>
        </ul>
      </details>

      <details v-if="standing.length" class="standing">
        <summary ref="standingSummary">Saved for every case ({{ standing.length }})</summary>
        <ul>
          <li v-for="a in standing" :key="a.id">
            <!-- an answer true of every car has a question; a wish for every letter is one sentence -->
            <span>{{ a.question }} <strong v-if="a.answer">{{ a.answer }}</strong></span>
            <button type="button" class="btn btn-ghost btn-sm" :disabled="readOnly" @click="removeStanding(a.id)">
              Remove
            </button>
          </li>
        </ul>
      </details>

      <p v-if="savedError" class="error-text" role="alert">{{ savedError }}</p>

      <!-- the owner's copy, verbatim (2026-08-24 feedback) -->
      <div v-if="!replyTo" class="auto-tone">
        <Sparkles :size="13" class="auto-tone-icon" />
        <span
          >Use the prebuilt messages in Documents or generate new correspondence for the claim —
          reply as the shop, or send your customer the response they need to tell their insurance
          representative.</span
        >
      </div>

      <!-- 1. who the letter is from: nothing picked until the owner picks -->
      <fieldset class="voice-pick">
        <legend class="group-label">1. Which letter?</legend>
        <div class="voice-options">
          <label class="voice-option" :class="{ selected: voice === 'Shop' }">
            <input v-model="voice" type="radio" :name="`${notesId}-voice`" value="Shop" />
            <span class="vo-text">
              <span class="vo-title">Shop letter</span>
              <span class="vo-sub">From your shop to the adjuster</span>
            </span>
          </label>
          <label class="voice-option" :class="{ selected: voice === 'Customer' }">
            <input v-model="voice" type="radio" :name="`${notesId}-voice`" value="Customer" />
            <span class="vo-text">
              <span class="vo-title">Customer letter</span>
              <span class="vo-sub">For your customer to send in their own name</span>
            </span>
          </label>
        </div>
        <label v-if="voice === 'Customer'" class="authz">
          <input v-model="customerAuthorized" type="checkbox" />
          <span>The customer authorized a letter in their name <em>(required)</em></span>
        </label>
      </fieldset>

      <!-- reply to -->
      <label v-if="inboundMessages.length && !replyTo" class="field reply-to">
        <span>2. Replying to</span>
        <select v-model="replyToMessageId">
          <option value="">Latest context — no specific message</option>
          <option v-for="m in inboundMessages" :key="m.id" :value="m.id">
            {{ formatDateTime(m.occurredAt ?? m.createdAt) }} — {{ m.subject }}
          </option>
        </select>
      </label>

      <!-- notes + files for this letter (owner 2026-12-02) -->
      <div class="field notes">
        <label :for="notesId">{{ inboundMessages.length && !replyTo ? '3.' : '2.' }} Notes for this letter (optional)</label>
        <textarea
          :id="notesId"
          ref="notesBox"
          v-model="instructions"
          rows="3"
          :aria-describedby="`${notesId}-hint`"
          placeholder="Anything the letter must say or use, e.g. “Cite the 12 days of storage since June 20. The tow bill was $150.”"
          @input="growNotes"
        />
        <p
          :id="`${notesId}-hint`"
          class="notes-hint"
          :class="{ over: notesTooLong }"
          :role="notesTooLong ? 'alert' : undefined"
        >
          {{ notesNote ?? 'Attach the insurer’s valuation, photos or receipts and the assistant reads them for this letter.' }}
        </p>
        <AttachFiles
          :id="`${notesId}-files`"
          v-model="files"
          :documents="detail.documents"
          :case-id="caseId"
          :disabled="busy"
          @uploaded="emit('refresh')"
        />
      </div>

      <p v-if="error" class="error-text">{{ error }}</p>

      <DraftQuestions
        v-if="pending"
        :key="pending.questions.map((q) => q.question).join('|')"
        :questions="pending.questions"
        :busy="busy"
        :letter-name="letterName"
        :blocked="!canSubmit"
        class="questions"
        @submit="answer"
      />
      <template v-else>
        <button class="btn btn-primary generate" :disabled="!canSubmit" @click="generate">
          <span v-if="busy" class="spinner"></span>
          {{
            step === 'checking'
              ? 'Checking what the letter needs…'
              : busy
                ? 'Drafting…'
                : voice
                  ? `Write ${letterName}`
                  : 'Write letter'
          }}
        </button>
        <p v-if="!voice && !busy" class="pick-first">Pick shop letter or customer letter first.</p>
      </template>
      <button v-if="pending && !busy" class="btn btn-ghost btn-sm cancel" @click="pending = null">
        Cancel
      </button>

      <p class="faint disclaimer">
        DSM Negotiator is software, not a law firm, and drafts are not legal advice. You review, edit, and send all
        correspondence yourself. For advice on a particular claim, talk to a lawyer licensed in your state.
      </p>
    </template>
  </section>
</template>

<style scoped>
.draft-panel {
  display: flex;
  flex-direction: column;
}
.draft-panel > .panel-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.close-x {
  margin: -6px -6px -6px 0;
}
.title-icon {
  vertical-align: -2px;
  margin-right: 4px;
}
.group-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin: 8px 0 6px;
}
.auto-tone {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
  background: var(--bg-raised);
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-muted);
  margin-bottom: 4px;
}
.auto-tone-icon {
  color: var(--violet);
  flex-shrink: 0;
  margin-top: 2px;
}
.voice-pick {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.voice-pick legend {
  padding: 0;
}
.voice-options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.voice-option {
  flex: 1 1 150px;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
  cursor: pointer;
  background: var(--bg-raised);
  font-size: 13px;
  font-weight: 600;
}
.voice-option.selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.authz {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-muted);
  margin-top: 8px;
  line-height: 1.4;
}
.authz input {
  margin-top: 2px;
}
.authz em {
  color: var(--amber);
  font-style: normal;
}
.voice-option input {
  margin-top: 3px;
}
.vo-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.vo-sub {
  font-size: 12px;
  font-weight: 400;
  color: var(--text-muted);
  line-height: 1.35;
}
.reply-to {
  margin-top: 12px;
}
.notes {
  margin-top: 12px;
}
.notes > label {
  display: block;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  margin-bottom: 4px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.notes textarea {
  width: 100%;
  resize: vertical;
  max-height: 60vh;
  overflow-y: auto;
}
.notes-hint {
  margin: 4px 0 8px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--text-muted);
}
.notes-hint.over {
  color: var(--danger);
}
.pick-first {
  margin: 6px 0 0;
  font-size: 12px;
  text-align: center;
  color: var(--text-muted);
}
.field {
  margin-top: 4px;
}
.no-playbook {
  margin-bottom: 8px;
  font-size: 12.5px;
  line-height: 1.45;
}
.standing {
  margin-bottom: 8px;
  font-size: 12.5px;
  line-height: 1.45;
}
.standing summary {
  cursor: pointer;
  font-weight: 600;
}
.standing-hint {
  margin: 4px 0 0;
  color: var(--text-muted);
}
.standing li span {
  min-width: 0;
  overflow-wrap: anywhere;
}
.standing ul {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
}
.standing li {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 0;
}
.generate {
  width: 100%;
  justify-content: center;
  margin-top: 6px;
}
.questions {
  margin-top: 8px;
}
.cancel {
  align-self: center;
  margin-top: 6px;
}
.disclaimer {
  margin-top: 10px;
  text-align: center;
}
</style>
