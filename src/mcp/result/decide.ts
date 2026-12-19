/**
 * One entry for the reply of every dedicated tool: the tool's family picks
 * its builder (`decideJudgementReply`, `decideTradeReply`, `decideMetaReply`),
 * and the handler gets the reply in the call-result shape.
 *
 * The graph reads (`graph_query`, `graph_query_batch`) are not built here:
 * the dedicated tools read the server's raw reply, and only the host's graph
 * reads are wrapped.
 */

import { TOOL_FAMILY } from './core.js'
import type { BuildReply, DedicatedTool, ReplyDecision, ToolOutcome } from './build.js'
import { decideJudgementReply } from './judgement.js'
import { decideMetaReply, type MetaTool } from './meta.js'
import { decideTradeReply, type TradeTool } from './trade.js'
import type { JudgementTool } from './tools.js'

export type { ToolOutcome } from './build.js'
export { answered, failedWith, refusedWith, textAnswer } from './build.js'

function isJudgement(tool: DedicatedTool): tool is JudgementTool {
  return TOOL_FAMILY[tool] === 'judgement'
}

function isTrade(tool: DedicatedTool): tool is TradeTool {
  return TOOL_FAMILY[tool] === 'trade'
}

function isMeta(tool: DedicatedTool): tool is MetaTool {
  return TOOL_FAMILY[tool] === 'meta'
}

/** The reply of one call of a dedicated tool, by its family. Pure. */
export function decideReply(command: BuildReply): ReplyDecision {
  const { tool } = command
  if (isJudgement(tool)) return decideJudgementReply({ ...command, tool })
  if (isTrade(tool)) return decideTradeReply({ ...command, tool })
  if (isMeta(tool)) return decideMetaReply({ ...command, tool })
  throw new Error(`${tool} has no family of dedicated tools`)
}

/** A reply in the call-result shape an MCP tool returns. */
export interface ToolReply {
  [key: string]: unknown
  content: Array<{ type: 'text'; text: string }>
  structuredContent: Record<string, unknown>
  isError: boolean
}

export function toolReplyOf(decision: ReplyDecision): ToolReply {
  return { content: [{ type: 'text', text: decision.text }], structuredContent: decision.reply, isError: decision.isError }
}

/** Where a reply that failed its own schema is said: stderr by default. */
export type InvalidReplyLog = (line: string) => void

const toStderr: InvalidReplyLog = (line) => {
  process.stderr.write(line)
}

/** The one line that says a reply failed its schema: the tool and the key paths, never a value. */
export function invalidReplyLine(tool: DedicatedTool, paths: readonly string[]): string {
  return `chain-insights: the ${tool} reply failed its own schema at ${paths.join(', ')}; it was sent as the error output_invalid.\n`
}

export interface RespondOptions {
  /** Where a reply that failed its schema is said: stderr by default. */
  readonly log?: InvalidReplyLog
  /**
   * The text block of a success, when the tool writes its own text for the
   * model (meta_schema's compact schema). An error, and a reply that failed
   * its schema, always send the JSON of the reply.
   */
  readonly text?: string
}

/**
 * The edge of every dedicated tool's handler: builds the reply of what the
 * tool found and, when the reply failed its own schema, says so in one line
 * with the tool and the key paths.
 */
export function respond(tool: DedicatedTool, args: unknown, outcome: ToolOutcome, options: RespondOptions = {}): ToolReply {
  const decision = decideReply({ tool, arguments: args, outcome })
  if (decision.kind === 'output_invalid') (options.log ?? toStderr)(invalidReplyLine(tool, decision.paths))
  const reply = toolReplyOf(decision)
  return options.text !== undefined && !decision.isError ? { ...reply, content: [{ type: 'text', text: options.text }] } : reply
}
