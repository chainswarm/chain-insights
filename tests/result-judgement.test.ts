// The five judgement tools reply in chain-insights.result.v2: one builder for
// the family (decideJudgementReply), every recorded raw reply through it, the
// placement of each key of a tool's answer, and the errors with their codes.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AddressCardDocument } from '../src/mcp/address-card.js'
import { handleAmlAddressRisk, type AddressRiskDependencies } from '../src/mcp/address-risk.js'
import { handleAmlDeployerScreen, type AmlDeployerScreenResult, type DeployerScreenDependencies } from '../src/mcp/deployer-screen.js'
import { handleAmlExchangeDepositCheck, type ExchangeDepositCheckDependencies } from '../src/mcp/exchange-deposit-check.js'
import { handleAmlTokenRisk, type TokenRiskDependencies } from '../src/mcp/token-risk.js'
import { handleAmlTransactionRisk, type TransactionRiskDependencies } from '../src/mcp/transaction-risk.js'
import { answered, failedWith, outcomeOfReply, type Json } from '../src/mcp/result/build.js'
import { TOOL_FAMILY } from '../src/mcp/result/core.js'
import {
  ADDRESS_RISK_PLACES,
  DEPLOYER_SCREEN_PLACES,
  DEPOSIT_CHECK_PLACES,
  TOKEN_RISK_PLACES,
  TRANSACTION_RISK_PLACES,
  decideJudgementReply,
} from '../src/mcp/result/judgement.js'
import { TOOL_RESULT_SCHEMAS, checkReply, type JudgementTool } from '../src/mcp/result/tools.js'
import { rawRecordings, type RawRecording } from './helpers/recorded-replies.js'
import { madeUpAddress } from './helpers/result-samples.js'
import { readV2 } from './helpers/v2-reply.js'

const root = join(import.meta.dirname, '..')
const JUDGEMENT_TOOLS: JudgementTool[] = ['aml_address_risk', 'aml_token_risk', 'aml_transaction_risk', 'aml_exchange_deposit_check', 'aml_deployer_screen']
const PLACES: Record<JudgementTool, Readonly<Record<string, string>>> = {
  aml_address_risk: ADDRESS_RISK_PLACES,
  aml_token_risk: TOKEN_RISK_PLACES,
  aml_transaction_risk: TRANSACTION_RISK_PLACES,
  aml_exchange_deposit_check: DEPOSIT_CHECK_PLACES,
  aml_deployer_screen: DEPLOYER_SCREEN_PLACES,
}
const recordings = rawRecordings().filter((rec) => (JUDGEMENT_TOOLS as string[]).includes(rec.tool))

function built(rec: RawRecording, change: (structured: Json) => Json = (structured) => structured) {
  const tool = rec.tool as JudgementTool
  const outcome = outcomeOfReply(tool, rec.reply)
  return decideJudgementReply({
    tool,
    arguments: rec.arguments,
    outcome: outcome.kind === 'answer' ? answered(change(outcome.structured)) : outcome,
  })
}

function recording(file: string): RawRecording {
  const found = recordings.find((rec) => rec.file === file)
  if (!found) throw new Error(`no recording ${file}`)
  return found
}

function replyOf(rec: RawRecording, change?: (structured: Json) => Json): Json {
  const decision = built(rec, change)
  if (decision.kind !== 'replied') throw new Error(`${rec.file}: ${decision.paths.join(', ')}`)
  return decision.reply
}

/** Dependencies that refuse to be used: an argument refusal sends no read. The clock is the only one left unset. */
function untouched<T>(): T {
  return new Proxy(
    {},
    {
      get: (_target, name) =>
        name === 'now'
          ? undefined
          : () => {
              throw new Error('no read may be sent')
            },
    }
  ) as T
}

