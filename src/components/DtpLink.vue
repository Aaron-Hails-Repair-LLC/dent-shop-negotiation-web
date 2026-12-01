<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { FileDown, FileSignature, Upload } from 'lucide-vue-next'
import {
  downloadBlankDtp,
  downloadSignedDtp,
  findSignedDtp,
  uploadSignedDtp,
  type CarFile,
} from '@/api/negotiation'
import { useAuthStore } from '@/stores/auth'
import { useCaseReadOnly } from '@/utils/readOnly'
import { formatDate } from '@/utils/format'

/** The customer's signed Direction to Pay, right under the case title: insurers ask for it on
 *  nearly every total loss (owner 2026-12-01). It is the linked car's `SignedDtp` file — the
 *  same one the CRM's paperwork checklist shows. No car, no DTP: the note says how to get one. */
const props = defineProps<{ claimId: string | null; customerName: string | null }>()
const auth = useAuthStore()
const readOnly = useCaseReadOnly()

const dtp = ref<CarFile | null>(null)
const state = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const busy = ref<'download' | 'upload' | 'blank' | null>(null)
const error = ref<string | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)

/* Only the newest check lands: another case (or a re-link) can't show an older car's DTP. */
let turn = 0
async function load() {
  const mine = ++turn
  const claimId = props.claimId
  dtp.value = null
  error.value = null
  if (!claimId || !auth.shopId) {
    state.value = 'idle'
    return
  }
  state.value = 'loading'
  try {
    const found = await findSignedDtp(auth.shopId, claimId)
    if (mine !== turn) return
    dtp.value = found
    state.value = 'ready'
  } catch {
    if (mine !== turn) return
    state.value = 'error'
  }
}
watch(() => props.claimId, () => void load(), { immediate: true })

const signedOn = computed(() => (dtp.value ? formatDate(dtp.value.createdAt) : ''))

async function run(kind: 'download' | 'upload' | 'blank', work: () => Promise<void>) {
  busy.value = kind
  error.value = null
  try {
    await work()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = null
  }
}

function download() {
  const claimId = props.claimId
  const file = dtp.value
  if (!claimId || !file || !auth.shopId) return
  void run('download', () => downloadSignedDtp(auth.shopId as string, claimId, file, props.customerName))
}

function printBlank() {
  const claimId = props.claimId
  if (!claimId || !auth.shopId) return
  void run('blank', () => downloadBlankDtp(auth.shopId as string, claimId, props.customerName))
}

function pickFile() {
  fileInput.value?.click()
}

function onFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  const claimId = props.claimId
  if (!file || !claimId || !auth.shopId || readOnly.value) return
  void run('upload', async () => {
    const saved = await uploadSignedDtp(auth.shopId as string, claimId, file)
    if (props.claimId === claimId) {
      dtp.value = saved
      state.value = 'ready'
    }
  })
}
</script>

<template>
  <div class="dtp" data-tour="dtp">
    <template v-if="!claimId">
      <span class="dtp-note">
        <FileSignature :size="14" /> No DTP yet: link this case to its car in Case details to get the customer's
        signed Direction to Pay.
      </span>
    </template>

    <span v-else-if="state === 'loading'" class="dtp-note">
      <span class="spinner"></span> Checking for the signed DTP…
    </span>

    <span v-else-if="state === 'error'" class="dtp-note">
      Couldn't check the car for the signed DTP.
      <button class="link-btn" type="button" @click="load">Try again</button>
    </span>

    <template v-else-if="dtp">
      <button class="btn btn-sm dtp-download" type="button" :disabled="busy === 'download'" @click="download">
        <FileDown :size="14" /> {{ busy === 'download' ? 'Downloading…' : 'Download DTP' }}
      </button>
      <span class="dtp-meta">Signed Direction to Pay · uploaded {{ signedOn }}</span>
    </template>

    <template v-else-if="state === 'ready'">
      <span class="dtp-note warn">No signed DTP on this car yet.</span>
      <button
        v-if="!readOnly"
        class="btn btn-sm"
        type="button"
        :disabled="busy !== null"
        @click="pickFile"
      >
        <Upload :size="14" /> {{ busy === 'upload' ? 'Uploading…' : 'Upload signed DTP' }}
      </button>
      <button class="btn btn-ghost btn-sm" type="button" :disabled="busy !== null" @click="printBlank">
        <FileDown :size="14" /> {{ busy === 'blank' ? 'Preparing…' : 'Print DTP to sign' }}
      </button>
      <input
        ref="fileInput"
        class="sr-only"
        type="file"
        accept="application/pdf,image/*"
        tabindex="-1"
        aria-hidden="true"
        @change="onFile"
      />
    </template>

    <p v-if="error" class="error-text dtp-error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.dtp {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  margin-bottom: 12px;
}
.dtp-note {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-muted);
}
.dtp-note.warn {
  color: var(--text);
}
.dtp-meta {
  font-size: 12.5px;
  color: var(--text-muted);
}
.dtp-download {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  color: var(--text);
}
.link-btn {
  background: none;
  border: 0;
  padding: 0;
  color: var(--accent);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.dtp-error {
  flex-basis: 100%;
  margin: 0;
}
</style>
