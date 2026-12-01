<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowLeft, AlertTriangle, X, PenLine, SearchX, Sparkles, Trash2 } from 'lucide-vue-next'
import { deleteCase, getCase, getGeneratedDocs, setCaseStatus } from '@/api/negotiation'
import { ApiError } from '@/api/client'
import type { CaseDetail, CaseStatus, GeneratedDocs } from '@/api/types'
import { centsToUsd, usd } from '@/utils/format'
import { useAuthStore } from '@/stores/auth'
import { useEntitlementStore } from '@/stores/entitlement'
import { provideCaseReadOnly } from '@/utils/readOnly'
import StatusPill from '@/components/StatusPill.vue'
import CaseSidebar from '@/components/CaseSidebar.vue'
import InvoiceCard from '@/components/InvoiceCard.vue'
import LetterColumns from '@/components/LetterColumns.vue'
import TimelinePanel from '@/components/TimelinePanel.vue'
import DraftPanel from '@/components/DraftPanel.vue'
import AskAiPanel from '@/components/AskAiPanel.vue'
import DtpLink from '@/components/DtpLink.vue'
import { startWorkspaceTour, workspaceTourSeen } from '@/tour'
import { setTitle } from '@/router'

const props = defineProps<{ id: string }>()

const auth = useAuthStore()
const ent = useEntitlementStore()
const route = useRoute()
const router = useRouter()

/* The shop's DSM Negotiator plan ended: its cases, letters and PDFs stay readable, but the
   API refuses every write (audit 2026-10-26 #10). Every panel below reads this and hides or
   disables what would write; the banner in App.vue says why. */
const readOnly = computed(() => ent.readOnly)
provideCaseReadOnly(readOnly)

const detail = ref<CaseDetail | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)
/** The case doesn't exist (or isn't this shop's) — a real page, not "Request failed (404)". */
const notFound = ref(false)
const counselBanner = ref(false)
// True while DraftPanel has a draft in flight — the timeline shows its skeleton card.
const externalDrafting = ref(false)

/* The generated documents (letters + the computed invoice) load here, not in a panel:
   the header's recovery balance and both tabs read from the same result. */
const docs = ref<GeneratedDocs | null>(null)
const docsLoading = ref(true)
const docsError = ref<string | null>(null)

/* Reloads overlap (an invoice save's refresh, a sidebar edit, the day-change refresh, Retry,
   another case opened). Each takes a turn when it starts and only the newest turn's documents
   — or error — land: an earlier, slower reload can't put back an older invoice (or another
   case's), nor tell the invoice card its save's refresh failed while that one is still on
   its way. */
let docsTurn = 0
async function loadDocs(turn = ++docsTurn) {
  if (!auth.shopId || !detail.value || turn !== docsTurn) return
  docsError.value = null
  try {
    const next = await getGeneratedDocs(auth.shopId, props.id)
    if (turn === docsTurn) docs.value = next
  } catch (e) {
    if (turn === docsTurn) docsError.value = e instanceof ApiError ? e.message : 'Could not generate the documents.'
  } finally {
    if (turn === docsTurn) docsLoading.value = false
  }
}

/* The case read follows the same rule with its own turns: a save's refresh, a status change
   or another case opened can overlap, and only the newest read's case — or error — lands, so
   a slower earlier read can't put back the case as it was before a save, or the previous
   case. (Own turns: a documents Retry mid-read must not drop the case it is reading.) */
let caseTurn = 0
async function load(showSpinner = false) {
  if (!auth.shopId) return
  const turn = ++caseTurn
  // Taken now, not after the case loads: from here on this reload's documents are the newest.
  const docsTurnNow = ++docsTurn
  if (showSpinner) loading.value = true
  error.value = null
  notFound.value = false
  try {
    const next = await getCase(auth.shopId, props.id)
    if (turn !== caseTurn) return
    detail.value = next
    setTitle(next.case.title)
  } catch (e) {
    if (turn !== caseTurn) return
    if (e instanceof ApiError && (e.status === 404 || e.status === 400)) {
      notFound.value = true
      detail.value = null
      setTitle('Case not found')
    } else error.value = e instanceof ApiError ? e.message : 'Could not load the case.'
  } finally {
    if (turn === caseTurn) loading.value = false
  }
  // Fee edits, customer link, intake (adjuster name reaches the greeting) all land in
  // the letters immediately.
  if (detail.value) void loadDocs(docsTurnNow)
}

function refresh() {
  load(false)
}

