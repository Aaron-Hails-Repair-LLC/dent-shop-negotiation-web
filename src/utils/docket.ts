import type { NegMessage } from '@/api/types'

/* The negotiation record as threads (owner 2026-12-04: "in one claim there's like 6+ emails and
   it takes too long to scroll … a dropdown for each email"). Each insurer email heads a thread
   with the letters written in reply to it (the API's `replyToMessageId`); a letter that answers
   no email on the case (or an older API that doesn't say) stands on its own. Threads are newest
   first by their own date, so an email keeps its place when a reply is written to it later;
   the replies inside a thread read oldest to newest, like a conversation. */

export interface DocketRow {
  m: NegMessage
  /** The thread this row belongs to: its first message's id (its own id for a thread head). */
  threadId: string
  /** 0 = a thread head; 1 = a letter written in reply to the head. */
  depth: 0 | 1
  /** The last row of its thread: where the thread's "write a reply" box goes. */
  last: boolean
}

export interface DocketThread {
  head: NegMessage
  replies: NegMessage[]
}

const when = (m: NegMessage) => m.occurredAt ?? m.createdAt

export function buildThreads(messages: NegMessage[]): DocketThread[] {
  const inbound = new Set(messages.filter((m) => m.kind === 'Inbound').map((m) => m.id))
  const replies = new Map<string, NegMessage[]>()
  const heads: NegMessage[] = []
  for (const m of messages) {
    const to = m.kind !== 'Inbound' ? m.replyToMessageId : null
    if (to && inbound.has(to)) {
      const list = replies.get(to) ?? []
      list.push(m)
      replies.set(to, list)
    } else heads.push(m)
  }
  return heads
    .sort((a, b) => when(b).localeCompare(when(a)) || b.createdAt.localeCompare(a.createdAt))
    .map((head) => ({
      head,
      replies: (replies.get(head.id) ?? []).sort((a, b) => when(a).localeCompare(when(b))),
    }))
}

export function docketRows(threads: DocketThread[]): DocketRow[] {
  return threads.flatMap((t) => {
    const rows: DocketRow[] = [{ m: t.head, threadId: t.head.id, depth: 0, last: t.replies.length === 0 }]
    t.replies.forEach((r, i) =>
      rows.push({ m: r, threadId: t.head.id, depth: 1, last: i === t.replies.length - 1 }),
    )
    return rows
  })
}

/** Where an insurer email stands. `null` when the API doesn't say which letter answers which
 *  email (an older API): then nothing is claimed. */
export function replyState(t: DocketThread): 'sent' | 'drafted' | 'none' | null {
  if (t.head.kind !== 'Inbound') return null
  if (t.replies.some((r) => r.kind === 'Sent')) return 'sent'
  if (t.replies.some((r) => r.kind === 'Draft')) return 'drafted'
  return t.head.replyToMessageId === undefined ? null : 'none'
}

/** One line for a closed row: the AI read of an insurer email, else the start of the text. */
export function oneLine(m: NegMessage, max = 150): string {
  const source = m.kind === 'Inbound' && m.analysisSummary ? m.analysisSummary : m.body
  const flat = source
    .replace(/\*\*|__|^#+\s*|^\s*[-*]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (flat.length <= max) return flat
  const cut = flat.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.–—-]+$/, '')}…`
}
