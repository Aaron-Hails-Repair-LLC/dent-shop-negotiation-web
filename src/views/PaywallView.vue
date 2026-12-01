<script setup lang="ts">
import { isEmbedded, leaveTo } from '@/utils/embed'
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowRight, Check, Copy, Lock, RefreshCw, User } from 'lucide-vue-next'
import {
  CHARGE_CONFIRMATION_REQUIRED,
  listMembers,
  readChargeConfirmation,
  startCheckout,
  type ChargeConfirmation,
} from '@/api/billing'
import { ApiError, CRM_URL } from '@/api/client'
import { FINISH_SETUP_PATH, goToCrm } from '@/api/handoff'
import { useAuthStore } from '@/stores/auth'
import { useEntitlementStore } from '@/stores/entitlement'
import { setTitle } from '@/router'
import { theme } from '@/utils/theme'
import { safeRedirect } from '@/utils/safeRedirect'
import bgDark from '@/assets/paywall-dark.jpg'
import bgLight from '@/assets/paywall-light.jpg'

/** The Negotiator for a shop below the AI tier. The shop's own workspace sits blurred
 *  behind one sheet: one headline, one price, one button. Owners buy it (Stripe Checkout,
 *  Stripe's confirm-upgrade screen, or — when the change charges the card at once, as for
 *  a shop in its card trial — an explicit confirm right here); everyone else gets a
 *  note to hand the owner. Coming back from Stripe (?status=success) this same view
 *  re-syncs the plan and drops itself. A shop that never picked a plan (signed up, left
 *  before paying) gets "Finish setup" instead: one button to the shop system's Billing
 *  with the AI plan picked, carried over signed in. */

const auth = useAuthStore()
const ent = useEntitlementStore()
const route = useRoute()
const router = useRouter()

const shopId = () => auth.shopId ?? ''
const redirectTo = computed(() => safeRedirect(route.query.redirect))

// ---- copy that depends on the plan the shop is on ----
const planLabel = computed(() => {
  switch (ent.tier) {
    case 'Annual': return 'Annual plan'
    case 'Monthly': return 'Monthly plan'
    case 'Ai': return 'DSM Negotiator plan'
    default: return 'Free plan'
  }
})
const paying = computed(() => ent.tier === 'Annual' || ent.tier === 'Monthly')
/** A plan still in its card-on-file trial: nothing has been charged yet, so there is nothing
 *  to prorate. New trials are Monthly only (owner 2026-11-03), but a shop may still be
 *  trialing Annual (started before that, or switched from a Monthly trial) — same handling.
 *  (The AI plan itself never has a trial.) */
const trialing = computed(() => paying.value && ent.entitlement?.status === 'Trialing')
const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const trialEnds = computed(() => {
  const iso = ent.entitlement?.trialEndsAt
  return trialing.value && iso ? fmtDate(iso) : null
})
// A demo-call price on offer (owner 2026-12-01): the API sells at it until it ends, so the page
// shows the price the owner will actually pay.
const callOffer = computed(() => ent.state?.callOffer ?? null)
const price = computed(() => (callOffer.value ? `$${callOffer.value.dollars.toLocaleString('en-US')}` : '$3,000'))
/** "$250" at the list price, "$167" at a $2,000 call price — a year's price over 12, whole dollars. */
const perMonth = computed(() => `$${Math.round((callOffer.value?.dollars ?? 3000) / 12).toLocaleString('en-US')}`)
const callUntil = computed(() =>
  callOffer.value ? new Date(callOffer.value.expiresAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '')
const headline = computed(() =>
  paying.value
    ? `Your ${planLabel.value} runs the shop. This is the tier above it.`
    : `DSM Negotiator is ${price.value} a year and includes the Annual shop plan.`,
)
const renews = computed(() => {
  const iso = ent.entitlement?.currentPeriodEnd
  if (!iso || !paying.value || trialing.value) return null
  return fmtDate(iso)
})
const activeRenews = computed(() => {
  const e = ent.entitlement
  if (!e?.currentPeriodEnd || e.cancelAtPeriodEnd) return null
  return new Date(e.currentPeriodEnd).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
})
const statusLine = computed(() => {
  const parts = [auth.shopName ?? 'Your shop', planLabel.value]
  if (!auth.isOwner && auth.role) parts.push(`you're signed in as ${roleLabel(auth.role)}`)
  else if (trialEnds.value) parts.push(`trial ends ${trialEnds.value}`)
  else if (renews.value) parts.push(`renews ${renews.value}`)
  return parts.join(' · ')
})
function roleLabel(role: string) {
  return role.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())
}