function onCounsel() {
  counselBanner.value = true
}

/* ---------- tabs ---------- */

// The active tab lives in the URL (?tab=negotiation, ?tab=ask) so a reload, a shared link or
// the back button returns to it.
type Tab = 'case' | 'nego' | 'ask'
const tabFromQuery = (): Tab =>
  route.query.tab === 'negotiation' ? 'nego' : route.query.tab === 'ask' ? 'ask' : 'case'
const tab = ref<Tab>(tabFromQuery())
watch(tab, (t) => {
  const want = t === 'nego' ? 'negotiation' : t === 'ask' ? 'ask' : undefined
  if (route.query.tab === want) return
  const query = { ...route.query }
  if (want) query.tab = want
  else delete query.tab
  void router.replace({ query })
})
watch(
  () => route.query.tab,
  () => (tab.value = tabFromQuery()),
)

/* ---------- case status: open → settled / closed (NEG-8) ---------- */
const STATUSES: CaseStatus[] = ['Open', 'Settled', 'Closed', 'Litigation']
const canManage = computed(
  () => !readOnly.value && ['owner', 'manager', 'admin'].includes((auth.role ?? '').toLowerCase()),
)
/** Delete is owner/manager only (the API enforces it). Soft: restorable from the list for 30 days. */
const canDelete = computed(
  () => !readOnly.value && ['owner', 'manager'].includes((auth.role ?? '').toLowerCase()),
)
/* A delete or status change can still be running when the user opens another case (back and
   forward) or leaves the workspace. Each case opened takes a turn; a request started under an
   earlier turn lands nowhere — no error, busy state or select on the case the user is looking
   at now. Its success still counts when the user is back on that same case (A → B → A): the
   case is re-read, or a deleted one leaves for the list. */
let openTurn = 0
let mounted = true
const stillShowing = (caseId: string) => mounted && props.id === caseId
const deleting = ref(false)
async function onDelete() {
  if (!detail.value || deleting.value) return
  const ok = window.confirm(
    `Delete "${detail.value.case.title}"?\n\nIt disappears from the list now. You can restore it from "Recently deleted" for 30 days; after that it and its documents are erased.`,
  )
  if (!ok) return
  const turn = openTurn
  const caseId = props.id
  deleting.value = true
  statusError.value = null
  try {
    await deleteCase(auth.shopId!, caseId)
    if (stillShowing(caseId)) router.push({ name: 'cases' })
  } catch (err) {
    if (turn !== openTurn) return
    statusError.value = err instanceof ApiError ? err.message : 'Could not delete the case.'
    deleting.value = false
  }
}
const statusBusy = ref(false)
const statusError = ref<string | null>(null)
async function onStatus(e: Event) {
  const select = e.target as HTMLSelectElement
  const next = select.value as CaseStatus
  if (!detail.value || next === detail.value.case.status) return
  if (next === 'Litigation' && !window.confirm('Mark this case as in litigation? The assistant stops drafting correspondence for it — your attorney takes over.')) {
    select.value = detail.value.case.status
    return
  }
  const turn = openTurn
  const caseId = props.id
  statusBusy.value = true
  statusError.value = null
  try {
    await setCaseStatus(auth.shopId!, caseId, next)
    if (stillShowing(caseId)) await load(false)
  } catch (err) {
    if (turn !== openTurn) return
    statusError.value = err instanceof ApiError ? err.message : 'Could not change the status.'
    if (detail.value) select.value = detail.value.case.status
  } finally {
    if (turn === openTurn) statusBusy.value = false
  }
}

/** Phones: the draft panel sits below the whole timeline — one tap takes you there. */
function jumpToDraft() {
  const el = document.getElementById('draft-panel')
  el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  el?.querySelector<HTMLElement>('textarea, select, button')?.focus({ preventScroll: true })
}
const invoice = computed(() => docs.value?.invoice ?? null)

// The header's balance is the one the invoice card shows: the server's invoice (what the
// PDF and letters print), or the card's preview while an edit is on its way to the server.
const liveTotal = ref<number | null>(null)
// The invoice card names exactly why storage bills nothing ($0 rate, end before start…).
const storageIssue = ref<string | null>(null)
const heroTotal = computed(() => liveTotal.value ?? invoice.value?.total ?? null)
const accruing = computed(
  () =>
    detail.value !== null &&
    invoice.value !== null &&
    invoice.value.storageDays > 0 &&
    !detail.value.storageEndDate &&
    invoice.value.storagePerDay > 0,
)

