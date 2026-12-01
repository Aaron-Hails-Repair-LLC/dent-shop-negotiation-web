import { describe, expect, it } from 'vitest'
import { dtpFileName, newestSignedDtp, type CarFile } from './negotiation'

const f = (id: string, docType: string, createdAt: string, fileName = 'x.pdf'): CarFile =>
  ({ id, fileName, contentType: 'application/pdf', docType, createdAt })

describe('the signed DTP on a car', () => {
  it('is the newest SignedDtp file, never another kind', () => {
    const files = [f('a', 'SignedDtp', '2026-11-01T00:00:00Z'), f('b', 'Estimate', '2026-11-30T00:00:00Z'),
      f('c', 'SignedDtp', '2026-11-20T00:00:00Z')]
    expect(newestSignedDtp(files)?.id).toBe('c')
    expect(newestSignedDtp([f('b', 'Estimate', '2026-11-30T00:00:00Z')])).toBeNull()
  })

  it('downloads as "DTP <customer>" with the stored file type', () => {
    expect(dtpFileName({ fileName: 'IMG_1.JPG' }, 'Nina  Pickme')).toBe('DTP Nina Pickme.JPG')
    expect(dtpFileName({ fileName: 'scan.pdf' }, 'A/B: C')).toBe('DTP A B C.pdf')
    expect(dtpFileName({ fileName: 'scan.pdf' }, null)).toBe('scan.pdf')
  })
})