const ladder = [
  ['Cooperative response', 'answer, attach, restate the amounts'],
  ['Documented-delivery notice', 'when each item was sent, and to whom'],
  ['Firm demand', 'decline the re-request, set a deadline'],
  ['Bad-faith notice', 'the fair-claims provisions, cited'],
  ['Final notice', 'pay by a date, or the regulator and counsel'],
]
const checks = [
  ['Total Loss Invoice', 'storage accrues per day, PDF in one click'],
  ['Adjuster emails read for you', 'stall, lowball, redundant request, denial'],
  ['Verified claim-handling rules', 'cited where they exist for your state, nothing invented'],
  ['Ready-made letters', 'notice of representation to formal demand, filled from the case'],
]

// ---- owner: buy it ----
const busy = ref(false)
const error = ref<string | null>(null)
/** Set when the API refuses a change that would charge the card immediately until the
 *  owner confirms it (409 charge_confirmation_required). */
const pendingCharge = ref<ChargeConfirmation | null>(null)

function money(cents: number, currency: string) {
  try {
    return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: currency.toUpperCase() })
  } catch {
    return `$${(cents / 100).toFixed(2)}`
  }
}
const chargeAmount = computed(() => {
  const c = pendingCharge.value
  return c && c.amountCents !== null ? money(c.amountCents, c.currency) : null
})
const chargeLine = computed(() => {
  const c = pendingCharge.value
  if (!c) return ''
  const amount = chargeAmount.value
  if (!amount || c.callPriceDollars) return c.message
  return c.trialEndsNow
    ? `Your free trial ends now and your card will be charged ${amount} today.`
    : `Your card will be charged ${amount} today.`
})

function returnUrl() {
  const q = redirectTo.value !== '/' ? `?redirect=${encodeURIComponent(redirectTo.value)}` : ''
  return `${window.location.origin}/upgrade${q}`
}

/** Always the API's checkout: it looks at the shop's live Stripe subscription and answers
 *  with Stripe Checkout, the portal's confirm-upgrade, an in-place switch or "unchanged".
 *  The client never picks the portal itself — a Stripe customer alone proves nothing (a
 *  comped shop or an abandoned Checkout has one too, and a plain portal has nothing to
 *  buy). `confirmCharge` only ever comes from the owner pressing the explicit confirm below. */
async function upgrade(confirmCharge = false) {
  busy.value = true
  error.value = null
  const shown = confirmCharge ? pendingCharge.value?.amountCents ?? null : null
  try {
    const r = await startCheckout(shopId(), 'ai', returnUrl(), confirmCharge, shown)
    if (r.url) {
      // Stripe refuses to be framed: inside the shop system's car page it opens a new tab.
      leaveTo(r.url)
      if (isEmbedded()) busy.value = false
      return
    }
    // Nowhere to send the browser (nothing needed changing): re-read the plan here.
    pendingCharge.value = null
    await ent.sync(shopId()).catch(() => {})
    if (ent.isAi) router.replace(redirectTo.value)
    else error.value = 'Could not start the upgrade. Try again in a moment.'
    busy.value = false
  } catch (e) {
    const charge = e instanceof ApiError && e.status === 409 && e.code === CHARGE_CONFIRMATION_REQUIRED
      ? readChargeConfirmation(e.message, e.body) : null
    // Nothing was charged: ask first, in plain words, with the amount — and again if the amount
    // changed after the owner confirmed (never charged without them seeing the new figure).
    if (charge && (!confirmCharge || charge.amountCents !== shown)) {
      pendingCharge.value = charge
    } else {
      error.value = e instanceof ApiError ? e.message : 'Could not start the upgrade. Try again in a moment.'
    }
    busy.value = false
  }
}
function confirmCharge() {
  void upgrade(true)
}
function cancelCharge() {
  pendingCharge.value = null
}