// The tour walks both tabs — it switches them through this event.
function onTabEvent(e: Event) {
  tab.value = (e as CustomEvent<Tab>).detail
}

onMounted(async () => {
  window.addEventListener('dsm-neg-ws-tab', onTabEvent)
  await load(true)
  // First case ever opened: tour the workspace once its panels are mounted.
  if (detail.value && !workspaceTourSeen()) setTimeout(startWorkspaceTour, 600)
})
onBeforeUnmount(() => {
  window.removeEventListener('dsm-neg-ws-tab', onTabEvent)
  // A delete still running mustn't send the user to the list from wherever they went.
  openTurn++
  mounted = false
})
watch(
  () => route.params.id,
  (id, prev) => {
    if (!id || id === prev) return
    tab.value = tabFromQuery()
    // Another case: nothing of the previous one stays. Its documents would otherwise fill the
    // invoice card, the letters and the header balance until this case's arrive, and a draft
    // it left running (its panel is gone, so it never reports the end) would keep a drafting
    // card on this timeline. A delete or status change still running for it lands nowhere.
    openTurn++
    detail.value = null
    docs.value = null
    docsLoading.value = true
    docsError.value = null
    counselBanner.value = false
    statusError.value = null
    statusBusy.value = false
    deleting.value = false
    externalDrafting.value = false
    load(true)
  },
)
</script>

