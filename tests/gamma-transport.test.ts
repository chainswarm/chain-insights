import { expect, it } from 'vitest'
import { decideGammaReply, decideRoute, planGammaRequest } from '../src/gamma/transport.js'
import { FINAL_SPEND_WARNING } from '../src/gamma/warning.js'
import { graphFailureReply } from '../src/mcp/result/graph-wrap.js'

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
  expect(decideRoute(undefined, ordinary, true).kind).toBe('blocked')
  expect(decideRoute({ kind: 'ordinary' }, active).kind).toBe('blocked')
  expect(decideRoute(paid, ordinary).kind).toBe('blocked')
  expect(decideRoute(paid, { ...active, session: { attempt: next } }).kind).toBe('blocked')
})

it('retries one lost tool response with the same body and UUID and accepts only a matching direct retry', () => {
  const source = new Headers({ 'Content-Type': 'application/json' })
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
  const direct = { tool, id }
  expect(planGammaRequest(body, source, next, direct).headers.get('Idempotency-Key')).toBe(id)
  const control = planGammaRequest('{"method":"initialize"}', source, next, direct)
  expect(control.headers.get('Idempotency-Key')).toBe(next)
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
    expect(reply.message).not.toMatch(/x402|USDC|cia wallet/i)
    if (status === 401) expect(reply.message).toContain('cia login --gamma')
    if (status === 402) {
      expect(reply.message.startsWith(FINAL_SPEND_WARNING)).toBe(true)
      expect(reply.message.indexOf('cia gamma balance')).toBeGreaterThan(FINAL_SPEND_WARNING.length)
      expect(reply.message.indexOf('top up')).toBeGreaterThan(FINAL_SPEND_WARNING.length)
      const proxy = graphFailureReply(tool, {}, reply.message)
      expect(proxy.isError).toBe(true)
      expect(proxy.text).toContain(reply.message)
    }
    if (status === 409 || status === 503) expect(reply.message).toContain(id)
  }
})
