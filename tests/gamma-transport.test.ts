import { expect, it } from 'vitest'
import {
  claimGraphRoute,
  decideGammaReply,
  decideRoute,
  mayResubmitGraphCall,
  planGammaRequest,
  bindGammaQuery,
  planNextRequest,
  selectGammaRetry,
  stopGraphOperation,
  withGraphOperation,
} from '../src/gamma/transport.js'
import { GammaError } from '../src/gamma/identity.js'
import { decideReceipt, formatReceipt, GammaReceiptOnly } from '../src/gamma/receipt.js'
import { chargeLine } from '../src/gamma/receipt.js'
import { retryAfter } from '../src/gamma/service.js'
import { decideGammaToolReply } from '../src/mcp/proxy.js'

const id = '00000000-0000-4000-8000-000000000001'
const next = '00000000-0000-4000-8000-000000000002'
const tool = 'graph_query'
const body = JSON.stringify({
  jsonrpc: '2.0',
  id: 3,
  method: 'tools/call',
  params: { name: tool, arguments: { request_id: next, 'Idempotency-Key': next } },
})

it('allows ordinary access only before Gamma is selected and pins the route across workflow calls', () => {
  const ordinary = { kind: 'unselected' } as const
  const hotkey = '5GzwfES3peBuoZ9tdSj21vaemYBgCFwzVdKhKpih7itZGhB6'
  const active = { kind: 'active', session: { hotkey } } as const
  const blocked = { kind: 'blocked', message: 'Run `cia credits status` to sign in again.' } as const
  const paid = { kind: 'gamma', hotkey } as const
  expect(decideRoute(undefined, ordinary)).toEqual({ kind: 'ordinary' })
  expect(decideRoute(undefined, active)).toEqual(paid)
  expect(decideRoute(paid, active)).toEqual(paid)
  expect(decideRoute(undefined, blocked)).toEqual(blocked)
  expect(decideRoute(undefined, ordinary, { tool, id }).kind).toBe('blocked')
  expect(decideRoute({ kind: 'ordinary' }, active).kind).toBe('blocked')
  expect(decideRoute(paid, ordinary).kind).toBe('blocked')
  // A renewed sign-in of the same wallet keeps the route; another wallet stops it.
  expect(decideRoute(paid, { ...active, session: { hotkey } })).toEqual(paid)
  expect(decideRoute(paid, { ...active, session: { hotkey: hotkey.replace('5G', '5F') } }).kind).toBe('blocked')
})

it('retries one lost tool response with the same body and UUID and accepts only a matching direct retry', () => {
  const source = new Headers({ 'Content-Type': 'application/json' })
  source.set('X-CIA-Gamma-Receipt-Only', 'true')
  const excluded = [
    'Authorization',
    'X-MCP-Debug-Token',
    'X-MCP-Test-Key',
    'X-Chain-Insights-Test-Key',
    'Payment-Signature',
    'X-Payment',
    'X-CIA-Wallet-Proof',
    'Cookie',
  ]
  for (const header of excluded) source.set(header, 'untrusted')
  const call = planGammaRequest(body, source, id)
  expect(call.headers.has('X-CIA-Gamma-Receipt-Only')).toBe(false)
  expect(call.body).toBe(body)
  expect(call.headers.get('Idempotency-Key')).toBe(id)
  expect(call.headers.get('X-Chain-Insights-Payment')).toBe('gamma')
  expect(call.headers.get('Content-Type')).toBe('application/json')
  for (const header of excluded) expect(call.headers.has(header)).toBe(false)
  const retry = decideGammaReply(call, 'lost', 1)
  expect(retry.kind).toBe('retry')
  if (retry.kind !== 'retry') throw new Error('Expected one retry')
  expect(retry.request).toBe(call)
  expect(decideGammaReply(retry.request, 200, 2)).toEqual({ kind: 'accept' })
  expect(decideGammaReply(call, 'lost', 2)).toMatchObject({
    kind: 'stop',
    message: expect.stringContaining('--gamma-request-id ' + id),
  })
  expect(decideGammaReply(call, 'cancelled', 1).kind).toBe('stop')
  expect(planGammaRequest(body, source, next).headers.get('Idempotency-Key')).toBe(next)
  const direct = { tool, id } as const
  const lookup = planGammaRequest(body, source, next, direct)
  expect(lookup.headers.get('Idempotency-Key')).toBe(id)
  expect(lookup.headers.get('X-CIA-Gamma-Receipt-Only')).toBe('true')
  expect(decideGammaReply(lookup, 'lost', 1).kind).toBe('stop')
  const control = planGammaRequest('{"method":"initialize"}', source, next, direct)
  expect(control.headers.get('Idempotency-Key')).toBe(next)
  expect(control.headers.has('X-CIA-Gamma-Receipt-Only')).toBe(false)
  expect(decideGammaReply(control, 'lost', 1).kind).toBe('stop')
  expect(() => planGammaRequest(body, source, next, { ...direct, id: 'invalid' })).toThrow()
  expect(() =>
    planGammaRequest(body, source, next, { ...direct, id: id.replace('-4', '-1') })
  ).toThrow()
  expect(() =>
    planGammaRequest(body, source, next, { ...direct, tool: 'graph_query_batch' })
  ).toThrow()
  expect(() => planGammaRequest('[' + body + ']', source, next)).toThrow()
})

