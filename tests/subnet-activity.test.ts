import { describe, expect, it } from 'vitest'
import {
  activityReads,
  activityResult,
  parseSubnetRequest,
  registrationRead,
  resolveSubnet,
} from '../src/mcp/subnet-activity.js'
import { parseMcpCallArgs } from '../src/mcp/call-args.js'

const now = Date.UTC(2026, 11, 13, 11)
const args = { network: 'bittensor', subnet: 'SN90' }
const row = {
  netuid: 90,
  name: 'KubeTEE',
  registered_height: 8618670,
  address: 'subnet:90@8618670',
}
describe('subnet activity', () => {
  it('pins the active generation and the exact half-open window before selecting facts', () => {
    const input = parseMcpCallArgs([
      'network=bittensor',
      'subnet=SN90',
      'hours=168',
      `end_timestamp=${now}`,
    ])
    const request = parseSubnetRequest(input, now)
    expect(request).toMatchObject({ start: now - 7 * 86400000, end: now })
    expect(registrationRead(request).query).toContain('s.netuid = 90 AND s.removed_height IS NULL')
    const reads = activityReads(resolveSubnet(request, [row]), request, ['summary', 'wallets'])
    expect(reads.map((r) => r.id)).toEqual(['owner', 'summary', 'wallets'])
    expect(reads[1].query).toBe(
      `USE facts MATCH (s:Subnet {address: "subnet:90@8618670"}) WHERE s.block_timestamp >= ${request.start} AND s.block_timestamp < ${now} RETURN s.summary AS summary LIMIT 1`
    )
    for (const bad of [
      { network: 'robinhood' },
      { hours: 0 },
      { hours: 169 },
      { end_timestamp: now + 1 },
      { subnet: 'SN0' },
    ]) {
      expect(() => parseSubnetRequest({ ...args, ...bad }, now)).toThrow()
    }
  })
  it('matches exact names without sending user text or trusting arbitrary registration keys', () => {
    const request = parseSubnetRequest({ ...args, subnet: 'kubetee' }, now)
    expect(registrationRead(request).query).not.toContain('kubetee')
    expect(resolveSubnet(request, [row])).toEqual(row)
    expect(() => resolveSubnet(request, [row, row])).toThrow('Several')
    expect(() => resolveSubnet(request, [{ ...row, name: 'KubeTEE factory' }])).toThrow('No active')
    expect(() => resolveSubnet(request, [{ ...row, address: 'subnet:90@1' }])).toThrow()
  })
  it('stops the investigation when no market section was served', () => {
    const result = activityResult(
      row,
      parseSubnetRequest(args, now),
      { network: 'bittensor', display_name: 'Bittensor', status: 'live', tools: {} },
      new Map()
    )
    expect(result.hint).toContain('Stop here')
    expect(result.not_read.map(({ part }) => part)).toEqual(
      expect.arrayContaining(['summary', 'trades', 'sandwiches', 'wallets'])
    )
    expect(result).not.toHaveProperty('summary')
  })
  it('keeps refusals apart from empty events and marks capped lists', () => {
    const request = parseSubnetRequest(args, now)
    const result = activityResult(
      row,
      request,
      {
        network: 'bittensor',
        display_name: 'Bittensor',
        status: 'live',
        tools: {},
        layers: { facts: { enabled: true, subnet_reads: ['wallets', 'summary', 'trades'] } },
      },
      new Map([
        ['summary', { ok: false, error: 'query_timeout' }],
        ['wallets', { ok: true, results: Array.from({ length: 25 }, (_, i) => ({ buys: i })) }],
        ['trades', { ok: true, results: [] }],
      ])
    )
    expect(result).not.toHaveProperty('summary')
    expect(result.not_read).toContainEqual(
      expect.objectContaining({ part: 'sandwiches', code: 'not_advertised' })
    )
    expect(result.possibly_truncated).toEqual(['wallets'])
    expect(result).toHaveProperty('trades', [])
  })
})
