import { describe, expect, it } from 'vitest'
import { looksLikeEmlName, looksLikePdfName, tooLargeMessage, MAX_UPLOAD_BYTES } from './uploads'

const file = (name: string, type = '', size = 10) =>
  ({ name, type, size }) as unknown as File

describe('uploads', () => {
  it('knows a PDF letter by name or type', () => {
    expect(looksLikePdfName(file('Kemper letter.PDF'))).toBe(true)
    expect(looksLikePdfName(file('blob', 'application/pdf'))).toBe(true)
    expect(looksLikePdfName(file('mail.eml', 'message/rfc822'))).toBe(false)
  })

  it('knows an email by name or type', () => {
    expect(looksLikeEmlName(file('mail.eml'))).toBe(true)
    expect(looksLikeEmlName(file('letter.pdf', 'application/pdf'))).toBe(false)
  })

  it('refuses a file over the limit with its size', () => {
    expect(tooLargeMessage(file('a.pdf', '', MAX_UPLOAD_BYTES))).toBeNull()
    expect(tooLargeMessage(file('a.pdf', '', MAX_UPLOAD_BYTES + 1))).toContain('25 MB')
  })
})
