/** The "Customer forwards" letters in the order the owner sends them: the formal directive &
 *  notice of representation first (owner 2026-12-01), the rest as the API sent them. */
export const FIRST_CUSTOMER_LETTER = 'directive'

export function customerLetterOrder<T extends { key: string }>(docs: T[]): T[] {
  const first = docs.filter((d) => d.key === FIRST_CUSTOMER_LETTER)
  return [...first, ...docs.filter((d) => d.key !== FIRST_CUSTOMER_LETTER)]
}