/** A screen of a token the graph holds, as the tool answers it. */
function screen(overrides: Partial<AmlDeployerScreenResult> = {}): AmlDeployerScreenResult {
  return {
    schema: 'chain-insights.aml-deployer-screen.v1',
    tool: 'aml_deployer_screen',
    network: 'robinhood',
    input: madeUpAddress(7),
    found: true,
    input_kind: 'token',
    token: { address: madeUpAddress(7), roles: [] },
    creation: null,
    launcher: null,
    launcher_resolved: null,
    first_funder: null,
    bridged_in: null,
    not_covered: ['launcher', 'bridge_out'],
    hint: 'A hint.',
    ...overrides,
  }
}

describe('judgement tools: every recorded raw reply through the family builder', () => {
  it('names the five judgement tools of the family table', () => {
    expect(JUDGEMENT_TOOLS.every((tool) => TOOL_FAMILY[tool] === 'judgement')).toBe(true)
    expect(Object.values(TOOL_FAMILY).filter((family) => family === 'judgement')).toHaveLength(5)
  })

  it.each(JUDGEMENT_TOOLS)('%s: each recorded raw reply builds a reply that passes its own declared schema', (tool) => {
    const own = recordings.filter((rec) => rec.tool === tool)
    expect(own.length).toBeGreaterThan(0)
    const failed: string[] = []
    for (const rec of own) {
      const decision = built(rec)
      if (decision.kind !== 'replied') failed.push(`${rec.file}: output_invalid at ${decision.paths.join(', ')}`)
      else if (decision.unnamed.length > 0) failed.push(`${rec.file}: unnamed ${decision.unnamed.join(', ')}`)
      else if (!TOOL_RESULT_SCHEMAS[tool].safeParse(decision.reply).success) failed.push(`${rec.file}: refused by the declared schema`)
    }
    console.log(`judgement ${tool} recorded=${own.length} passed=${own.length - failed.length}`)
    expect(failed).toEqual([])
  })

  it.each(JUDGEMENT_TOOLS)('%s: places every key of the answer where its table says', (tool) => {
    for (const rec of recordings.filter((item) => item.tool === tool && item.reply.isError !== true)) {
      const structured = outcomeOfReply(tool, rec.reply)
      if (structured.kind !== 'answer') continue
      const reply = replyOf(rec)
      const detail = (reply.body as Json).detail as Json
      for (const [key, place] of Object.entries(PLACES[tool])) {
        // The risk block is split by its own table: the word to the body, the rest to detail.risk.
        if (!(key in structured.structured) || key === 'risk') continue
        if (place === 'detail') expect(detail[key], `${rec.file} ${key}`).toEqual(structured.structured[key])
        else expect(key in detail, `${rec.file} ${key} stays out of detail`).toBe(false)
      }
    }
  })
})