// ---- back from Stripe ----
const status = computed(() => (typeof route.query.status === 'string' ? route.query.status : null))
const activating = ref(false)
const activationFailed = ref(false)

async function awaitActivation() {
  activating.value = true
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    await ent.sync(shopId()).catch(() => {})
    if (ent.isAi) {
      activating.value = false
      router.replace(redirectTo.value)
      return
    }
    await new Promise((r) => setTimeout(r, 2500))
  }
  activating.value = false
  activationFailed.value = true
}

// ---- signed up, never paid: finish on the shop system's Billing ----
const finishSetup = computed(() => ent.unfinishedSignup && !status.value)
const finishing = ref(false)
/** Hand the session over (so there's no second sign-in) and land on Billing with the AI
 *  plan picked. goToCrm falls back to the plain link if the hand-off can't be minted. */
async function finishSetupNow() {
  if (finishing.value) return
  finishing.value = true
  await goToCrm(FINISH_SETUP_PATH)
}
watch(finishSetup, (on) => setTitle(on ? 'Finish setup' : 'Upgrade'), { immediate: true })

// ---- the plan lookup failed: unknown, never "active" ----
const retrying = ref(false)
const retryFailed = ref(false)
async function retryLookup() {
  retrying.value = true
  retryFailed.value = false
  await ent.load(shopId(), true)
  retrying.value = false
  retryFailed.value = ent.failed
  // Same rule as the router: an AI shop bounced here by a ?redirect link goes straight on.
  if (ent.isAi && !status.value && redirectTo.value !== '/') router.replace(redirectTo.value)
}

// ---- everyone else: a note for the owner ----
const ownerName = ref<string | null>(null)
const copied = ref(false)
/** Shown when the clipboard is blocked (embedded browsers, some kiosks): the note
 *  itself, selectable, so the rep can still hand it over. */
const showNote = ref(false)

const note = computed(() => {
  const who = ownerName.value ? `Hi ${ownerName.value.split(' ')[0]},` : 'Hi,'
  const where = redirectTo.value !== '/' ? ` (${window.location.origin}${redirectTo.value})` : ''
  return (
    `${who} I tried to open DSM Negotiator${where} and our shop isn't on it yet — ` +
    `it's $3,000/yr with everything in Annual included. ` +
    `You can add it from Billing in Dent Shop Manager: ${CRM_URL}/billing`
  )
})

async function copyNote() {
  try {
    await navigator.clipboard.writeText(note.value)
    copied.value = true
    setTimeout(() => (copied.value = false), 2500)
  } catch {
    showNote.value = true
  }
}

onMounted(async () => {
  if (status.value === 'success') void awaitActivation()
  // Stripe said the shop is already on that plan (or the owner backed out): re-read it
  // once so an AI shop sees its active panel, not the sales page.
  else if (status.value) await ent.sync(shopId()).catch(() => {})
  if (!auth.isOwner && auth.shopId) {
    try {
      const members = await listMembers(auth.shopId)
      ownerName.value = members.find((m) => m.role.toLowerCase() === 'owner')?.displayName ?? null
    } catch {
      /* the note still works without a name */
    }
  }
})
</script>