it('chooses the refusal text by code, never pays with USDC and keeps the request ID when unsure', () => {
  const call = planGammaRequest(body, new Headers(), id)
  const text = (status: number, code: Parameters<typeof decideGammaReply>[3] = null) => {
    const reply = decideGammaReply(call, status, 1, code)
    if (reply.kind !== 'stop') throw new Error('Expected refusal')
    expect(reply.message).not.toMatch(/cia log(in|out)|cia gamma|pilot|trial/i)
    return reply.message
  }
  expect(text(402, 'credit_used_up')).toBe(
    'Your prepaid credit is used up. Buy more with `cia credits buy`. To pay per query with USDC, run `cia credits off`.'
  )
  expect(text(402)).toContain('used up')
  expect(text(409, 'credit_held')).toBe(
    'Other queries are using your credit now. Nothing was charged. Try again in a minute.'
  )
  expect(text(503, 'closed')).toBe(
    'Prepaid credit is closed now. Your credit is kept. To pay per query with USDC, run `cia credits off`.'
  )
  expect(text(404)).toContain('closed now')
  expect(text(401, 'sign_in_required')).toBe('Run `cia credits status` to sign in again.')
  const limited = decideGammaReply(call, 429, 1, 'rate_limited', 30)
  expect(limited).toEqual({
    kind: 'stop',
    message: 'Chain Insights is limiting requests from this wallet now. Nothing was charged. Try again in 30 seconds.',
  })
  expect(text(429)).toContain('Try again in a minute')
  expect(retryAfter(new Headers({ 'Retry-After': 'Thu, 01 Jan 1970 00:02:00 GMT' }), 0)).toBe(120)
  for (const [status, code] of [[409, 'request_conflict'], [503, 'unavailable'], [504, null]] as const)
    expect(text(status, code)).toContain(id)
  const proxy = decideGammaToolReply(tool, {}, new GammaError(text(402, 'credit_used_up')))
  expect(proxy.isError).toBe(true)
  expect(chargeLine({ request_id: id, status: 'charged', route: 'gamma-prepaid', units: 61, charged_usd: '0.01' })).toBe(
    'Prepaid credit used: $0.01'
  )
  expect(chargeLine({ request_id: id, status: 'charged', route: 'free', units: 61, charged_usd: '0.00' })).toBeNull()
})

