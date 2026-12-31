import { encodeAddress } from '@polkadot/util-crypto'
import { expect, it } from 'vitest'
import { handleAmlAddressRisk, type AddressRiskDependencies } from '../src/mcp/address-risk.js'
import { handleAmlExposure } from '../src/mcp/aml-exposure.js'
import { riskSample } from './helpers/risk-view.js'

const { key, source, other, view, wallet } = riskSample
const address = '0x' + 'Ab'.repeat(20)
const account = address.toLowerCase()
const native = encodeAddress(new Uint8Array(32).fill(1), 42)
const path = {
  scam_kind: 'scam',
  band: 'high',
  score: 0.8,
  steps: 2,
  trail_id: key,
  path_address: other,
  way: JSON.stringify(['0x' + '3'.repeat(40)]),
  link_payments: 1,
  link_two_way: false,
  possible_victim: false,
}
const ready = { state: 'ready', profile: key, evidence_revision: key, paths: [path] }
const contact = {
  address: other,
  direction: 'sent_to_subject',
  tx_count: 2,
  first_seen_utc: '2026-01-01 02:00:00 UTC',
  last_seen_utc: '2026-01-02T03:00:00Z',
}
function reader(network: string, exposure: object, changed = false) {
  const payment = {
    exchange_ends: [],
    senders_read: true,
    left_out: 4,
    limits: ['Newest 25'],
    partners: [
      { ...contact, tokens_worth_usd: 2 },
      { ...contact, address: '0x' + '4'.repeat(40), tokens_worth_usd: 3, last_seen_utc: null },
    ],
  }
  const route = {
    ...view,
    exposure_id: 'paths' in exposure ? key : '',
    cuts: [{ ...view.cuts[0], network }],
    covered: [{ network, through: 20 }],
  }
  const deps = source({ address: { ...wallet, exposure }, payment }, changed, route)
  return async (request: unknown) =>
    handleAmlAddressRisk(request, deps as AddressRiskDependencies, 'require-view')
}

it('reads each EVM ledger under its own pin and keeps paths separate from dated contacts', async () => {
  for (const network of ['robinhood', 'ethereum', 'bittensor_evm']) {
    const read = reader(network, ready)
    const calls: unknown[] = []
    const reply = await handleAmlExposure(
      { network, address },
      {
        addressRisk: async (request) => {
          calls.push(request)
          return read(request)
        },
      }
    )
    expect(calls).toEqual([{ network, address: account, result_version: 3 }])
    expect(reply.structuredContent).toMatchObject({
      network,
      through_block: 20,
      not_read: [],
      body: {
        rows: [path],
        sections: [{ name: 'direct_counterparties', rows: [contact] }],
        detail: {
          state: 'ready',
          address: account,
          profile: key,
          evidence_revision: key,
          contacts_checked: 2,
          contacts_flagged: 2,
          contacts_omitted: 4,
          contacts_undated: 1,
          contact_limits: ['Newest 25'],
        },
      },
    })
  }
})

it('allows an empty finding only for a complete ready view', async () => {
  const network = 'bittensor_evm'
  const request = { network, address }
  const empty = await handleAmlExposure(request, {
    addressRisk: reader(network, { ...ready, paths: [] }),
  })
  expect(empty.structuredContent).toMatchObject({
    not_read: [],
    body: { rows: [], detail: { state: 'ready' } },
  })
  const pending = await handleAmlExposure(request, {
    addressRisk: reader(network, { state: 'updating' }),
  })
  expect(pending.structuredContent).toMatchObject({
    not_read: [{ code: 'updating' }],
    body: {
      rows: [],
      sections: [{ rows: [contact] }],
      detail: { state: 'updating', profile: null },
    },
  })
  const pinned = await reader(network, ready)({ network, address, result_version: 3 })
  const result = pinned.structuredContent
  for (const addressRisk of [
    reader('bittensor', ready),
    reader(network, ready, true),
    reader(network, { ...ready, evidence_revision: 'c'.repeat(64) }),
    reader(network, { ...ready, profile: 'b'.repeat(64) }),
    reader(network, { ...ready, paths: [{ ...path, way: JSON.stringify([native]) }] }),
    reader(network, { ...ready, paths: [{ ...path, steps: 1 }] }),
    async () => ({ structuredContent: { ...result, network: 'robinhood' } }),
    async () => ({ structuredContent: { ...result, page: { ...result.page, truncated: true } } }),
    async () => ({
      structuredContent: {
        ...result,
        body: { ...result.body, subject: { kind: 'address', id: other } },
      },
    }),
  ]) {
    const reply = await handleAmlExposure(request, { addressRisk })
    expect(reply.structuredContent).toMatchObject({
      not_read: [{ code: 'unavailable' }],
      body: { rows: [], detail: { state: 'unavailable' } },
    })
  }
})

it('rejects uncertain ledgers and wrong address families before a read', async () => {
  let reads = 0
  for (const args of [
    { address },
    { network: 'base', address },
    { network: 'bittensor', address },
    { network: 'bittensor_evm', address: native },
    { network: 'bittensor', address: native.toLowerCase() },
  ]) {
    const reply = await handleAmlExposure(args, {
      addressRisk: async () => {
        reads++
        return {}
      },
    })
    expect(reply.isError).toBe(true)
  }
  expect(reads).toBe(0)
})