<template>
  <div class="paywall">
    <img :src="theme === 'dark' ? bgDark : bgLight" class="bg" alt="" aria-hidden="true" />
    <div class="scrim" aria-hidden="true"></div>

    <!-- The plan couldn't be read: say so and offer a retry. Never a guess either way. -->
    <section v-if="!ent.known && !activating" class="sheet card solo" aria-labelledby="pw-unknown-title">
      <div class="pitch">
        <div class="eyebrow">
          <span class="pill pill-amber">Plan unknown</span>
          <span class="muted status-line">{{ auth.shopName ?? 'Your shop' }}</span>
        </div>
        <h1 id="pw-unknown-title">We couldn't check your shop's plan.</h1>
        <p class="lede muted">
          <template v-if="activationFailed">
            Stripe may already have your payment, but we couldn't confirm the switch here.
          </template>
          The billing lookup didn't go through, so we can't tell yet whether the Negotiator is on
          your plan. Nothing has been changed or charged. Try again in a moment.
        </p>
        <div class="ctas">
          <button class="btn btn-primary btn-lg" type="button" :disabled="retrying" @click="retryLookup">
            <span v-if="retrying" class="spinner"></span><RefreshCw v-else :size="16" />
            Try again
          </button>
          <a class="btn btn-lg" :href="CRM_URL" @click.prevent="goToCrm('/')">Back to the shop system</a>
        </div>
        <p v-if="retryFailed" class="error-text" role="status">Still can't reach billing. Check your connection and try again.</p>
      </div>
    </section>

    <!-- Already on the AI plan (and not waiting on a Stripe success): say so, don't sell it. -->
    <section v-else-if="ent.isAi && status !== 'success'" class="sheet card solo" aria-labelledby="pw-active-title">
      <div class="pitch">
        <div class="eyebrow">
          <span class="pill pill-green"><Check :size="11" /> DSM Negotiator · active</span>
          <span class="muted status-line">{{ auth.shopName ?? 'Your shop' }}<template v-if="activeRenews"> · renews {{ activeRenews }}</template></span>
        </div>
        <h1 id="pw-active-title">Your DSM Negotiator plan is active.</h1>
        <p v-if="status === 'unchanged'" class="notice-amber">You're already on the DSM Negotiator plan, so nothing was changed or charged.</p>
        <p class="lede muted">
          The Negotiator is unlocked for your whole team: cases, the Total Loss Invoice, letters
          and AI drafting. Nothing to buy here.
        </p>
        <div class="ctas">
          <RouterLink :to="redirectTo" class="btn btn-primary btn-lg">
            Go to your cases <ArrowRight :size="16" />
          </RouterLink>
          <a v-if="auth.isOwner" class="btn btn-lg" :href="`${CRM_URL}/billing`" @click.prevent="goToCrm('/billing')">
            Billing in the shop system
          </a>
        </div>
      </div>
    </section>

    <!-- Signed up but never paid: the account is ready, the plan is the one step left. -->
    <section v-else-if="finishSetup" class="sheet card solo" aria-labelledby="pw-setup-title">
      <div class="pitch">
        <div class="eyebrow">
          <span class="pill pill-violet">Last step</span>
          <span class="muted status-line">{{ auth.shopName ?? 'Your shop' }}</span>
        </div>
        <h1 id="pw-setup-title">Finish setting up DSM Negotiator</h1>
        <p v-if="auth.isOwner" class="lede muted">
          Your account is ready. The last step is choosing DSM Negotiator: $3,000/yr, with the
          Annual shop plan included.
        </p>
        <p v-else class="lede muted">
          Your shop's account is ready. The last step is choosing DSM Negotiator ($3,000/yr, with
          the Annual shop plan included), and only the shop owner can do that.
        </p>

        <template v-if="auth.isOwner">
          <div class="ctas">
            <a
              class="btn btn-primary btn-lg"
              :href="`${CRM_URL}${FINISH_SETUP_PATH}`"
              :aria-disabled="finishing"
              @click.prevent="finishSetupNow"
            >
              <span v-if="finishing" class="spinner"></span>
              Finish setup <ArrowRight v-if="!finishing" :size="16" />
            </a>
            <a class="btn btn-lg" :href="CRM_URL" @click.prevent="goToCrm('/')">Back to the shop system</a>
          </div>
          <p class="fine muted">
            Opens Billing in the shop system, already signed in. You see the exact charge before
            anything is billed, then come straight back here.
          </p>
        </template>

        <template v-else>
          <div class="owner-row">
            <User :size="18" class="muted" />
            <span class="owner-text">
              <b>Ask your shop owner to finish setup.</b>
              <span v-if="ownerName" class="muted"> {{ ownerName }} can do it from Billing in the shop system.</span>
            </span>
            <button class="btn" type="button" @click="copyNote">
              <Check v-if="copied" :size="14" /><Copy v-else :size="14" />
              {{ copied ? 'Copied' : 'Copy a note for the owner' }}
            </button>
          </div>
          <label v-if="showNote" class="field note-field">
            <span>Copying is blocked here — select the note and copy it by hand</span>
            <textarea readonly rows="3" :value="note" @focus="($event.target as HTMLTextAreaElement).select()"></textarea>
          </label>
          <div class="ctas">
            <a class="btn" :href="CRM_URL" @click.prevent="goToCrm('/')">Back to the shop system</a>
          </div>
        </template>
      </div>
    </section>

    <section v-else class="sheet card" :class="{ solo: !auth.isOwner }" aria-labelledby="pw-title">
      <div class="pitch">
        <div class="eyebrow">
          <span class="pill pill-violet"><Lock :size="11" /> DSM Negotiator</span>
          <span class="muted status-line">{{ statusLine }}</span>
        </div>

        <h1 id="pw-title">{{ auth.isOwner ? headline : 'DSM Negotiator isn’t on your shop’s plan yet.' }}</h1>
        <p v-if="auth.shops.length > 1" class="other-shop" role="note">
          You're looking at <b>{{ auth.shopName ?? 'this shop' }}</b>. If DSM Negotiator is on another of
          your shops, switch to it with the shop picker at the top before buying.
        </p>

        <p v-if="auth.isOwner" class="lede muted">
          Total-loss invoices with storage that accrues by the day, adjuster emails sorted by
          tactic, and letters that cite verified claim-handling rules where they exist for your
          state. One plan for the whole
          shop with everything in Annual included<template v-if="paying && !trialing">: Stripe
          prorates what you've already paid, nothing restarts</template>. DSM Negotiator has no
          trial<template v-if="trialing">: adding it ends your {{ planLabel }} trial today and
          charges the card on file</template>. You see the exact charge and confirm it before
          anything is billed.
        </p>
        <p v-else class="lede muted">
          Only the shop owner can change the plan. DSM Negotiator is $3,000 a year with
          everything in Annual included, and it unlocks for the whole team the moment they
          confirm.
        </p>

        <template v-if="auth.isOwner">
          <div class="price">
            <span class="mono price-num">{{ price }}</span>
            <span class="muted">/ year</span>
            <span class="pill pill-green">Everything in Annual included</span>
          </div>
          <p v-if="callOffer" class="muted price-note">
            Your call price, locked in for life, if you sign up by {{ callUntil }} today (list price $3,000).
          </p>
          <p class="muted price-note">
            {{ paying && !trialing ? `Your ${planLabel} folds in, prorated to the day. ` : '' }}About {{ perMonth }} a month. One recovered supplement covers the year.
          </p>

          <!-- Back from Stripe -->
          <div v-if="activating" class="notice-amber activating">
            <span class="spinner"></span> Thanks! Confirming with Stripe and unlocking the Negotiator…
          </div>
          <div v-else-if="activationFailed" class="notice-amber">
            Stripe took the payment but the plan hasn't switched here yet. Give it a minute and
            reload — if it still shows this screen, contact support.
          </div>
          <div v-else-if="status === 'cancel'" class="notice-amber">No changes were made to your plan.</div>

          <!-- The API won't charge the card on the spot without an explicit yes. -->
          <div v-if="pendingCharge" class="confirm-charge" role="alertdialog" aria-labelledby="pw-charge-title" aria-describedby="pw-charge-line">
            <h2 id="pw-charge-title">Charge your card now?</h2>
            <p id="pw-charge-line" class="charge-line">{{ chargeLine }}</p>
            <p class="muted fine">
              <template v-if="pendingCharge.callPriceDollars">Your call price of ${{ pendingCharge.callPriceDollars.toLocaleString('en-US') }} a year is locked in for life</template>
              <template v-else>DSM Negotiator has no trial and bills yearly from today</template><template v-if="pendingCharge.trialEndsNow">;
              your {{ planLabel }} trial ends with it</template>. Cancel anytime.
            </p>
            <div class="ctas">
              <button class="btn btn-primary btn-lg" type="button" :disabled="busy" @click="confirmCharge">
                <span v-if="busy" class="spinner"></span>
                {{ chargeAmount ? `Yes, charge ${chargeAmount} now` : 'Yes, charge my card now' }}
              </button>
              <button class="btn btn-lg" type="button" :disabled="busy" @click="cancelCharge">Not now</button>
            </div>
          </div>

          <div v-else class="ctas">
            <button class="btn btn-primary btn-lg" type="button" :disabled="busy || activating" @click="upgrade()">
              <span v-if="busy" class="spinner"></span>
              Add DSM Negotiator · {{ price }}/yr <ArrowRight :size="16" />
            </button>
            <a class="btn btn-lg" :href="CRM_URL" @click.prevent="goToCrm('/')">Back to the shop system</a>
          </div>
          <p v-if="error" class="error-text">{{ error }}</p>
          <p class="fine muted">
            You confirm the exact charge before anything is billed · no trial, billed yearly from
            the day you confirm<template v-if="paying && !trialing"> · your current plan is prorated,
            nothing is paid twice</template> · cancel anytime · every letter is yours to approve
            before it goes out.
          </p>
        </template>

        <template v-else>
          <div class="owner-row">
            <User :size="18" class="muted" />
            <span class="owner-text">
              <b>{{ ownerName ?? 'The shop owner' }}</b>
              <span class="muted"> · owner · can add it from Billing in the shop system</span>
            </span>
            <button class="btn btn-primary" type="button" @click="copyNote">
              <Check v-if="copied" :size="14" /><Copy v-else :size="14" />
              {{ copied ? 'Copied' : 'Copy a note for the owner' }}
            </button>
          </div>
          <label v-if="showNote" class="field note-field">
            <span>Copying is blocked here — select the note and copy it by hand</span>
            <textarea readonly rows="3" :value="note" @focus="($event.target as HTMLTextAreaElement).select()"></textarea>
          </label>
          <div class="ctas">
            <a class="btn" :href="CRM_URL" @click.prevent="goToCrm('/')">Back to the shop system</a>
            <span class="fine muted">The note carries the price, the page you were opening, and a link straight to Billing.</span>
          </div>
        </template>
      </div>

      <aside v-if="auth.isOwner" class="behind">
        <div class="panel-title">What's behind this screen</div>
        <ol class="ladder">
          <li v-for="([name, what], i) in ladder" :key="name">
            <span class="rung mono">{{ i + 1 }}</span>
            <span><b>{{ name }}</b><span class="muted"> · {{ what }}</span></span>
          </li>
        </ol>
        <ul class="checks">
          <li v-for="[name, what] in checks" :key="name">
            <Check :size="16" class="ck" />
            <span><b>{{ name }}</b><span class="muted"> · {{ what }}</span></span>
          </li>
        </ul>
      </aside>
    </section>
  </div>
