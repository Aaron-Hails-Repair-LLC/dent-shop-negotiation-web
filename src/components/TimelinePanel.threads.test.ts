import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { CaseDetail, NegMessage } from '@/api/types'

const api = vi.hoisted(() => ({
  streamDraft: vi.fn(),
  streamRevise: vi.fn(),
  getDraftQuestions: vi.fn(),
  deleteMessage: vi.fn(),
  extractPaste: vi.fn(),
  intakeEml: vi.fn(),
  intakeMessage: vi.fn(),
  markSent: vi.fn(),
  saveStandingPreference: vi.fn(),
  setMessageKind: vi.fn(),
  getStandingAnswers: vi.fn(),
  deleteFact: vi.fn(),
  deleteStandingAnswer: vi.fn(),
  uploadDocument: vi.fn(),
}))
vi.mock('@/api/negotiation', () => api)

import TimelinePanel from './TimelinePanel.vue'
import DraftPanel from './DraftPanel.vue'
import { useAuthStore } from '@/stores/auth'
import { provideCaseReadOnly } from '@/utils/readOnly'

const msg = (id: string, kind: NegMessage['kind'], createdAt: string, replyTo: string | null = null): NegMessage => ({
  id,
  kind,
  tone: null,
  voice: kind === 'Inbound' ? null : 'Shop',
  customerAuthorized: false,
  fromName: kind === 'Inbound' ? 'Mark Adjuster' : null,
  fromEmail: null,
  tactic: 'None',
  subject: `Subject of ${id}`,
  body: `Body of ${id}`,
  analysisSummary: kind === 'Inbound' ? `They stall on ${id}.` : null,
  occurredAt: null,
  createdAt,
  replyToMessageId: replyTo,
})

const e1 = msg('e1', 'Inbound', '2026-11-01T15:00:00Z')
const r1 = msg('r1', 'Sent', '2026-11-02T15:00:00Z', 'e1')
const e2 = msg('e2', 'Inbound', '2026-11-05T15:00:00Z')
const r2 = msg('r2', 'Draft', '2026-11-06T15:00:00Z', 'e2')

const detail = (messages: NegMessage[], status = 'Open') =>
  ({
    case: { id: 'case-1', status, insurerName: 'Allstate', state: 'AZ' },
    hasPlaybook: true,
    messages,
    facts: [],
    documents: [],
  }) as unknown as CaseDetail

function mountPanel(d: CaseDetail) {
  setActivePinia(createPinia())
  useAuthStore().shopId = 'shop-1'
  const Host = defineComponent({
    setup() {
      provideCaseReadOnly(ref(false))
      return () => h(TimelinePanel, { detail: d })
    },
  })
  return mount(Host, { attachTo: document.body })
}

const head = (w: ReturnType<typeof mount>, id: string) => w.get(`#msg-${id} > button.ehead`)
const visible = (w: ReturnType<typeof mount>, sel: string) => (w.get(sel).element as HTMLElement).style.display !== 'none'

