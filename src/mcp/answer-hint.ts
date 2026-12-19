/**
 * The two answer rules that still slip in long answers, carried on every
 * graph reply in the result's `hint` field. Claude Code has a Stop hook that
 * reads the answer; Codex and Claude Desktop have no such hook, and in the
 * loop's third prompt set they broke one of these two rules in three of
 * thirteen conversations. The reply is the one thing every host hands the
 * model right before it writes, so the rules ride on it. A `hint` the
 * server already set is kept.
 */

import { addressRuleOf } from './network-address.js'

export const ANSWER_HINT =
  'Answer: write every address in full (0x plus 40 characters), also when it repeats one named earlier and also when the user asks for shorter ones (name them instead); ' +
  'a transfer moves tokens, so write "tokens worth about N USD", never "sent N USD" or a $ figure; ' +
  'never draw the flows in text, ASCII or Mermaid, the host draws them.'

/**
 * The answer hint in the words of one network's addresses: ANSWER_HINT itself
 * for a network of 0x addresses, and the key's own length and case rule for a
 * network of account keys (src/mcp/network-address.ts).
 */
export function answerHintFor(network: string): string {
  const rule = addressRuleOf(network)
  if (rule.family === 'evm') return ANSWER_HINT
  return ANSWER_HINT.replace(
    '(0x plus 40 characters)',
    `(the ${rule.label} account key, all 48 characters, its case as written)`
  )
}

export const FLOW_GAP_HINT =
  'A FlowGap is a transaction evidence marker outside money walks. For an exchange boundary, pass its pinned next_read to dex_evm_decode_transaction and follow only its own proven swap. ' +
  'Follow each distinct next_read once using its tool and arguments. Use the result only when its block hash matches expected_block_hash. ' +
  'If the read is absent, refused, or inconclusive, report the last verified movement and leave the payer or destination unresolved. ' +
  'A supported native_funding read resolves only its cited native payments. transfer_evidence shows observed transfers and leaves competing credits unresolved unless their allocation is proven. ' +
  'Report native funding and unresolved token continuations separately. Cite gap evidence from source_references. Cite any other transfer separately by its own log_index. ' +
  'Report each observed payout separately. Equal totals alone do not link a particular credit to a payout.'

export const FLOW_GAP_TOOL_GUIDANCE =
  'For one known transaction, ask USE chain for Transaction.flow_gaps when the network schema lists it. ' +
  FLOW_GAP_HINT

type TextBlock = { type: string; text?: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The structured content with the hint set when the server left it empty. */
export function withAnswerHint(structuredContent: unknown): unknown {
  if (!isRecord(structuredContent) || !isRecord(structuredContent.facts)) return structuredContent
  const { query, queries } = structuredContent.facts
  const containsGap = (item: unknown) =>
    isRecord(item) && Array.isArray(item.flow_gaps) && item.flow_gaps.some((gap) =>
      isRecord(gap) && gap.label === 'FlowGap' && gap.attachment === 'HAS_FLOW_GAP'
    )
  if (containsGap(query) || (Array.isArray(queries) && queries.some(containsGap))) {
    const current = typeof structuredContent.hint === 'string' ? structuredContent.hint.trim() : ''
    if (current.includes(FLOW_GAP_HINT)) return structuredContent
    return { ...structuredContent, hint: `${current || ANSWER_HINT} ${FLOW_GAP_HINT}` }
  }
  if (typeof structuredContent.hint === 'string' && structuredContent.hint.trim()) return structuredContent
  return { ...structuredContent, hint: ANSWER_HINT }
}

/** A graph tool result whose structured content and single JSON text block both carry the hint. */
export function withAnswerHintResult<T extends { content?: TextBlock[]; structuredContent?: unknown }>(result: T): T {
  const structured = withAnswerHint(result.structuredContent)
  if (structured === result.structuredContent) return result
  const content = result.content ?? []
  const only = content.length === 1 && content[0]?.type === 'text' ? content[0] : null
  let parsed: unknown = undefined
  try {
    parsed = only?.text ? JSON.parse(only.text) : undefined
  } catch {
    parsed = undefined
  }
  const textIsStructured = parsed !== undefined && JSON.stringify(parsed) === JSON.stringify(result.structuredContent)
  return { ...result, structuredContent: structured, content: textIsStructured ? [{ ...only, text: JSON.stringify(structured) }] : content }
}