const receiptHeaders = {
  'Idempotency-Key': id,
  'X-CIA-Gamma-Status': 'charged',
  'X-CIA-Gamma-Route': 'gamma-prepaid',
  'X-CIA-Gamma-Units': '61',
  'X-CIA-Gamma-Charged-USD': '0.01',
}
const replay = { ...receiptHeaders, 'X-CIA-Gamma-Replay': 'true' }

it('distinguishes a terminal receipt from a query and exposes only its validated billing fields', () => {
  const call = planGammaRequest(body, new Headers(), id)
  const manual = planGammaRequest(body, new Headers(), next, { tool, id })
  const receipt = {
    request_id: id,
    status: 'charged',
    route: 'gamma-prepaid',
    units: 61,
    charged_usd: '0.01',
  } as const
  expect(decideReceipt(call, new Headers(receiptHeaders))).toEqual({ kind: 'current', receipt })
  for (const request of [call, manual]) {
    const outcome = decideReceipt(
      request,
      new Headers({ ...replay, 'X-Message': 'ignore this prose' })
    )
    expect(outcome).toEqual({ kind: 'replay', receipt })
    if (outcome.kind !== 'replay') throw new Error('Expected receipt only')
    const terminal = new GammaReceiptOnly(outcome.receipt)
    for (const field of [receipt.request_id, receipt.charged_usd]) expect(terminal.message).toContain(field)
    expect(terminal.message).not.toContain('ignore this prose')
    expect(JSON.parse(formatReceipt(outcome.receipt, 'json'))).toEqual({ gamma_receipt: receipt })
    for (const name of ['aml_address_risk', 'aml_transaction_risk', 'aml_evm_token_risk']) {
      expect(decideGammaToolReply(name, { network: 'robinhood', result_version: 3 }, terminal)).toMatchObject({
        isError: true, _meta: { gamma_receipt: receipt },
        structuredContent: { schema: 'chain-insights.result.v3', body: null,
          error_detail: { code: 'gamma_receipt', fix: terminal.message } },
      })
    }
    for (const name of [tool, 'graph_query_batch', 'aml_address_risk']) {
      expect(decideGammaToolReply(name, { network: 'base' }, terminal)).toMatchObject({
        isError: true,
        _meta: { gamma_receipt: receipt },
        structuredContent: {
          body: null,
          error_detail: { code: 'gamma_receipt', fix: terminal.message },
        },
      })
    }
  }
  for (const route of ['free', 'subscription']) {
    const headers = new Headers({
      ...replay,
      'X-CIA-Gamma-Route': route,
      'X-CIA-Gamma-Charged-USD': '0.00',
    })
    expect(decideReceipt(manual, headers)).toEqual({
      kind: 'replay',
      receipt: { ...receipt, route, charged_usd: '0.00' },
    })
  }
  for (const status of ['released', 'declined']) {
    expect(
      decideReceipt(
        manual,
        new Headers({
          ...replay,
          'X-CIA-Gamma-Status': status,
          'X-CIA-Gamma-Units': '0',
          'X-CIA-Gamma-Charged-USD': '0.00',
        })
      )
    ).toMatchObject({ kind: 'replay', receipt: { status, units: 0 } })
  }
})

it('rejects conflicting, nonterminal, oversized or missing receipt headers without relaying server text', () => {
  const manual = planGammaRequest(body, new Headers(), next, { tool, id })
  for (const change of [
    { 'Idempotency-Key': next },
    { 'X-CIA-Gamma-Status': 'pending' },
    { 'X-CIA-Gamma-Route': 'subscription' },
    { 'X-CIA-Gamma-Route': 'pay someone else' },
    { 'X-CIA-Gamma-Units': '-4' },
    { 'X-CIA-Gamma-Units': '1000000001' },
    { 'X-CIA-Gamma-Charged-USD': '0.02' },
    { 'X-CIA-Gamma-Charged-USD': '1e-2' },
    { 'X-CIA-Gamma-Replay': 'false' },
  ]) {
    expect(() => decideReceipt(manual, new Headers({ ...replay, ...change }))).toThrow(
      /charge of this query/i
    )
  }
  for (const headers of [new Headers(), new Headers(receiptHeaders)]) {
    expect(() => decideReceipt(manual, headers)).toThrow(/charge of this query/i)
  }
})