describe('judgement tools: the body', () => {
  it('aml_address_risk: the word and who set it, the reasons, the exposure; the rest of the risk block in detail', () => {
    const rec = recording('aml_address_risk/found.robinhood.json')
    const reply = replyOf(rec)
    const raw = outcomeOfReply('aml_address_risk', rec.reply)
    if (raw.kind !== 'answer') throw new Error('no answer')
    const risk = raw.structured.risk as Json
    const body = reply.body as Json
    expect(reply).toMatchObject({ family: 'judgement', found: true, network: 'robinhood' })
    expect(body.subject).toEqual({ kind: 'address', id: raw.structured.address })
    expect(body.word).toMatchObject({ scale: 'risk', value: risk.word, set_by: risk.set_by })
    expect(body.exposure).toEqual(raw.structured.exposure)
    expect(Object.keys((body.detail as Json).risk as Json)).not.toContain('word')
    expect(((body.detail as Json).risk as Json).card_version).toEqual(risk.card_version)
  })

  it('a risk word or a standing from a later server is read tolerantly: unknown with the server word, never output_invalid', () => {
    const rec = recording('aml_address_risk/found.robinhood.json')
    const decision = built(rec, (structured) => {
      const risk = structured.risk as Json
      return { ...structured, risk: { ...risk, word: 'severe', reasons: [{ word: 'w', plain: 'A sentence.', standing: 'rumoured' }] } }
    })
    expect(decision.kind).toBe('replied')
    expect((decision.reply.body as Json).word).toMatchObject({ value: 'unknown', server_word: 'severe' })
    expect((decision.reply.body as Json).reasons).toEqual([{ plain: 'A sentence.', standing: 'unknown', server_word: 'rumoured', code: 'w' }])
  })

  it('aml_token_risk: a cut pool or party list is a part not read, code cut', () => {
    const reply = replyOf(recording('aml_token_risk/found.robinhood.json'), (structured) => ({
      ...structured,
      pools_truncated: true,
      parties_truncated: true,
    }))
    expect(reply.not_read).toEqual(
      expect.arrayContaining([
        { part: 'pools', code: 'cut', reason: 'The pools list was cut.' },
        { part: 'parties', code: 'cut', reason: 'The parties list was cut.' },
      ])
    )
    expect(JSON.stringify(reply)).not.toContain('pools_truncated')
  })

  it('aml_transaction_risk: the subject is the transaction; a cut movement list is a part not read', () => {
    const rec = recording('aml_transaction_risk/found.robinhood.json')
    const reply = replyOf(rec, (structured) => ({ ...structured, movements_truncated: true }))
    expect((reply.body as Json).subject).toEqual({ kind: 'transaction', id: expect.stringMatching(/^0x[0-9a-f]{64}$/) })
    expect(reply.not_read).toContainEqual({ part: 'movements', code: 'cut', reason: 'The movements list was cut.' })
    expect((reply.body as Json).exposure).toBeNull()
  })

  it('aml_exchange_deposit_check: a role on the exchange_role scale, never a risk word; none when the address has no role', () => {
    const found = replyOf(recording('aml_exchange_deposit_check/found.robinhood.json'))
    expect((found.body as Json).word).toMatchObject({ scale: 'exchange_role' })
    const none = replyOf(recording('aml_exchange_deposit_check/not_found.robinhood.json'))
    expect((none.body as Json).word).toEqual({ scale: 'exchange_role', value: 'none', set_by: 'none' })
    expect(none.found).toBe(false)
    const inferred = replyOf(recording('aml_exchange_deposit_check/found.robinhood.json'), (structured) => ({
      ...structured,
      exchange_role: null,
      inferred: true,
      inferred_role: 'hot_wallet',
    }))
    expect((inferred.body as Json).word).toEqual({ scale: 'exchange_role', value: 'hot_wallet', set_by: 'model' })
    // A marked role and a guess together: the mark is the word, the guess stays in detail.
    const both = replyOf(recording('aml_exchange_deposit_check/found.robinhood.json'), (structured) => ({
      ...structured,
      exchange_role: 'deposit',
      inferred: true,
      inferred_role: 'hot_wallet',
    }))
    expect((both.body as Json).word).toEqual({ scale: 'exchange_role', value: 'deposit', set_by: 'mark' })
    expect(((both.body as Json).detail as Json).inferred_role).toBe('hot_wallet')
  })

  it('aml_deployer_screen: a token stays a token, a wallet is the deployer, no word, and not_covered parts are not read', () => {
    const token = decideJudgementReply({ tool: 'aml_deployer_screen', arguments: {}, outcome: answered(screen()) })
    if (token.kind !== 'replied') throw new Error(token.paths.join(', '))
    expect(token.reply).toMatchObject({ found: true, body: { subject: { kind: 'token', id: madeUpAddress(7) }, word: null, reasons: [] } })
    expect(token.reply.not_read).toEqual([
      { part: 'launcher', code: 'not_covered', reason: 'The graph cannot see this part yet.' },
      { part: 'bridge_out', code: 'not_covered', reason: 'The graph cannot see this part yet.' },
    ])
    expect(JSON.stringify(token.reply)).not.toContain('"not_covered":')
    const wallet = decideJudgementReply({ tool: 'aml_deployer_screen', arguments: {}, outcome: answered(screen({ input_kind: 'wallet' })) })
    expect(wallet.reply).toMatchObject({ body: { subject: { kind: 'deployer' } } })
  })

  it('aml_deployer_screen: no kind only beside found false; a kind-less found screen is a defect, never sent', () => {
    const missing = decideJudgementReply({
      tool: 'aml_deployer_screen',
      arguments: {},
      outcome: answered(screen({ found: false, input_kind: null, token: null })),
    })
    expect(missing).toMatchObject({ kind: 'replied', reply: { found: false, body: { subject: { kind: null } } } })
    const broken = decideJudgementReply({ tool: 'aml_deployer_screen', arguments: {}, outcome: answered(screen({ input_kind: null })) })
    expect(broken).toMatchObject({ kind: 'output_invalid', paths: ['body.subject.kind'] })
  })
})

