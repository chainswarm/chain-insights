import {riskSample} from './helpers/risk-view.js'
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
const JUDGEMENT_TOOLS: JudgementTool[] = ['aml_address_risk', 'aml_evm_token_risk', 'aml_transaction_risk', 'aml_exchange_deposit_check', 'aml_evm_deployer_screen']
const PLACES: Record<JudgementTool, Readonly<Record<string, string>>> = {
  aml_address_risk: ADDRESS_RISK_PLACES,
  aml_evm_token_risk: TOKEN_RISK_PLACES,
  aml_transaction_risk: TRANSACTION_RISK_PLACES,
  aml_exchange_deposit_check: DEPOSIT_CHECK_PLACES,
  aml_evm_deployer_screen: DEPLOYER_SCREEN_PLACES,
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
    tool: 'aml_evm_deployer_screen',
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

  it('aml_evm_token_risk: a cut pool or party list is a part not read, code cut', () => {
    const reply = replyOf(recording('aml_evm_token_risk/found.robinhood.json'), (structured) => ({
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
      is_deposit: false,
      exchange_role: null,
      swept: [],
      inferred: true,
      inferred_role: 'hot_wallet',
    }))
    // A model guess never stands in the word: it stays in detail, named as inferred.
    expect((inferred.body as Json).word).toEqual({ scale: 'exchange_role', value: 'none', set_by: 'none' })
    expect((inferred.body as Json).detail).toMatchObject({ inferred: true, inferred_role: 'hot_wallet' })
  })

  it('aml_evm_deployer_screen: a token stays a token, a wallet is the deployer, no word, and not_covered parts are not read', () => {
    const token = decideJudgementReply({ tool: 'aml_evm_deployer_screen', arguments: {}, outcome: answered(screen()) })
    if (token.kind !== 'replied') throw new Error(token.paths.join(', '))
    expect(token.reply).toMatchObject({ found: true, body: { subject: { kind: 'token', id: madeUpAddress(7) }, word: null, reasons: [] } })
    expect(token.reply.not_read).toEqual([
      { part: 'launcher', code: 'not_covered', reason: 'The graph cannot see this part yet.' },
      { part: 'bridge_out', code: 'not_covered', reason: 'The graph cannot see this part yet.' },
    ])
    expect(JSON.stringify(token.reply)).not.toContain('"not_covered":')
    const wallet = decideJudgementReply({ tool: 'aml_evm_deployer_screen', arguments: {}, outcome: answered(screen({ input_kind: 'wallet' })) })
    expect(wallet.reply).toMatchObject({ body: { subject: { kind: 'deployer' } } })
  })

  it('aml_evm_deployer_screen: no kind only beside found false; a kind-less found screen is a defect, never sent', () => {
    const missing = decideJudgementReply({
      tool: 'aml_evm_deployer_screen',
      arguments: {},
      outcome: answered(screen({ found: false, input_kind: null, token: null })),
    })
    expect(missing).toMatchObject({ kind: 'replied', reply: { found: false, body: { subject: { kind: null } } } })
    const broken = decideJudgementReply({ tool: 'aml_evm_deployer_screen', arguments: {}, outcome: answered(screen({ input_kind: null })) })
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
    ['aml_evm_token_risk', (args: Json) => handleAmlTokenRisk(args, untouched<TokenRiskDependencies>())],
    ['aml_exchange_deposit_check', (args: Json) => handleAmlExchangeDepositCheck(args, untouched<ExchangeDepositCheckDependencies>())],
    ['aml_evm_deployer_screen', (args: Json) => handleAmlDeployerScreen(args, untouched<DeployerScreenDependencies>())],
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
      tool: 'aml_evm_token_risk',
      arguments: { network: 'robinhood' },
      outcome: failedWith('The token risk read failed: family_behind: the money family is 120000 blocks behind This is not "no risk".'),
    })
    expect(decision.reply.error_detail).toMatchObject({ code: 'family_behind', class: 'refused' })
    expect(checkReply('aml_evm_token_risk', decision.reply)).toEqual({ ok: true })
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

describe('versioned risk', () => {
  const { key, network, other, input, view, score, wallet, source } = riskSample
  it('refuses other versions, native tokens and invalid transactions before asking for a view', async () => {
    let calls = 0
    const deps = {
      riskView: async () => {
        calls++
        throw Error()
      },
    }
    for (const result of [
      await handleAmlAddressRisk({ ...input, cursor: 'old' }, deps as AddressRiskDependencies),
      await handleAmlAddressRisk({ ...input, result_version: 4 }, deps as AddressRiskDependencies),
      await handleAmlTokenRisk({ ...input, network: 'bittensor' }, deps as TokenRiskDependencies),
      await handleAmlTransactionRisk(
        { ...input, tx_hash: 'bad' },
        deps as TransactionRiskDependencies
      ),
    ])
      expect(result.isError).toBe(true)
    expect(calls).toBe(0)
    const { PaymentRequiredError } = await import('../src/mcp/client.js')
    const stop = await handleAmlAddressRisk(input, {
      riskView: async () => { throw new PaymentRequiredError('internal diagnostic') },
    } as AddressRiskDependencies)
    expect(stop.structuredContent).toMatchObject({
      schema: 'chain-insights.result.v3', body: null, found: null,
      error_detail: { code: 'payment_required', fix: expect.stringMatching(/allowance/i) },
    })
    expect(JSON.stringify(stop)).not.toMatch(/retry the whole|internal diagnostic/i)
  })

  it('pins default and explicit version 2 for every party on a versioned server', async () => {
    const { riskViewClient } = await import('../src/mcp/risk-view-call.js')
    const discover = (pages: string[][]) => {
      const probe = riskViewClient(async () => ({
        listTools: async ({cursor}: {cursor?: string} = {}) => {
          const index = Number(cursor ?? 0)
          return {
            tools: pages[index].map(name => ({ name, inputSchema: { type: 'object' as const } })),
            ...(index+1 < pages.length ? { nextCursor: String(index+1) } : {}),
          }
        },
        callTool: async () => { throw Error('Tool discovery must finish before any read.') }
      }) as Awaited<ReturnType<Parameters<typeof riskViewClient>[0]>>)
      return probe.available!()
    }
    await expect(discover([['graph_query_batch']])).resolves.toBe(false)
    await expect(discover([['graph_query_batch', 'risk_view_pin'], ['risk_view_read']])).resolves.toBe(true)
    for (const names of [[], ['graph_query_batch', 'risk_view_pin'], ['risk_view_read']])
      await expect(discover([names])).rejects.toThrow('Incomplete risk view.')
    // A server without the view is asked once in five minutes: each question counts against the caller's limit.
    let asked = 0
    let offered = ['graph_query_batch']
    let clock = 0
    const patient = riskViewClient(async () => ({
      listTools: async () => {
        asked++
        return { tools: offered.map(name => ({ name, inputSchema: { type: 'object' as const } })) }
      },
      callTool: async () => { throw Error('No read may start.') },
    }) as Awaited<ReturnType<Parameters<typeof riskViewClient>[0]>>, () => clock)
    expect([await patient.available!(), await patient.available!(), asked]).toEqual([false, false, 1])
    offered = ['graph_query_batch', 'risk_view_pin', 'risk_view_read']
    clock = 5 * 60_000
    expect([await patient.available!(), await patient.available!(), asked]).toEqual([true, true, 3])
    const base = { network, address: input.address }
    for (const result_version of [undefined, 2]) {
      const requests: Json[] = []
      const upstream = source()
      const deps = { riskView: async (name: string, args: Json) => {
        requests.push({ name, ...args })
        return upstream.riskView(name, args)
      } }
      const args = { ...base, result_version }
      const address = await handleAmlAddressRisk(args, deps as AddressRiskDependencies)
      expect(address.structuredContent).toMatchObject({
        schema: 'chain-insights.result.v2', found: true, through_block: 20, error_detail: null,
        body: { word: { value: 'critical' }, exposure: { counterparties_read: 0, with_risk: [] } },
      })
      expect(requests[0]).toEqual({ name: 'risk_view_pin', result_version: 2 })
      const tx = await handleAmlTransactionRisk({ network, result_version, tx_hash: '0x' + key }, deps as TransactionRiskDependencies)
      const token = await handleAmlTokenRisk(args, deps as TokenRiskDependencies)
      for (const reply of [tx, token]) expect(reply.structuredContent).toMatchObject({
        schema: 'chain-insights.result.v2', found: true, through_block: 20, error_detail: null, body: { word: { value: 'critical' } },
      })
      expect(requests.filter(r => r.name === 'risk_view_pin')).toHaveLength(3)
      for (const r of requests.filter(r => r.name === 'risk_view_read'))
        expect(r.pin).toMatchObject({ result_version: 2, view })
      const changed = await handleAmlAddressRisk(args, source({},true) as AddressRiskDependencies)
      expect(changed.isError).toBe(true)
      expect(changed.structuredContent).toMatchObject({schema:'chain-insights.result.v2', body:null})
    }
    const wrong = await handleAmlAddressRisk(base, {
      riskView: (name: string, args: Json) => source().riskView(name, name === 'risk_view_pin' ? {} : args)
    } as AddressRiskDependencies)
    expect(wrong.isError).toBe(true)
  })

  it('stops at a sealed missing address and refuses an unlisted wallet', async () => {
    for (const result_version of [2,3]) {
      const queries: Json[] = []
      const upstream = source({ address: { found: false } })
      const deps = { riskView: async (name: string, args: Json) => {
        if (name === 'risk_view_read') queries.push(...(args.queries as Json[]))
        return upstream.riskView(name, args)
      } }
      const args = { ...input, result_version }
      const reply = await handleAmlAddressRisk(args, deps as AddressRiskDependencies)
      expect(reply.structuredContent).toMatchObject({
        schema: 'chain-insights.result.v'+result_version, found: false, error_detail: null,
        body: { word: { value: 'unscored', set_by: 'none' } },
      })
      expect(queries).toEqual([{ network, kind: 'address', key: input.address }])
      for (const invalid of [{ found: true },{ found: false, marks: [] }, null])
        expect((await handleAmlAddressRisk(args, source({ address: invalid }) as AddressRiskDependencies)).isError).toBe(true)
    }
  })

  it('keeps marks, peaks, twins and paths distinct across answers', async () => {
    const read = async (data: Json, route = view) =>
      (
        await handleAmlAddressRisk(
          input,
          source({ address: { ...wallet, ...data } }, false, route) as AddressRiskDependencies
        )
      ).structuredContent
    expect(await read({})).toMatchObject({
      schema: 'chain-insights.result.v3',
      body: {
        risk: { word: 'critical', set_by: 'mark', peak: null, current: null },
        exposure: { state: 'updating' },
        counterparties: { checked: 0 },
      },
    })
    const ready = { state: 'ready', evidence_revision: key, profile: key, paths: [] }
    const data = { marks: [], peak: score, current: score, exposure: ready }
    const route = { ...view, exposure_id: key }
    const older = { ...score, score: 0.9, level: 'high', day: '2025-12-01',
      receipt: 'e'.repeat(64), model_id: 'prior-model' }
    expect(await read({ ...data, peak: older }, route)).toMatchObject({
      body: { risk: { peak: older, current: score, word: 'high',
        reasons: [expect.objectContaining({ plain: expect.stringContaining('2025-12-01') })] } },
    })
    for (const invalid of [{ ...older, day: '2026-01-03' }, { ...older, score: 0 }]) {
      expect(await read({ ...data, peak: invalid }, route)).toMatchObject({ body: null })
    }
    const mixed = source()
    const changed = await handleAmlAddressRisk(input, {
      ...mixed,
      riskView: async (name: string, args: Json) => {
        const response = await mixed.riskView(name, args)
        if ('results' in response.structuredContent) response.structuredContent.results[0].key = other
        return response
      },
    } as AddressRiskDependencies)
    expect(changed.structuredContent).toMatchObject({ body: null })
    const native = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'
    const twinReceipt = 'f'.repeat(64)
    const higher = { ...score, level: 'high', score: 0.9, receipt: twinReceipt }
    const body = {
      twin_address: other,
      level: 'high',
      score: 0.9,
      confirmed: false,
      set_by_side: 'bittensor_evm',
      receipts: [key, twinReceipt],
    }
    const networks = ['bittensor', 'bittensor_evm']
    const paired = {
      ...route,
      cuts: networks.map((network) => ({ ...view.cuts[0], network })),
      covered: networks.map((network) => ({ network, through: 20 })),
    }
    const pair = async (level: string, change = {}, left = {}, right = {}) =>
      handleAmlAddressRisk(
        { ...input, network: 'bittensor', address: native },
        source(
          {
            address: { ...wallet, ...data, ...left, body: { ...body, ...change } },
            ['address:' + other]: {
              ...wallet,
              ...data,
              peak: higher,
              current: higher,
              ...right,
              body: { ...body, ...change, twin_address: native, level },
            },
          },
          false,
          paired
        ) as AddressRiskDependencies
      )
    expect((await pair('high')).structuredContent).toMatchObject({
      body: {
        risk: { word: 'high', set_by: 'model', body: { raised_by: 'twin' } },
        exposure: ready,
      },
    })
    expect((await pair('low')).isError).toBe(true)
    const { values } = riskSample
    const linked = await handleAmlTransactionRisk(
      { network: 'bittensor', tx_hash: '0x'+key, result_version: 3 },
      source({
        address: { ...wallet, ...data, body },
        ['address:'+other]: { ...wallet, ...data, peak: higher, current: higher, body: { ...body, twin_address: native } },
        transaction: { ...values.transaction, parties: [
          { network: 'bittensor', address: native, side: 'input', usd: 1, role: 'payer' },
        ] },
      }, false, paired) as TransactionRiskDependencies
    )
    expect(linked.structuredContent).toMatchObject({ body: {
      raised_by: native, word: { value: 'high' }, parties: [{ risk: { body: { raised_by: 'twin' } } }],
    } })
    for (const mismatch of [
      { receipts: [key] }, { receipts: [key, key] }, { receipts: [twinReceipt, twinReceipt] },
      { set_by_side: 'bittensor' }, { score: 0.8 }, { confirmed: true },
    ]) expect((await pair('high', mismatch)).isError).toBe(true)
    const empty = { peak: null, current: null }
    const act = { act_day: score.day, policy_id: key, receipt: twinReceipt, floor: 'high' }
    const actOnly = await pair('high', { score: null, confirmed: true }, empty, { ...empty, confirmation: act })
    expect(actOnly.structuredContent).toMatchObject({
      body: { risk: { peak: null, current: null, word: 'high', set_by: 'none', body: { raised_by: 'twin' } } },
    })
    expect(await read(data, route)).toMatchObject({
      body: { risk: { word: 'low', body: null }, exposure: ready },
    })
    expect(await read({ ...data, peak: { ...score, receipt: '' } }, route)).toMatchObject({
      body: null,
    })
    expect(await read({ ...data, exposure: { state: 'updating', paths: [] } })).toMatchObject({
      body: null,
    })
    expect(
      await read({ ...data, exposure: { ...ready, profile: 'c'.repeat(64) } }, route)
    ).toMatchObject({ body: null })
    const confirmation = { act_day: score.day, policy_id: key, receipt: key, floor: 'high' }
    expect(await read({ marks: [], confirmation })).toMatchObject({
      body: { risk: { word: 'high', set_by: 'rules', current: null, peak: null, confirmation } },
    })
    expect(await read({ marks: [], labels: ['sanctioned'] })).toMatchObject({
      body: { risk: { word: 'critical', set_by: 'rules', peak: null, current: null } },
    })
    const expired = {
      ...source(),
      riskView: async () => ({ structuredContent: { view, expires_at: 1, token: key } }),
    }
    expect((await handleAmlAddressRisk(input, expired as AddressRiskDependencies)).isError).toBe(
      true
    )
  })

  it('checks nested parties under one view', async () => {
    const tx = { network, tx_hash: '0x' + key, result_version: 3 }
    const expected = {
      body: {
        parties: [{ address: other, risk: { word: 'critical' }, exposure: { state: 'updating' } }],
      },
    }
    expect(
      (await handleAmlTransactionRisk(tx, source() as TransactionRiskDependencies))
        .structuredContent
    ).toMatchObject(expected)
    expect(
      (await handleAmlTokenRisk(input, source() as TokenRiskDependencies)).structuredContent
    ).toMatchObject(expected)
  })
})

it('retains the payment trail without voting by partner and compares the full transaction', async () => {
  const { network, key, values, other, source, wallet } = riskSample
  const address = '0x' + '3'.repeat(40)
  const partner = {
    address,
    direction: 'sent_to_subject',
    tokens_worth_usd: 2,
    first_seen_utc: null,
    last_seen_utc: null,
  }
  const end = { ...partner, exchange: 'Example', exchange_role: 'deposit' }
  const payment = {
    ...values.payment,
    partners: [{ ...partner, tx_count: 2 }],
    exchange_ends: [end],
  }
  const movement = {
    relationship: 'TRANSFER',
    from_address: other,
    to_address: address,
    kind: 'native',
    asset: null,
    asset_symbol: null,
    amount: '1',
    usd: 2,
    price_missing: false,
    mint_or_burn: null,
    read_by: 'hash',
    bought_asset: null,
    bought_usd: null,
    direction: null,
  }
  const transaction = { ...values.transaction, movements: [movement], movements_truncated: true }
  const deps = source({
    transaction,
    ['payment:' + other]: payment,
    ['address:' + other]: { ...wallet, marks: [] },
  })
  const drawing = await handleAmlAddressRisk(
    { network, address: other, result_version: 3, surroundings: true },
    deps as AddressRiskDependencies
  )
  expect(drawing.structuredContent).toMatchObject({
    body: {
      surroundings: {
        nodes: [{address:other,role:'subject'}, {address, role:'exchange_end', name:'Example', risk_word:'critical'}],
        links:[{from_address:address,to_address:other,link:'FLOWED_TO'}],
      },
      counterparties:{checked:1, flagged:1},
    },
  })
  const result = await handleAmlTransactionRisk(
    { network, tx_hash: '0x' + key, result_version: 3 },
    deps as TransactionRiskDependencies
  )
  expect(result.structuredContent).toMatchObject({
    not_read: [{ part: 'movements', code: 'cut' }],
    body: {
      word: { value: 'unscored' },
      movements: [movement],
      parties: [{ exchange_ends: [end] }],
      touches: { sanctioned: [{ step: 1, via: other, address }] },
      source_of_funds: [{ address: other, exchanges: [end], risky_senders: [{ address }] }],
    },
  })
  const mine = await handleAmlTransactionRisk(
    { network, tx_hash: '0x' + key, result_version: 3, surroundings: true, me: address },
    source({
      transaction: {
        ...transaction,
        parties: [
          ...transaction.parties,
          { ...transaction.parties[0], address, role: 'payee', side: 'output' },
        ],
      },
    }) as TransactionRiskDependencies
  )
  expect(mine.structuredContent).toMatchObject({
    body: {
      surroundings: { links: [expect.objectContaining({from_address: other, to_address: address})] },
      direction: 'received',
      side_checked: 'input',
      parties: [{ address: other, full_check_reason: 'counterparty_of_me' }],
    },
  })
  for (const [me, direction, side_checked, raised_by] of [
    [other, 'sent', 'output', address],
    [address, 'received', 'input', other],
    [address, 'both', 'both', other],
    ['0x' + '4'.repeat(40), 'not_a_party', 'both', address],
  ] as const) {
    const screen = await handleAmlTransactionRisk(
      { network, tx_hash: '0x'+key, result_version: 3, me },
      source({
        transaction: {
          ...transaction,
          movements: direction === 'both' ? [movement, { ...movement, from_address: address, to_address: other }] : [movement],
          parties: [
            ...transaction.parties,
            { ...transaction.parties[0], address, role: 'payee', side: 'output', usd: 2 },
          ],
        },
      }) as TransactionRiskDependencies
    )
    expect(screen.structuredContent).toMatchObject({
      body: { direction, side_checked, raised_by, word: { value: 'critical' } },
    })
  }
  const { compareCase } = await import('../scripts/risk-golden-compare.mjs')
  expect(
    compareCase(
      'transaction',
      {
        touches: ['sanctioned:' + address + ':1'],
        touches_via: ['sanctioned:' + address + ':' + other],
        movement_count: 1,
        funding_sources: [other],
        full_checks: [other],
        movements_truncated: true,
      },
      result.structuredContent
    ).ok
  ).toBe(true)
})

it('assesses pool providers under the token pin and keeps their words out of the token vote', async () => {
  const { input, key, values, other, source, wallet } = riskSample
  const pool = '0x' + '3'.repeat(40)
  const address = '0x' + '4'.repeat(40)
  const provider = {
    address,
    tokens_worth_usd: 1,
    events: 2,
    first_seen_height: 1,
    last_seen_height: 2,
  }
  const liquidity = { added_usd: 3, removed_usd: 1, net_usd: 2 }
  const listing = {
    pool,
    exchange: null,
    is_manager: false,
    detail: true,
    providers: 1,
    token_side: { added_usd: 1, removed_usd: 0 },
    liquidity,
    adders: [provider],
    removers: [],
  }
  const holder = { ...values.holder, pools: [listing], pools_found: 2, pools_truncated: true }
  const deps = source({
    holder,
    address: { ...wallet, marks: [] },
    ['address:' + address]: wallet,
    ['facts:' + pool]: { ...values.facts, kind: 'pool' },
  })
  const tokens = [input.address, other].map(t => ({
    ...values.holder.parties[0], address: t, role: 'pool_token',
  }))
  const asked = async (rows: Json, kind = 'token') => handleAmlTokenRisk(
    { ...input, address: pool },
    source({
      holder: { ...values.holder, ...rows },
      ['facts:' + pool]: { ...values.facts, kind: 'pool' },
      ['facts:' + other]: { ...values.facts, kind },
    }) as TokenRiskDependencies
  )
  const fullPool = { pools: [listing], pools_found: 1, parties: tokens }
  for (const bad of [
    {}, { ...fullPool, parties: tokens.slice(1) }, { ...fullPool, parties: [tokens[0], tokens[0]] },
    { ...fullPool, pools: [{ ...listing, detail: false }] },
    { ...fullPool, pools: [{ ...listing, pool: address }] },
  ]) expect((await asked(bad)).isError).toBe(true)
  expect((await asked(fullPool, 'account')).isError).toBe(true)
  expect((await asked(fullPool)).structuredContent).toMatchObject({
    body: { asked_as: 'pool', pool_tokens: tokens, pools: [{ pool, risk: { word: 'critical' } }] },
  })
  const summary = await handleAmlTokenRisk(input, source({
    holder: { ...holder, pools: [{ ...listing, detail: false }] },
    ['facts:' + pool]: { ...values.facts, kind: 'pool' },
  }) as TokenRiskDependencies)
  expect(summary.structuredContent).toMatchObject({body: {pools: [{pool, answer: {risk: {word: 'critical'}}}]}})
  for (const winner of [other, pool]) {
    const elevated = await handleAmlTokenRisk(input, source({
      holder,
      address: { ...wallet, marks: [] },
      ['address:' + winner]: wallet,
      ['facts:' + pool]: { ...values.facts, kind: 'pool' },
    }) as TokenRiskDependencies)
    expect(elevated.structuredContent).toMatchObject({ body: {
      raised_by: winner, word: { value: 'critical', set_by: 'mark' }, risk: { word: 'unscored' },
    } })
  }
  const reply = await handleAmlTokenRisk({...input,surroundings:true}, deps as TokenRiskDependencies)
  expect(reply.structuredContent).toMatchObject({
    body: {
      surroundings:{
        nodes:expect.arrayContaining([expect.objectContaining({address:pool, role:'pool'}),expect.objectContaining({address,role:'adder',risk_word:'critical'})]),
        links:expect.arrayContaining([expect.objectContaining({from_address:address,to_address:pool,link:'ADDED_LIQUIDITY'})]),
      },
      word: { value: 'unscored' },
      founder: { address: other },
      pools_found: 2,
      pools_truncated: true,
      pools: [
        {
          liquidity,
          providers: 1,
          adders: [{ ...provider, snapshot_id: key, risk: { word: 'critical' } }],
        },
      ],
    },
  })
})

it('raises a lower mark to the proven floor and keeps both reasons', async () => {
  const { input, key, values, source, wallet } = riskSample
  const dictionary = {
    ...values.dictionary,
    frozen: values.dictionary.frozen.map((w: Json) =>
      w.word === 'sanctioned' ? { ...w, level: 'medium' } : w
    ),
  }
  const confirmation = { act_day: '2026-01-03', floor: 'high', policy_id: key, receipt: key }
  const reply = await handleAmlAddressRisk(
    input,
    source({ dictionary, address: { ...wallet, confirmation } }) as AddressRiskDependencies
  )
  expect(reply.structuredContent).toMatchObject({
    body: {
      risk: {
        word: 'high',
        set_by: 'rules',
        confirmation,
        reasons: expect.arrayContaining([
          expect.objectContaining({ word: 'mark' }),
          expect.objectContaining({ word: 'confirmation' }),
        ]),
      },
    },
  })
})

it('reports only an explicit absent transaction after the first pinned read', async () => {
  const { network, key, other, source } = riskSample
  const args = { network, tx_hash: '0x' + key, result_version: 3, me: other }
  const read = (transaction: unknown, switched = false) =>
    handleAmlTransactionRisk(args, source({ transaction }, switched) as TransactionRiskDependencies)
  const reply = await read({ found: false })
  expect(reply.isError).toBe(false)
  expect(reply.structuredContent).toMatchObject({
    found: false, error_detail: null, through_block: 20,
    body: { parties: [], reads: { batches: 1, queries: 1 }, me: other },
  })
  for (const field of ['risk', 'word', 'block_height', 'movements'])
    expect(reply.structuredContent).not.toHaveProperty('body.' + field)
  for (const invalid of [null, {}, { found: false, parties: [] }])
    expect((await read(invalid)).isError).toBe(true)
  expect((await read({ found: false }, true)).isError).toBe(true)
})

it('keeps deployment roles and only listed ends when the pinned drawing fills up', async () => {
  const { input, values, source, other } = riskSample
  const roles = ['factory', ...Array(4).fill('gas_wallet'), ...Array(61).fill('holder')]
  const parties = roles.map((role, i) => ({
    ...values.holder.parties[0], role, address: '0x' + (i+4).toString(16).padStart(40, '0')
  }))
  const holder = {...values.holder, parties: [...values.holder.parties, ...parties]}
  const call = (switched: boolean) => handleAmlTokenRisk(
    {...input, surroundings:true}, source({holder}, switched) as TokenRiskDependencies)
  expect((await call(true)).isError).toBe(true)
  const result = await call(false)
  const body = result.structuredContent?.body as Json
  const drawing = body.surroundings as {nodes:Json[], links:Json[], truncated:boolean}
  expect(drawing.truncated).toBe(true)
  expect(drawing.nodes).toHaveLength(60)
  expect(body.gas_wallets).toHaveLength(3)
  expect(drawing.nodes.filter(n => n.role === 'gas_wallet').map(n => n.address))
    .toEqual(parties.slice(1,4).map(p => p.address))
  expect(drawing.nodes).toContainEqual(expect.objectContaining({role:'factory', address:parties[0].address}))
  expect(drawing.links.filter(l => l.to_address === other)).toHaveLength(3)
  const listed = new Set(drawing.nodes.map(n => n.address))
  for (const link of drawing.links) {
    expect(listed.has(link.from_address)).toBe(true)
    expect(listed.has(link.to_address)).toBe(true)
  }
})