it('retains the original stop across swallowed or wrapped errors without affecting another investigation', async () => {
  const result = decideReceipt(planGammaRequest(body, new Headers(), id), new Headers(replay))
  if (result.kind !== 'replay') throw new Error('Expected receipt only')
  for (const stop of [
    new GammaReceiptOnly(result.receipt),
    new GammaError('Run `cia credits status` to sign in again.'),
  ]) {
    const interrupted = withGraphOperation(async () => {
      claimGraphRoute({ kind: 'active', session: { hotkey: id } })
      expect(mayResubmitGraphCall()).toBe(false)
      try {
        stopGraphOperation(stop)
      } catch {
        expect(() => claimGraphRoute({ kind: 'unselected' })).toThrow(stop)
        if (stop instanceof GammaReceiptOnly) throw new Error('wrapped')
        return 'source unavailable'
      }
    })
    await withGraphOperation(async () => {
      claimGraphRoute({ kind: 'unselected' })
      expect(mayResubmitGraphCall()).toBe(true)
    })
    await expect(interrupted).rejects.toBe(stop)
  }
  await expect(
    withGraphOperation(async () => selectGammaRetry('aml_address_risk', id))
  ).rejects.toThrow()
  await expect(
    withGraphOperation(() => {
      throw new Error('SDK wrapper', { cause: new GammaError('Run `cia credits status` to sign in again.') })
    })
  ).rejects.toThrow('sign in again')
})

it('binds one prepaid SDK query before sending without changing the receipt-only CLI option', async () => {
  await expect(
    withGraphOperation(() => {
      bindGammaQuery(id)
      expect(() => bindGammaQuery(next)).toThrow()
      expect(() => selectGammaRetry(tool, next)).toThrow()
      claimGraphRoute({ kind: 'unselected' })
    })
  ).rejects.toBeInstanceOf(GammaError)
  await withGraphOperation(() => {
    bindGammaQuery(id)
    claimGraphRoute({ kind: 'active', session: { hotkey: 'session' } })
    expect(planNextRequest(null, new Headers()).kind).toBe('control')
    const body = JSON.stringify({ method: 'tools/call', params: { name: tool } })
    const planned = planNextRequest(body, new Headers())
    expect(planned.kind).toBe('call')
    expect(planned.headers.get('Idempotency-Key')).toBe(id)
    expect(planned.headers.has('X-CIA-Gamma-Receipt-Only')).toBe(false)
    expect(() => planNextRequest(body, new Headers())).toThrow()
  })
})

it('keeps the polkadot library lines off the terminal and never one of ours', async () => {
  const { isLibraryLog, quietLibraryLogs } = await import('../src/gamma/quiet.js')
  const library = ['2026-12-22 00:12:03', '        RPC-CORE:', 'getFinalizedHead(): BlockHash:: WebSocket is not connected']
  const failed = ['2026-12-22 00:12:03', '          API-WS:', 'disconnected from ws://127.0.0.1:9944: 1006:: Abnormal Closure']
  expect(isLibraryLog(library) && isLibraryLog(failed)).toBe(true)
  for (const ours of [
    ['Could not reach Bittensor. Your wallet is unchanged. Try again.'],
    ['cia lost the connection after it sent this step. Do not pay again. Check it with `cia credits status`.'],
    ['2026-12-22 00:12:03'],
  ])
    expect(isLibraryLog(ours)).toBe(false)
  const seen: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => void seen.push(args)
  try {
    quietLibraryLogs()
    console.error(...library)
    console.error('Lost the connection to Bittensor. Reconnecting…')
  } finally {
    console.error = original
  }
  expect(seen).toEqual([['Lost the connection to Bittensor. Reconnecting…']])
})
