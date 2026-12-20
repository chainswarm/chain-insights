/**
 * A graph query under the wrong layer word is sent once more under the right one.
 *
 * The graph server refuses a name its layer does not serve, at no cost. When the
 * right layer admits the query, the refusal's `error_detail.example` is the
 * caller's own query with only the word after `USE` changed. That form, and no
 * other, is sent again. Which layer serves which name is the server's knowledge:
 * this package holds no list of names. An older server sends another example, and
 * its refusal is returned as it came.
 */

import { membersOf, withMembers, type BatchResult } from './batch-busy-retry.js'
import { errorFromServer } from './result/errors.js'

type Args = Record<string, unknown>

const LAYER_WORD = /^(\s*USE\s+)(topology|facts|chain)\b([\s\S]*)$/i
/** A refusal with another cause than the layer: payment, a spent free tier, a malformed key. */
const OTHER_CAUSE = /payment|free_tier|key/

function isRecord(value: unknown): value is Args {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The corrected query a refusal offers for `query`, and the sentence the reply
 * opens with: `note` when it was answered, `unanswered` when no answer came
 * back; else null. Pure.
 */
export function layerCorrection(query: unknown, errorDetail: unknown): { readonly query: string; readonly note: string; readonly unanswered: string } | null {
  const refusal = errorFromServer(errorDetail)
  // Never after a kill (a timeout), a busy layer or a failure: their class is not `refused`.
  if (refusal?.class !== 'refused' || OTHER_CAUSE.test(refusal.code)) return null
  if (typeof query !== 'string' || !isRecord(errorDetail) || typeof errorDetail.example !== 'string') return null
  const [, use, from, rest] = LAYER_WORD.exec(query) ?? []
  const [, exampleUse, to, exampleRest] = LAYER_WORD.exec(errorDetail.example) ?? []
  if (from === undefined || from === to || use !== exampleUse || rest !== exampleRest) return null
  return {
    query: errorDetail.example,
    note: `Layer corrected from ${from} to ${to}. The time limit and the cost of ${to} apply.`,
    unanswered: `The query was sent once more on ${to} and no answer came back. It may have been billed.`,
  }
}

/**
 * Sends a graph read, and once more what the server refused with a corrected
 * query: the query of graph_query, or only the refused members of a batch.
 * `corrected` gets the arguments that were answered and the notes for the reply.
 * The second answer stands, a refusal too.
 */
export async function withLayerCorrection(
  args: Args,
  send: (args: Args) => Promise<BatchResult>,
  corrected: (args: Args, notes: readonly string[]) => void
): Promise<BatchResult> {
  const first = await send(args)
  if (!Array.isArray(args.queries)) {
    const fix = layerCorrection(args.query, isRecord(first.structuredContent) ? first.structuredContent.error_detail : undefined)
    if (fix === null) return first
    const again = { ...args, query: fix.query }
    corrected(again, [fix.note])
    return send(again)
  }
  const queries: unknown[] = args.queries
  const members = membersOf(first)
  if (members?.length !== queries.length) return first
  const fixes = members.flatMap((member, index) => {
    const entry = queries[index]
    const fix = isRecord(entry) ? layerCorrection(entry.query, member.error_detail) : null
    return fix === null ? [] : [{ ...fix, index, entry: { id: String(member.id), query: fix.query } }]
  })
  if (fixes.length === 0) return first
  const say = (kind: 'note' | 'unanswered') => fixes.map((fix) => `[${fix.entry.id}] ${fix[kind]}`)
  // The answers of the first send are paid for: a second send that breaks off leaves them as they came, and is said.
  const fresh = membersOf(await send({ ...args, queries: fixes.map(({ entry }) => entry) }).catch(() => first))
  if (fresh?.length !== fixes.length || fresh === members) {
    corrected(args, say('unanswered'))
    return first
  }
  const byIndex = new Map(fixes.map((fix, position) => [fix.index, { ...fix, member: fresh[position] }]))
  corrected(
    { ...args, queries: queries.map((entry, index) => byIndex.get(index)?.entry ?? entry) },
    say('note')
  )
  return withMembers(first, members.map((member, index) => byIndex.get(index)?.member ?? member))
}

function withHint(reply: Args, said: string): Args {
  return { ...reply, hint: typeof reply.hint === 'string' && reply.hint !== '' ? `${said} ${reply.hint}` : said }
}

/**
 * A graph reply whose `hint` opens with the notes: in its structured content,
 * and in each text block that is a JSON object, whatever the order of its keys.
 * A text block of plain words stays as it is.
 */
export function withLayerNotes<T extends { content?: { type: string; text?: string }[]; structuredContent?: unknown }>(
  result: T,
  notes: readonly string[]
): T {
  if (notes.length === 0) return result
  const said = notes.join(' ')
  const content = result.content?.map((block) => {
    try {
      const parsed: unknown = JSON.parse(block.text ?? '')
      return isRecord(parsed) ? { ...block, text: JSON.stringify(withHint(parsed, said), null, 2) } : block
    } catch {
      return block
    }
  })
  const structured = result.structuredContent
  return { ...result, content, ...(isRecord(structured) ? { structuredContent: withHint(structured, said) } : {}) }
}
