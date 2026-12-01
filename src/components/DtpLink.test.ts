import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const neg = vi.hoisted(() => ({
  findSignedDtp: vi.fn(),
  downloadSignedDtp: vi.fn(async () => undefined),
  downloadBlankDtp: vi.fn(async () => undefined),
  uploadSignedDtp: vi.fn(),
}))
vi.mock('@/api/negotiation', () => neg)

import DtpLink from './DtpLink.vue'
import { useAuthStore } from '@/stores/auth'

const dtp = { id: 'f-1', fileName: 'scan.pdf', contentType: 'application/pdf', docType: 'SignedDtp', createdAt: '2026-11-20T15:00:00Z' }

function mountLink(claimId: string | null) {
  setActivePinia(createPinia())
  useAuthStore().shopId = 'shop-1'
  return mount(DtpLink, { props: { claimId, customerName: 'Nina Pickme' } })
}

describe('DtpLink — the signed DTP under the case title', () => {
  beforeEach(() => vi.clearAllMocks())

  it('offers Download DTP when the car has a signed one', async () => {
    neg.findSignedDtp.mockResolvedValue(dtp)
    const w = mountLink('car-7')
    await flushPromises()
    expect(neg.findSignedDtp).toHaveBeenCalledWith('shop-1', 'car-7')
    const btn = w.get('.dtp-download')
    expect(btn.text()).toContain('Download DTP')
    await btn.trigger('click')
    expect(neg.downloadSignedDtp).toHaveBeenCalledWith('shop-1', 'car-7', dtp, 'Nina Pickme')
  })

  it('without one, offers to upload it or print a DTP to sign', async () => {
    neg.findSignedDtp.mockResolvedValue(null)
    const w = mountLink('car-7')
    await flushPromises()
    expect(w.text()).toContain('No signed DTP on this car yet.')
    expect(w.text()).toContain('Upload signed DTP')
    const print = w.findAll('button').find((b) => b.text().includes('Print DTP to sign'))!
    await print.trigger('click')
    expect(neg.downloadBlankDtp).toHaveBeenCalledWith('shop-1', 'car-7', 'Nina Pickme')
  })

  it('a case with no car says how to get one, and asks nothing', async () => {
    const w = mountLink(null)
    await flushPromises()
    expect(neg.findSignedDtp).not.toHaveBeenCalled()
    expect(w.text()).toContain('link this case to its car')
  })

  it('a failed check offers Try again', async () => {
    neg.findSignedDtp.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(dtp)
    const w = mountLink('car-7')
    await flushPromises()
    expect(w.text()).toContain("Couldn't check the car for the signed DTP.")
    await w.get('.link-btn').trigger('click')
    await flushPromises()
    expect(w.find('.dtp-download').exists()).toBe(true)
  })
})