<template>
  <div class="workspace-page">
    <div class="glow" aria-hidden="true"></div>

    <div v-if="loading" class="center-state muted"><span class="spinner"></span> Loading case…</div>

    <div v-else-if="notFound" class="center-state not-found">
      <SearchX :size="34" class="muted" />
      <h1>Case not found</h1>
      <p class="muted">This case doesn't exist, was removed, or belongs to a different shop.</p>
      <RouterLink to="/" class="btn btn-primary"><ArrowLeft :size="14" /> Back to your cases</RouterLink>
    </div>

    <div v-else-if="error" class="center-state">
      <p class="error-text">{{ error }}</p>
      <RouterLink to="/" class="btn"><ArrowLeft :size="14" /> Back to cases</RouterLink>
    </div>

    <template v-else-if="detail">
      <header class="casehead">
        <div class="casehead-left">
          <RouterLink to="/" class="crumb"><ArrowLeft :size="13" /> Cases</RouterLink>
          <h1>{{ detail.case.title }}</h1>
          <DtpLink :claim-id="detail.claimId" :customer-name="detail.case.customerName ?? detail.case.title" />
          <div class="chips">
            <label v-if="canManage" class="status-select" title="Case status">
              <span class="sr-only">Case status</span>
              <select
                :value="detail.case.status"
                :disabled="statusBusy"
                :class="`st-${detail.case.status.toLowerCase()}`"
                @change="onStatus"
              >
                <option v-for="st in STATUSES" :key="st" :value="st">{{ st }}</option>
              </select>
            </label>
            <StatusPill v-else :status="detail.case.status" />
            <span v-if="detail.case.insurerName" class="chip">
              Insurer <b>{{ detail.case.insurerName }}</b>
            </span>
            <span v-if="detail.case.insurerClaimNumber" class="chip">
              Claim <b class="mono">{{ detail.case.insurerClaimNumber }}</b>
            </span>
            <span v-if="detail.case.state" class="chip">
              State <b>{{ detail.case.state }}</b>
            </span>
            <button v-if="canDelete" class="btn btn-ghost btn-sm delete-case" :disabled="deleting"
              title="Delete this case (restorable for 30 days)" @click="onDelete">
              <Trash2 :size="13" /> {{ deleting ? 'Deleting…' : 'Delete case' }}
            </button>
          </div>
        </div>
        <div class="balance">
          <div class="lbl">Total recovery balance</div>
          <div class="amt mono">{{ heroTotal !== null ? usd(heroTotal) : '—' }}</div>
          <div class="basis">
            From the Total Loss Invoice: fees + storage + tax.
            <template v-if="detail.case.invoiceTotalCents > 0">
              <br />Repair estimate {{ centsToUsd(detail.case.invoiceTotalCents) }} is tracked separately.
            </template>
          </div>
          <span v-if="accruing" class="accruing">
            <span class="dot"></span>Accruing · {{ usd(invoice!.storagePerDay) }}/day
          </span>
          <span v-else-if="invoice && storageIssue" class="accruing off">
            Storage not accruing — {{ storageIssue }}
          </span>
        </div>
      </header>

      <p v-if="statusError" class="error-text">{{ statusError }}</p>

      <div v-if="counselBanner" class="counsel-banner">
        <AlertTriangle :size="17" />
        <p>
          <strong>Consider retaining counsel.</strong> Based on the insurer's conduct in this case,
          the assistant recommends having an attorney review it before you escalate further.
        </p>
        <button class="btn btn-ghost btn-sm" @click="counselBanner = false"><X :size="14" /></button>
      </div>

      <div class="tabs" role="tablist">
        <button
          class="tab"
          role="tab"
          :aria-selected="tab === 'case'"
          @click="tab = 'case'"
        >
          Case &amp; documents
        </button>
        <button
          class="tab"
          role="tab"
          :aria-selected="tab === 'nego'"
          @click="tab = 'nego'"
        >
          Negotiation
          <span v-if="detail.messages.length" class="count">{{ detail.messages.length }}</span>
        </button>
        <button
          class="tab"
          role="tab"
          :aria-selected="tab === 'ask'"
          @click="tab = 'ask'"
        >
          <Sparkles :size="14" aria-hidden="true" /> Ask AI
        </button>
      </div>

      <!-- Tab 1 · case & documents (v-show keeps both tabs mounted so the tour and
           in-flight edits survive switching) -->
      <section v-show="tab === 'case'" class="tabpanel">
        <div class="casegrid">
          <CaseSidebar data-tour="ws-sidebar" :detail="detail" @refresh="refresh" />
          <div data-tour="ws-documents" class="docs-col">
            <InvoiceCard
              v-model:live-total="liveTotal"
              v-model:storage-issue="storageIssue"
              :detail="detail"
              :invoice="invoice"
              :refresh-error="docsError"
              @refresh="refresh"
            />
            <LetterColumns :docs="docs" :loading="docsLoading" :error="docsError" :case-id="props.id" @reload="loadDocs()" />
          </div>
        </div>
      </section>

      <!-- Tab 2 · negotiation -->
      <section v-show="tab === 'nego'" class="tabpanel">
        <button v-if="detail.case.status !== 'Litigation' && !readOnly" type="button" class="btn jump-draft" @click="jumpToDraft">
          <PenLine :size="14" /> Generate new correspondence
        </button>
        <div class="nego-grid">
          <TimelinePanel
            data-tour="ws-timeline"
            :detail="detail"
            :external-drafting="externalDrafting"
            @refresh="refresh"
            @counsel="onCounsel"
          />
          <DraftPanel
            id="draft-panel"
            data-tour="ws-draft"
            class="nego-right"
            :detail="detail"
            @refresh="refresh"
            @counsel="onCounsel"
            @drafting="externalDrafting = $event"
          />
        </div>
      </section>

      <!-- Tab 3 · Ask AI: advice on this case, with the case's files (owner 2026-11-26) -->
      <section v-show="tab === 'ask'" class="tabpanel">
        <AskAiPanel :detail="detail" :active="tab === 'ask'" @refresh="refresh" />
      </section>
    </template>
  </div>
</template>

<style scoped>
.workspace-page {
  position: relative;
  width: 100%;
  max-width: 1240px;
  margin: 0 auto;
  padding: 8px 28px 70px;
}
/* one quiet flourish — an ambient glow behind the header */
.glow {
  position: absolute;
  inset: 0 0 auto;
  height: 380px;
  pointer-events: none;
  background: radial-gradient(600px 240px at 78% 0%, rgba(94, 106, 210, 0.14), transparent 70%);
}
.center-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 80px 20px;
}

