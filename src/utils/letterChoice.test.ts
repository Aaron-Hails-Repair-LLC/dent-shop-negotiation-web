import { describe, expect, it } from 'vitest'
import { letterLabel, notesHint } from './letterChoice'

describe('letterChoice', () => {
  it('names the letter by who it is from', () => {
    expect(letterLabel('Shop')).toBe('shop letter')
    expect(letterLabel('Customer')).toBe('customer letter')
    expect(letterLabel(null)).toBe('letter')
  })

  it('says nothing until the limit is near, then what is left, then how far over', () => {
    expect(notesHint(100)).toBeNull()
    expect(notesHint(19_500)).toBe('500 characters left.')
    expect(notesHint(21_234)).toBe('1,234 characters over the 20,000 limit. Shorten it to write the letter.')
  })
})
