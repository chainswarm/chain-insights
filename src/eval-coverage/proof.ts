import type { EvalCase, Family, ProofKind, ToolName } from './types.js'

export const PLUGIN_TOOL_PREFIX = 'mcp__plugin_chain-insights_chain-insights__'
const evm = /0x[\da-fA-F]{40}(?![\da-fA-F])/
const bittensor = /5[1-9A-HJ-NP-Za-km-z]{47}(?![1-9A-HJ-NP-Za-km-z])/
export function addresses(text: string): string[] {
  const found = text.match(new RegExp(evm.source + '|' + bittensor.source, 'g')) ?? []
  return found.map((address) => (address.startsWith('0x') ? address.toLowerCase() : address))
}
export function namesWord(text: string, word: string): boolean {
  return new RegExp('\\b' + word + '\\b').test(text)
}
export function stripNegativeGroups(pattern: string): string {
  let result = '',
    depth = 0,
    inClass = false
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '\\') {
      if (!depth) result += pattern.slice(i, i + 2)
      i++
      continue
    }
    if (c === '[') inClass = true
    if (
      !inClass &&
      c === '(' &&
      (depth || pattern.startsWith('(?!', i) || pattern.startsWith('(?<!', i))
    ) {
      depth++
      continue
    }
    if (!depth) result += c
    if (!inClass && depth && c === ')') depth--
    if (c === ']') inClass = false
  }
  return result
}
function requiresTool(pattern: string, tool: ToolName): boolean {
  // Escapes and character classes can contain pipes and parentheses.
  const text = pattern.replace(/\\.|\[(?:\\.|[^\]\\])*\]/gs, ' ')
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++
    if (text[i] === ')') depth--
    if (text[i] === '|' && depth === 0) {
      if (!namesWord(text.slice(start, i), tool)) return false
      start = i + 1
    }
  }
  return namesWord(text.slice(start), tool)
}
export function proofOf(
  evalCase: EvalCase,
  tool: ToolName,
  recorded: ReadonlySet<string>
): ProofKind | null {
  const { graders, prompt, style, tags } = evalCase
  if (
    graders.some(
      (g) =>
        g.type === 'tool_used' && g.tool === PLUGIN_TOOL_PREFIX + tool && g.max !== 0 && g.min !== 0
    )
  )
    return 'calls'
  if (
    new RegExp(`"tool"\\s*:\\s*"${tool}"|\\bThe ${tool} answer\\b`).test(prompt) ||
    (style === 'pasted-answer' && tags.includes('tool:' + tool))
  ) {
    const found = addresses(prompt)
    if (found.length && found.every((a) => recorded.has(a))) return 'reads'
  }
  if (
    graders.some(
      (g) =>
        g.type === 'regex' &&
        g.target === 'last_message' &&
        (g.match === 'contains' || (typeof g.match === 'object' && g.match.n > 0)) &&
        requiresTool(stripNegativeGroups(g.pattern), tool)
    )
  )
    return 'plans'
  return null
}
export function familiesOf({ tags, text }: EvalCase): Family[] {
  const families: Family[] = ['bittensor', 'evm']
  const explicit = families.filter((f) => tags.includes('family:' + f))
  if (explicit.length) return explicit.length === 1 ? explicit : []
  const subnet = tags.includes('subnet') || /\bbittensor\b/i.test(text)
  const chain = evm.test(text) || /\brobinhood\b/i.test(text)
  return subnet === chain ? [] : [subnet ? 'bittensor' : 'evm']
}