/* ---------- case header ---------- */
.casehead {
  position: relative;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 32px;
  padding: 26px 0 24px;
  flex-wrap: wrap;
}
.crumb {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  color: var(--text-faint);
  margin-bottom: 8px;
}
.crumb:hover {
  color: var(--text-muted);
  text-decoration: none;
}
.casehead h1 {
  font-size: 26px;
  font-weight: 650;
  letter-spacing: -0.022em;
  line-height: 1.15;
  text-wrap: balance;
  margin-bottom: 10px;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.delete-case {
  color: var(--text-muted);
}
.delete-case:hover:not(:disabled) {
  color: var(--danger, #d14343);
  border-color: var(--danger, #d14343);
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 3px 12px;
  font-size: 12.5px;
  color: var(--text-muted);
  background: var(--panel);
}
.chip b {
  color: var(--text);
  font-weight: 500;
}
.balance {
  text-align: right;
}
.balance .lbl {
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.13em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.balance .amt {
  font-size: 44px;
  font-weight: 650;
  letter-spacing: -0.035em;
  line-height: 1.1;
  font-family: var(--font);
  font-variant-numeric: tabular-nums;
}
.balance .basis {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-faint);
}
.accruing {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  margin-top: 7px;
  border: 1px solid rgba(61, 214, 140, 0.35);
  border-radius: 999px;
  background: var(--green-soft);
  color: var(--green);
  font-size: 12px;
  font-weight: 600;
  padding: 3px 12px;
}
.accruing.off {
  border-color: rgba(245, 166, 35, 0.35);
  background: var(--amber-soft);
  color: var(--amber);
}
.accruing .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--green);
  animation: pulse 2.2s infinite;
}
@keyframes pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}
@media (prefers-reduced-motion: reduce) {
  .accruing .dot {
    animation: none;
  }
}
@media (max-width: 860px) {
  .balance {
    text-align: left;
  }
}

.counsel-banner {
  display: flex;
  align-items: center;
  gap: 12px;
  background: var(--amber-soft);
  border: 1px solid rgba(245, 166, 35, 0.5);
  border-radius: var(--radius);
  color: var(--amber);
  padding: 12px 16px;
  margin-bottom: 14px;
  font-size: 13.5px;
}
.counsel-banner p {
  flex: 1;
}

/* ---------- tabs ---------- */
.tabs {
  position: relative;
  display: flex;
  gap: 4px;
  border-bottom: 1px solid var(--border-soft);
  margin-bottom: 28px;
  /* three tabs on a 320px phone: scroll the strip, never the page */
  overflow-x: auto;
  scrollbar-width: none;
}
.tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  flex-shrink: 0;
  appearance: none;
  background: none;
  border: none;
  cursor: pointer;
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-muted);
  padding: 9px 16px 11px;
  position: relative;
  letter-spacing: -0.005em;
  transition: color 0.12s;
}
.tab:hover {
  color: var(--text);
}
.tab:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
  border-radius: 6px;
}
.tab[aria-selected='true'] {
  color: var(--text);
}
.tab[aria-selected='true']::after {
  content: '';
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: -1px;
  height: 2px;
  border-radius: 2px;
  background: var(--accent);
}
.tab .count {
  margin-left: 1px;
  font-size: 11.5px;
  font-weight: 650;
  color: var(--text-faint);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 1px 7px;
}
.tab[aria-selected='true'] .count {
  color: var(--accent);
  border-color: rgba(123, 135, 255, 0.45);
}

/* ---------- tab 1 layout ---------- */
.casegrid {
  display: grid;
  grid-template-columns: 330px minmax(0, 1fr);
  gap: 24px;
  align-items: start;
}
.casegrid > * {
  min-width: 0;
}
.docs-col {
  display: flex;
  flex-direction: column;
  gap: 28px;
  min-width: 0;
}
@media (max-width: 1000px) {
  /* minmax(0, …): a plain 1fr track grows to its longest unbreakable content (a long
     document label), pushing the whole tab wider than the phone (NEG-2). */
  .casegrid {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* ---------- case not found ---------- */
.not-found h1 {
  font-size: 22px;
  font-weight: 650;
}
.not-found p {
  max-width: 380px;
  text-align: center;
}

/* ---------- status ---------- */
.status-select select {
  width: auto;
  padding: 3px 28px 3px 12px;
  border-radius: 999px;
  font-size: 12.5px;
  font-weight: 600;
}
.status-select .st-open { color: var(--accent); }
.status-select .st-settled { color: var(--green); }
.status-select .st-litigation { color: var(--danger); }
.status-select .st-closed { color: var(--text-muted); }
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

/* ---------- tab 2 layout ---------- */
.jump-draft {
  display: none;
  width: 100%;
  justify-content: center;
  margin-bottom: 16px;
}
#draft-panel {
  scroll-margin-top: 70px;
}
.nego-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: 24px;
  align-items: start;
}
.nego-right {
  position: sticky;
  top: 68px;
}
@media (max-width: 1000px) {
  .nego-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .nego-right {
    position: static;
  }
  .jump-draft {
    display: inline-flex;
  }
}
@media (max-width: 600px) {
  .workspace-page {
    padding: 8px 16px 60px;
  }
  .balance .amt {
    font-size: 36px;
  }
}
</style>
