// A reply that fails its own schema becomes the error output_invalid: the
// tool and the failing key paths are said, never a value of the reply. The
// path is reachable only by a defect of cia: every recorded raw reply of the
// 21 dedicated tools builds a reply that passes its schema.
import { describe, expect, it } from 'vitest'
import { answered, errorReply, outcomeOfReply, settleReply, type DedicatedTool, type Json } from '../src/mcp/result/build.js'
import { decideReply, invalidReplyLine, respond } from '../src/mcp/result/decide.js'
import { installToolLogging } from '../src/mcp/proxy.js'
import { checkReply } from '../src/mcp/result/tools.js'
import { rawRecordings } from './helpers/recorded-replies.js'
import { readV2 } from './helpers/v2-reply.js'

/** A value no log line may carry. */
const SECRET_VALUE = 'pool-list-value-that-must-never-be-logged'

function goodTokenRisk(): Json {
  const rec = rawRecordings().find((item) => item.file === 'aml_evm_token_risk/found.robinhood.json')
  if (!rec) throw new Error('no recording')
  const decision = decideReply({ tool: 'aml_evm_token_risk', arguments: rec.arguments, outcome: outcomeOfReply('aml_evm_token_risk', rec.reply) })
  if (decision.kind !== 'replied') throw new Error('the recorded reply did not build')
  return decision.reply
}

