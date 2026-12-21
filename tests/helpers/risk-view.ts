import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { repoRoot } from '../dex-registry.js'
import type { Json } from '../../src/mcp/result/build.js'

const key = 'a'.repeat(64)
const network = 'robinhood'
const address = '0x' + '1'.repeat(40)
const other = '0x' + '2'.repeat(40)
const input = { network, address, result_version: 3 }
const cut = {
  network,
  height: 20,
  block_hash: '0x' + key,
  holders_through_block: 18,
  holder_hash: '0x' + key,
}
const view = {
  epoch: 1,
  snapshot_id: key,
  graph_ref: key,
  evidence_revision: key,
  profile: key,
  exposure_id: '',
  reader_bundle: key,
  cuts: [cut],
  covered: [{ network, through: 20 }],
}
const score = {
  level: 'low',
  score: 0.1,
  day: '2026-01-02',
  model_id: key,
  window_id: key,
  policy_id: key,
  receipt: key,
}
const wallet = {
  labels: [],
  steps: [],
  marks: ['Sanctioned'],
  current: null,
  peak: null,
  confirmation: null,
  body: null,
  fold_id: key,
  exposure: { state: 'updating' },
}
const party = { network, address: other, role: 'founder', side: 'input', usd: 1 }
const values = {
  address: wallet,
  facts: { kind: 'account', claims: ['listing'], card: {} },
  registry: { name: null },
  delegation: { delegate: null },
  authorization: [],
  payment: { exchange_ends: [], senders_read: true, partners: [], left_out: 0, limits: [] },
  dictionary: Object.fromEntries(
    ['address-card', 'address-card-next', 'address-card-v5'].map((name, i) => [
      ['frozen', 'next', 'severity'][i],
      JSON.parse(readFileSync(join(repoRoot, 'registry', name + '.json'), 'utf8')).words,
    ])
  ),
  transaction: {
    block_height: 19,
    movements: [],
    movements_truncated: false,
    parties: [{ ...party, role: 'payer' }],
  },
  holder: {
    pools: [],
    pools_found: 0,
    pools_truncated: false,
    parties_truncated: false,
    holders_through_block: 18,
    holder_hash: '0x' + key,
    parties: [party],
  },
}
function source(changes: Json = {}, changedPin = false, route = view) {
  const pin = { view: route, expires_at: Math.floor(Date.now() / 1000) + 60, token: key }
  const rows: Json = { ...values, ...changes }
  return {
    riskView: async (name: string, args: Json) => {
      if (name === 'risk_view_pin')
        return {
          structuredContent: {
            ...pin,
            ...(args.result_version === 2 ? { result_version: 2 } : {}),
          },
        }
      const queries = args.queries as Json[]
      return {
        structuredContent: {
          pin: changedPin
            ? { ...pin, view: { ...route, cuts: [{ ...cut, block_hash: '0x' + 'b'.repeat(64) }] } }
            : (args.pin as Json)?.result_version === 2
              ? { ...pin, result_version: 2 }
              : pin,
          results: queries.map((q) => ({
            ...q,
            value:
              rows[String(q.kind) + ':' + String(q.key)] ??
              (q.kind === 'facts' && q.key === address
                ? { ...values.facts, kind: 'token' }
                : rows[String(q.kind)]),
          })),
        },
      }
    },
  }
}

export const riskSample = {
  key,
  network,
  address,
  other,
  input,
  view,
  score,
  wallet,
  values,
  source,
}