describe('TimelinePanel — one row per email, replies under it', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.getStandingAnswers.mockResolvedValue([])
    document.body.innerHTML = ''
  })

  it('opens only the newest email and its letter; the rest show one line until clicked', async () => {
    const w = mountPanel(detail([e1, r1, e2, r2]))
    await flushPromises()
    // newest first, and each letter right under the email it answers
    expect(w.findAll('article.entry').map((a) => a.attributes('id'))).toEqual(['msg-e2', 'msg-r2', 'msg-e1', 'msg-r1'])
    expect(w.get('#msg-r2').classes()).toContain('reply')

    expect(head(w, 'e2').attributes('aria-expanded')).toBe('true')
    expect(visible(w, '#body-e2')).toBe(true)
    expect(visible(w, '#body-r2')).toBe(true)
    expect(head(w, 'e1').attributes('aria-expanded')).toBe('false')
    expect(visible(w, '#body-e1')).toBe(false)
    expect(visible(w, '#msg-r1')).toBe(false) // the closed email hides its letters too
    expect(head(w, 'e1').text()).toContain('They stall on e1.')
    expect(head(w, 'e1').text()).toContain('Replied')
    expect(head(w, 'e1').text()).toContain('1 letter')
    expect(head(w, 'e2').text()).toContain('Reply not sent')

    await head(w, 'e1').trigger('click')
    expect(visible(w, '#body-e1')).toBe(true)
    expect(visible(w, '#msg-r1')).toBe(true)

    await w.get('.docket-tools .btn-ghost').trigger('click') // "Open all"
    expect(w.findAll('button.ehead').every((b) => b.attributes('aria-expanded') === 'true')).toBe(true)
    await w.get('.docket-tools .btn-ghost').trigger('click') // "Close all"
    expect(w.findAll('button.ehead').every((b) => b.attributes('aria-expanded') === 'false')).toBe(true)
  })

  it('"Shop letter" / "Customer letter" under an email opens the letter box for that email', async () => {
    const w = mountPanel(detail([e1, r1, e2, r2]))
    await flushPromises()
    expect(w.findComponent(DraftPanel).exists()).toBe(false)
    const bar = w.get('.reply-bar')
    await bar.findAll('button').find((b) => b.text().includes('Customer letter'))!.trigger('click')
    const panel = w.getComponent(DraftPanel)
    expect(panel.props('replyTo')).toBe('e2')
    expect(panel.props('presetVoice')).toBe('Customer')
    // the "Replying to" picker is not asked: the email is the one it was opened under
    expect(panel.find('.reply-to').exists()).toBe(false)
    expect(w.find('.reply-bar').exists()).toBe(false)

    await panel.get('.close-x').trigger('click')
    expect(w.findComponent(DraftPanel).exists()).toBe(false)
  })

  it('"Write a letter" at the top opens a box that asks which email it answers', async () => {
    const w = mountPanel(detail([e1, e2]))
    await flushPromises()
    await w.get('[data-tour="ws-draft"]').trigger('click')
    const panel = w.getComponent(DraftPanel)
    expect(panel.props('replyTo')).toBeUndefined()
    expect(panel.find('.reply-to').exists()).toBe(true)
  })

  it('a case in litigation offers no letter boxes', async () => {
    const w = mountPanel(detail([e1, e2], 'Litigation'))
    await flushPromises()
    expect(w.find('.reply-bar').exists()).toBe(false)
    expect(w.find('[data-tour="ws-draft"]').exists()).toBe(false)
  })

  it('adding an email asks which letter to write; "Not yet" writes none', async () => {
    api.intakeMessage.mockResolvedValue(msg('e3', 'Inbound', '2026-11-08T15:00:00Z'))
    const w = mountPanel(detail([e1]))
    await flushPromises()
    await w.get('.paste-strip').trigger('click')
    await w.get('form a').trigger('click') // enter manually
    await w.get('input[type="text"][required]').setValue('Valuation')
    await w.findAll('textarea[required]')[0].setValue('Here is our offer.')

    const submit = () => w.get('form button[type="submit"]')
    expect(submit().text()).toBe('Add & write shop letter')
    await w.get('input[name="intake-reply"][value="Customer"]').setValue(true)
    expect(submit().text()).toBe('Add & write customer letter')
    expect(submit().attributes('disabled')).toBeDefined() // the customer's OK first
    await w.get('.reply-pick .authz input').setValue(true)
    expect(submit().attributes('disabled')).toBeUndefined()

    await w.get('input[name="intake-reply"][value="none"]').setValue(true)
    expect(submit().text()).toBe('Add email')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(api.intakeMessage).toHaveBeenCalledTimes(1)
    expect(api.getDraftQuestions).not.toHaveBeenCalled()
    expect(api.streamDraft).not.toHaveBeenCalled()
  })

  it('the letter picked when adding the email is the one written', async () => {
    api.intakeMessage.mockResolvedValue(msg('e3', 'Inbound', '2026-11-08T15:00:00Z'))
    api.getDraftQuestions.mockResolvedValue([])
    api.streamDraft.mockResolvedValue({ draft: msg('d3', 'Draft', 'x', 'e3'), recommendsCounsel: false })
    const w = mountPanel(detail([e1]))
    await flushPromises()
    await w.get('.paste-strip').trigger('click')
    await w.get('form a').trigger('click')
    await w.get('input[type="text"][required]').setValue('Valuation')
    await w.findAll('textarea[required]')[0].setValue('Here is our offer.')
    await w.get('input[name="intake-reply"][value="Customer"]').setValue(true)
    await w.get('.reply-pick .authz input').setValue(true)
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(api.streamDraft).toHaveBeenCalledTimes(1)
    expect(api.streamDraft.mock.calls[0][2]).toMatchObject({ voice: 'Customer', customerAuthorized: true, replyToMessageId: 'e3' })
  })
})