</template>

<style scoped>
.other-shop { margin: 0 0 12px; padding: 10px 12px; border-radius: var(--radius-sm); background: var(--panel-soft); font-size: 13.5px; }
.paywall {
  position: relative;
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px 20px 56px;
  overflow: hidden;
  isolation: isolate;
}
/* The shop's own workspace, visible but out of reach. */
.bg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top left;
  filter: blur(7px) saturate(0.85);
  transform: scale(1.04);
  z-index: -2;
  pointer-events: none;
}
.scrim {
  position: absolute;
  inset: 0;
  background: color-mix(in srgb, var(--bg) 66%, transparent);
  z-index: -1;
}
.sheet {
  width: 100%;
  max-width: 980px;
  display: grid;
  grid-template-columns: 1.12fr 0.88fr;
  gap: 44px;
  padding: 40px 44px 36px;
  border-color: var(--border);
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.04) inset, 0 30px 60px -30px rgba(0, 0, 0, 0.9);
}
.sheet.solo {
  max-width: 720px;
  grid-template-columns: 1fr;
}
.pitch {
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}
.eyebrow {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.status-line {
  font-size: 13px;
}
h1 {
  font-size: 34px;
  line-height: 1.12;
  letter-spacing: -0.02em;
  text-wrap: balance;
}
.solo h1 {
  font-size: 28px;
}
.lede {
  font-size: 15px;
  line-height: 1.55;
  max-width: 52ch;
}
.price {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 6px;
}
.price-num {
  font-family: var(--mono);
  font-size: 46px;
  font-weight: 600;
  letter-spacing: -0.03em;
  line-height: 1;
}
.price-note {
  margin-top: -8px;
  font-size: 13px;
}
.ctas {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 4px;
}
.btn-lg {
  padding: 12px 18px;
  font-size: 14.5px;
}
.btn-primary.btn-lg {
  font-weight: 700;
}
.fine {
  font-size: 12.5px;
  line-height: 1.5;
}
.activating {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* the explicit charge confirmation */
.confirm-charge {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 18px 20px;
  background: var(--bg-raised);
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
}
.confirm-charge h2 {
  font-size: 17px;
  margin: 0;
}
.charge-line {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.45;
  margin: 0;
}

/* non-owner */
.note-field {
  margin: 0;
}
.note-field textarea {
  min-height: 0;
  font-size: 13px;
}
.owner-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 14px 16px;
  background: var(--bg-raised);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
}
.owner-text {
  flex: 1;
  min-width: 200px;
  font-size: 13.5px;
}

/* the ladder */
.behind {
  display: flex;
  flex-direction: column;
  gap: 14px;
  border-left: 1px solid var(--border-soft);
  padding-left: 36px;
  min-width: 0;
}
.behind .panel-title {
  margin-bottom: 0;
}
.ladder {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.ladder li {
  position: relative;
  display: grid;
  grid-template-columns: 22px 1fr;
  gap: 12px;
  align-items: start;
  padding-bottom: 10px;
  font-size: 13.5px;
  line-height: 1.4;
}
.ladder li:last-child {
  padding-bottom: 0;
}
.ladder li::before {
  content: '';
  position: absolute;
  left: 11px;
  top: 26px;
  bottom: 0;
  width: 1px;
  background: var(--border);
}
.ladder li:last-child::before {
  display: none;
}
.rung {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: var(--panel-soft);
  border: 1px solid var(--border);
  font-size: 11px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
}
.ladder li.here .rung {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent);
}
.checks {
  list-style: none;
  margin: 0;
  padding: 10px 0 0;
  border-top: 1px solid var(--border-soft);
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 13.5px;
  line-height: 1.4;
}
.checks li {
  display: grid;
  grid-template-columns: 16px 1fr;
  gap: 10px;
  align-items: start;
}
.ck {
  color: var(--teal);
  margin-top: 2px;
}
b {
  font-weight: 600;
}

@media (max-width: 860px) {
  .paywall {
    align-items: flex-start;
    padding: 20px 12px 40px;
  }
  .sheet {
    grid-template-columns: 1fr;
    gap: 24px;
    padding: 24px 20px;
  }
  h1 {
    font-size: 26px;
  }
  .price-num {
    font-size: 38px;
  }
  .behind {
    border-left: 0;
    padding-left: 0;
    border-top: 1px solid var(--border-soft);
    padding-top: 20px;
  }
  .ctas .btn {
    width: 100%;
    justify-content: center;
    min-height: 46px;
  }
}
</style>