describe('judgement tools: errors carry a code', () => {
  it('a bad address is invalid_argument, rule address, class refused, body null, and no read is sent', async () => {
    const result = await handleAmlAddressRisk({ network: 'robinhood', address: '0x12' }, untouched<AddressRiskDependencies>())
    const { reply, error, isError } = readV2(result)
    expect(isError).toBe(true)
    expect(reply.body).toBeNull()
    expect(error).toMatchObject({ code: 'invalid_argument', rule: 'address', class: 'refused' })
  })

  it.each([
    ['aml_token_risk', (args: Json) => handleAmlTokenRisk(args, untouched<TokenRiskDependencies>())],
    ['aml_exchange_deposit_check', (args: Json) => handleAmlExchangeDepositCheck(args, untouched<ExchangeDepositCheckDependencies>())],
    ['aml_deployer_screen', (args: Json) => handleAmlDeployerScreen(args, untouched<DeployerScreenDependencies>())],
  ] as const)('%s refuses a bad address with the same error object', async (tool, run) => {
    const { reply, error } = readV2(await run({ network: 'robinhood', address: 'TCITY' }))
    expect(reply).toMatchObject({ tool, family: 'judgement', network: 'robinhood', body: null })
    expect(error).toMatchObject({ code: 'invalid_argument', rule: 'address', class: 'refused' })
  })

  it('aml_transaction_risk refuses a bad hash: rule tx_hash', async () => {
    const { error } = readV2(await handleAmlTransactionRisk({ network: 'robinhood', tx_hash: '0x12' }, untouched<TransactionRiskDependencies>()))
    expect(error).toMatchObject({ code: 'invalid_argument', rule: 'tx_hash', class: 'refused' })
  })

  it('a read that times out is the error timeout, class killed: never found false, never no risk', async () => {
    const deps: AddressRiskDependencies = {
      loadAddressCard: async () => ({
        document: JSON.parse(readFileSync(join(root, 'registry', 'address-card.json'), 'utf8')) as AddressCardDocument,
        source: 'packaged',
      }),
      loadExchangeRegistry: async () => {
        throw new Error('offline')
      },
      graphQueryBatch: async () => {
        throw new Error('MCP error -32001: Request timed out')
      },
      describeFailure: (err) => `MCP call failed: ${(err as Error).message}`,
    }
    const { reply, error } = readV2(await handleAmlAddressRisk({ network: 'robinhood', address: madeUpAddress(3) }, deps))
    expect(error).toMatchObject({ code: 'timeout', class: 'killed' })
    expect(reply.found).toBeNull()
  })

  it('a server refusal in the text keeps the server code and its class', () => {
    const decision = decideJudgementReply({
      tool: 'aml_token_risk',
      arguments: { network: 'robinhood' },
      outcome: failedWith('The token risk read failed: family_behind: the money family is 120000 blocks behind This is not "no risk".'),
    })
    expect(decision.reply.error_detail).toMatchObject({ code: 'family_behind', class: 'refused' })
    expect(checkReply('aml_token_risk', decision.reply)).toEqual({ ok: true })
  })
})

describe('judgement tools: the handler files', () => {
  it.each(['address-risk', 'token-risk', 'transaction-risk', 'exchange-deposit-check', 'deployer-screen'])(
    'src/mcp/%s.ts holds no errorResult of its own: its replies are built in one place',
    (name) => {
      const source = readFileSync(join(root, 'src', 'mcp', `${name}.ts`), 'utf8')
      expect(source).not.toMatch(/function errorResult/)
      expect(source).toMatch(/respond\('aml_/)
    }
  )
})
