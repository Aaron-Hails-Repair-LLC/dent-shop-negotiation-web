import { describe, expect, it } from 'vitest'
import type { NegMessage } from '@/api/types'
import { buildThreads, docketRows, oneLine, replyState } from './docket'

const msg = (id: string, kind: NegMessage['kind'], at: string, extra: Partial<NegMessage> = {}): NegMessage => ({
  id,
  kind,
  tone: null,
  voice: kind === 'Inbound' ? null : 'Shop',
  customerAuthorized: false,
  fromName: null,
  fromEmail: null,
  tactic: 'None',
  subject: id,
  body: `Body of ${id}`,
  analysisSummary: null,
  occurredAt: null,
  createdAt: at,
  replyToMessageId: null,
  ...extra,
})

describe('buildThreads', () => {
  it('files each letter under the email it answers; threads newest first, replies oldest first', () => {
    const e1 = msg('e1', 'Inbound', '2026-11-01T10:00:00Z')
    const e2 = msg('e2', 'Inbound', '2026-11-05T10:00:00Z')
    const r1 = msg('r1', 'Sent', '2026-11-02T10:00:00Z', { replyToMessageId: 'e1' })
    const r2 = msg('r2', 'Draft', '2026-11-09T10:00:00Z', { replyToMessageId: 'e1' })
    const loose = msg('loose', 'Draft', '2026-11-03T10:00:00Z')
    const t = buildThreads([r2, e1, loose, e2, r1])
    expect(t.map((x) => x.head.id)).toEqual(['e2', 'loose', 'e1'])
    expect(t[2].replies.map((r) => r.id)).toEqual(['r1', 'r2'])
    expect(docketRows(t).map((r) => [r.m.id, r.threadId, r.depth, r.last])).toEqual([
      ['e2', 'e2', 0, true],
      ['loose', 'loose', 0, true],
      ['e1', 'e1', 0, false],
      ['r1', 'e1', 1, false],
      ['r2', 'e1', 1, true],
    ])
  })

  it('a letter answering an email that is gone, or an older API without the field, stands alone', () => {
    const r = msg('r', 'Draft', '2026-11-02T10:00:00Z', { replyToMessageId: 'deleted' })
    const old = msg('old', 'Sent', '2026-11-01T10:00:00Z', { replyToMessageId: undefined })
    expect(buildThreads([r, old]).map((x) => x.head.id)).toEqual(['r', 'old'])
  })
})

describe('replyState', () => {
  const e = msg('e', 'Inbound', '2026-11-01T10:00:00Z')
  it('says whether an email was answered', () => {
    expect(replyState({ head: e, replies: [] })).toBe('none')
    expect(replyState({ head: e, replies: [msg('d', 'Draft', 'x')] })).toBe('drafted')
    expect(replyState({ head: e, replies: [msg('d', 'Draft', 'x'), msg('s', 'Sent', 'y')] })).toBe('sent')
  })
  it('claims nothing for a letter, or when the API does not say', () => {
    expect(replyState({ head: msg('d', 'Draft', 'x'), replies: [] })).toBeNull()
    expect(replyState({ head: { ...e, replyToMessageId: undefined }, replies: [] })).toBeNull()
  })
})

describe('oneLine', () => {
  it('uses the AI read of an insurer email, flattened and cut on a word', () => {
    const m = msg('e', 'Inbound', 'x', { analysisSummary: '**Delay** tactic.\n- They want more time to inspect the vehicle again and again and again.' })
    expect(oneLine(m)).toBe('Delay tactic. They want more time to inspect the vehicle again and again and again.')
    expect(oneLine(m, 40)).toBe('Delay tactic. They want more time to…')
  })
  it('falls back to the text', () => {
    expect(oneLine(msg('s', 'Sent', 'x'))).toBe('Body of s')
  })
})
