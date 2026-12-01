import { describe, expect, it } from 'vitest'
import { customerLetterOrder } from './customerLetters'

describe('customerLetterOrder', () => {
  it('puts the formal directive first and keeps the rest in order', () => {
    const keys = customerLetterOrder([
      { key: 'storage-deduction-rejection' },
      { key: 'directive' },
      { key: 'fee-rebuttal' },
    ]).map((d) => d.key)
    expect(keys).toEqual(['directive', 'storage-deduction-rejection', 'fee-rebuttal'])
  })

  it('leaves a list without it alone', () => {
    expect(customerLetterOrder([{ key: 'a' }, { key: 'b' }]).map((d) => d.key)).toEqual(['a', 'b'])
  })
})
