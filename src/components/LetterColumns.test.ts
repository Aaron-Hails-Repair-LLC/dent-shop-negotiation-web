import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { GeneratedDocs } from '@/api/types'

const neg = vi.hoisted(() => ({
  emailLetterToCustomer: vi.fn(async () => ({ to: 'nina@example.com', sentAt: '2026-12-01T06:00:00Z' })),
}))
vi.mock('@/api/negotiation', () => neg)

import LetterColumns from './LetterColumns.vue'
import { useAuthStore } from '@/stores/auth'

const doc = (key: string, voice: 'Shop' | 'Customer', title: string) =>
  ({ key, voice, title, scenario: 's', subject: `Subj ${key}`, body: 'A long enough paragraph of the letter body to excerpt here.' })
const docs = {
  invoice: {},
  documents: [doc('breakdown', 'Shop', 'Breakdown'), doc('storage-deduction-rejection', 'Customer', 'Rejection'),
    doc('directive', 'Customer', 'Formal directive & notice of representation')],
  missing: [],
} as unknown as GeneratedDocs

function mountCols() {
  setActivePinia(createPinia())
  useAuthStore().shopId = 'shop-1'
  return mount(LetterColumns, { props: { docs, loading: false, error: null, caseId: 'case-1' } })
}

describe('LetterColumns — customer forwards', () => {
  beforeEach(() => vi.clearAllMocks())

  it('puts the formal directive first', () => {
    const w = mountCols()
    expect(w.findAll('.col-cust h3').map((h) => h.text())[0]).toBe('Formal directive & notice of representation')
  })

  it('emails a customer letter only after the second click, and says where it went', async () => {
    const w = mountCols()
    expect(w.findAll('.col-shop .email-cust')).toHaveLength(0)
    await w.findAll('.col-cust .email-cust')[0].trigger('click')
    expect(neg.emailLetterToCustomer).not.toHaveBeenCalled()
    const send = w.findAll('button').find((b) => b.text().includes('Send to customer'))!
    await send.trigger('click')
    await flushPromises()
    expect(neg.emailLetterToCustomer).toHaveBeenCalledWith('shop-1', 'case-1', 'directive')
    expect(w.get('.sent-note').text()).toContain('Sent to nina@example.com.')
  })
})