describe('a reply that fails its schema', () => {
  it('a body key renamed by mistake (pool_list) is sent as output_invalid, class failed, with the path and no value', () => {
    const good = goodTokenRisk()
    const broken = { ...good, body: { ...(good.body as Json), pool_list: [SECRET_VALUE] } }
    const decision = settleReply('aml_evm_token_risk', { network: 'robinhood' }, broken, [])
    expect(decision.kind).toBe('output_invalid')
    expect(decision.isError).toBe(true)
    expect(decision.reply).toMatchObject({
      tool: 'aml_evm_token_risk',
      body: null,
      error_detail: { code: 'output_invalid', class: 'failed', rule: 'body.pool_list' },
    })
    expect(decision.kind === 'output_invalid' && decision.paths).toEqual(['body.pool_list'])
    expect(JSON.stringify(decision.reply)).not.toContain(SECRET_VALUE)
    expect(checkReply('aml_evm_token_risk', decision.reply)).toEqual({ ok: true })
  })

  it('the edge says it in one line: the tool and the key paths, never a value', () => {
    const lines: string[] = []
    const answer = { schema: 'x', tool: 'aml_evm_deployer_screen', network: 'robinhood', input: SECRET_VALUE, found: true, input_kind: null, not_covered: [] }
    const result = respond('aml_evm_deployer_screen', { network: 'robinhood' }, answered(answer), { log: (line) => lines.push(line) })
    const { error } = readV2(result)
    expect(error).toMatchObject({ code: 'output_invalid', rule: 'body.subject.kind' })
    expect(lines).toEqual([invalidReplyLine('aml_evm_deployer_screen', ['body.subject.kind'])])
    expect(lines[0]).toContain('aml_evm_deployer_screen')
    expect(lines[0]).toContain('body.subject.kind')
    expect(lines.join('')).not.toContain(SECRET_VALUE)
    expect(JSON.stringify(result)).not.toContain(SECRET_VALUE)
  })

  it('an answer a builder cannot place (a section neither read nor named) is output_invalid at that key', () => {
    const lines: string[] = []
    const result = respond(
      'trade_bittensor_subnet_activity',
      { network: 'bittensor' },
      answered({ schema: 'x', network: 'bittensor', subnet: { netuid: 9 }, summary: null, wallets: [], trades: [], not_read: [] }),
      { log: (line) => lines.push(line) }
    )
    expect(readV2(result).error).toMatchObject({ code: 'output_invalid', rule: 'sandwiches' })
    expect(lines).toHaveLength(1)
  })

  it('the proxy writes the action-log line tool.output_invalid with the tool and the key paths, never a value', async () => {
    const events: Array<{ level: string; event: string; fields?: Record<string, unknown> }> = []
    const logger = {
      filePath: '',
      info: async (event: string, fields?: Record<string, unknown>) => void events.push({ level: 'info', event, fields }),
      error: async (event: string, fields?: Record<string, unknown>) => void events.push({ level: 'error', event, fields }),
    }
    const registered: Array<(args: unknown, extra: unknown) => Promise<unknown>> = []
    const server = {
      registerTool: (_name: string, _config: unknown, handler: (args: unknown, extra: unknown) => Promise<unknown>) => {
        registered.push(handler)
      },
    }
    const recorder = { call: async () => {} }
    installToolLogging(server as never, logger as never, recorder as never)
    const answer = { schema: 'x', tool: 'aml_evm_deployer_screen', network: 'robinhood', input: SECRET_VALUE, found: true, input_kind: null, not_covered: [] }
    ;(server.registerTool as (name: string, config: unknown, handler: () => Promise<unknown>) => void)('aml_evm_deployer_screen', {}, async () =>
      respond('aml_evm_deployer_screen', { network: 'robinhood' }, answered(answer), { log: () => {} })
    )
    await registered[0]!({ network: 'robinhood', address: SECRET_VALUE }, {})
    const invalid = events.filter((entry) => entry.event === 'tool.output_invalid')
    expect(invalid).toEqual([{ level: 'error', event: 'tool.output_invalid', fields: { tool: 'aml_evm_deployer_screen', paths: 'body.subject.kind' } }])
    expect(JSON.stringify(invalid)).not.toContain(SECRET_VALUE)
  })

  it('a good reply says nothing', () => {
    const lines: string[] = []
    respond('meta_session_context', {}, answered({ shared: false, setting: 'off', mining: 'off' }), { log: (line) => lines.push(line) })
    expect(lines).toEqual([])
  })

  it('every error reply of the 21 dedicated tools passes its own schema', () => {
    const tools: DedicatedTool[] = [
      'meta_schema', 'meta_rules', 'meta_help', 'meta_network_capabilities', 'meta_session_context', 'meta_evm_dex_lookup',
      'meta_exchange_lookup', 'meta_evm_token_lookup', 'aml_address_risk', 'aml_evm_token_risk', 'aml_transaction_risk',
      'aml_exchange_deposit_check', 'aml_evm_deployer_screen', 'trade_evm_volume_origin', 'trade_smart_flow',
      'trade_token_smart_money', 'trade_wallet_record', 'trade_bittensor_subnet_activity', 'aml_top_counterparties',
      'aml_bridge_top_wallets', 'dex_evm_decode_transaction',
    ]
    const detail = { code: 'output_invalid', rule: 'body.x', class: 'failed' as const, fix: 'f', example: '' }
    for (const tool of tools) expect(checkReply(tool, errorReply(tool, { network: 'robinhood' }, detail)), tool).toEqual({ ok: true })
  })
})

describe('output_invalid is reachable only by a defect', () => {
  it('no recorded raw reply of a dedicated tool builds an output_invalid reply', () => {
    const recordings = rawRecordings().filter((rec) => rec.tool !== 'graph_query' && rec.tool !== 'graph_query_batch')
    const invalid: string[] = []
    for (const rec of recordings) {
      const tool = rec.tool as DedicatedTool
      const decision = decideReply({ tool, arguments: rec.arguments, outcome: outcomeOfReply(tool, rec.reply) })
      if (decision.kind === 'output_invalid') invalid.push(`${rec.file}: ${decision.paths.join(', ')}`)
    }
    console.log(`dedicated_recordings=${recordings.length} output_invalid=${invalid.length}`)
    expect(recordings.length).toBeGreaterThan(60)
    expect(invalid).toEqual([])
  })
})
