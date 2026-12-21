import { expect, it } from 'vitest'
import {
  claimGraphRoute,
  decideGammaReply,
  decideGammaWallet,
  allowanceSource,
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
import { FINAL_SPEND_WARNING } from '../src/gamma/warning.js'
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
  const active = { kind: 'active', session: { attempt: id } } as const
  const blocked = { kind: 'blocked', message: 'Run cia login --gamma.' } as const
  const paid = { kind: 'gamma', attempt: id } as const
  expect(decideRoute(undefined, ordinary)).toEqual({ kind: 'ordinary' })
  expect(decideRoute(undefined, active)).toEqual(paid)
  expect(decideRoute(paid, active)).toEqual(paid)
  expect(decideRoute(undefined, blocked)).toEqual(blocked)
  expect(decideRoute(undefined, ordinary, { tool, id }).kind).toBe('blocked')
  expect(decideRoute({ kind: 'ordinary' }, active).kind).toBe('blocked')
  expect(decideRoute(paid, ordinary).kind).toBe('blocked')
  expect(decideRoute(paid, { ...active, session: { attempt: next } }).kind).toBe('blocked')
})

it('retries one lost tool response with the same body and UUID and accepts only a matching direct retry', () => {
  expect(allowanceSource('wallet-v1')).toBe('device')
  expect(allowanceSource(undefined)).toBe('browser')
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

it('stops Gamma refusals and puts the final-spend warning before every top-up step', () => {
  const call = planGammaRequest(body, new Headers(), id)
  for (const status of [401, 402, 409, 429, 503, 504]) {
    const reply = decideGammaReply(call, status, 1)
    if (reply.kind !== 'stop') throw new Error('Expected refusal')
    expect(reply.message).not.toMatch(/x402|USDC|cia wallet (?:topup|create|ready)/i)
    expect(reply.message).not.toMatch(/paying hotkey|original payer|spending address/i)
    if (status === 401) expect(reply.message).toContain('cia credits status')
    expect(reply.message).not.toContain('cia login')
    if (status === 402) {
      expect(reply.message).toMatch(
        /^Spending Gamma is final\. You can use this credit for Chain Insights queries only\. You can’t withdraw it\./
      )
      expect(reply.message.startsWith(FINAL_SPEND_WARNING)).toBe(true)
      expect(reply.message.indexOf('cia wallet balance')).toBeGreaterThan(
        FINAL_SPEND_WARNING.length
      )
      expect(reply.message.indexOf('top up')).toBeGreaterThan(FINAL_SPEND_WARNING.length)
      const proxy = decideGammaToolReply(tool, {}, new GammaError(reply.message))
      expect(proxy.isError).toBe(true)
      expect(proxy.content[0]?.text).toContain(reply.message)
    }
    if (status === 409 || status === 503) expect(reply.message).toContain(id)
  }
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
    for (const field of Object.values(receipt)) expect(terminal.message).toContain(String(field))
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
      /verify.*receipt/i
    )
  }
  for (const headers of [new Headers(), new Headers(receiptHeaders)]) {
    expect(() => decideReceipt(manual, headers)).toThrow(/verify.*receipt/i)
  }
})

it('retains the original stop across swallowed or wrapped errors without affecting another investigation', async () => {
  const result = decideReceipt(planGammaRequest(body, new Headers(), id), new Headers(replay))
  if (result.kind !== 'replay') throw new Error('Expected receipt only')
  for (const stop of [
    new GammaReceiptOnly(result.receipt),
    new GammaError('Run cia login --gamma.'),
  ]) {
    const interrupted = withGraphOperation(async () => {
      claimGraphRoute({ kind: 'active', session: { attempt: id } })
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
      throw new Error('SDK wrapper', { cause: new GammaError('Run cia login --gamma.') })
    })
  ).rejects.toThrow('cia login --gamma')
})

it('retains allowance eligibility without permitting a purchase or charging through a locked wallet', () => {
  expect(decideGammaWallet({ kind: 'allowance', wallet: 'available' })).toEqual({
    kind: 'wallet-proof',
  })
  expect(decideGammaWallet({ kind: 'allowance', wallet: 'absent' })).toEqual({
    kind: 'installation-proof',
  })
  expect(decideGammaWallet({ kind: 'allowance', wallet: 'unavailable' }).kind).toBe('blocked')
  expect(decideGammaWallet({ kind: 'purchase' })).toMatchObject({
    kind: 'blocked',
    message: expect.stringContaining('cia logout'),
  })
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
    claimGraphRoute({ kind: 'active', session: { attempt: 'session' } })
    expect(planNextRequest(null, new Headers()).kind).toBe('control')
    const body = JSON.stringify({ method: 'tools/call', params: { name: tool } })
    const planned = planNextRequest(body, new Headers())
    expect(planned.kind).toBe('call')
    expect(planned.headers.get('Idempotency-Key')).toBe(id)
    expect(planned.headers.has('X-CIA-Gamma-Receipt-Only')).toBe(false)
    expect(() => planNextRequest(body, new Headers())).toThrow()
  })
})
