import type { DraftVoice } from '@/api/types'

/** The longest notes a new letter takes: the API's limit (owner 2026-12-01, the same as the
 *  feedback box: owners paste whole sets of instructions). */
export const MAX_LETTER_NOTES = 20_000

/** The letter named on the buttons, so nobody writes the wrong one. */
export function letterLabel(voice: DraftVoice | null): string {
  if (voice === 'Customer') return 'customer letter'
  if (voice === 'Shop') return 'shop letter'
  return 'letter'
}

/** What to say under the notes box: nothing until the limit is near, then how much is left, then
 *  how far over it is (the box never cuts a paste). */
export function notesHint(length: number): string | null {
  const left = MAX_LETTER_NOTES - length
  const n = (k: number) => `${k.toLocaleString('en-US')} character${k === 1 ? '' : 's'}`
  if (left < 0) return `${n(-left)} over the 20,000 limit. Shorten it to write the letter.`
  if (left <= 500) return `${n(left)} left.`
  return null
}
