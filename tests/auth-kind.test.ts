import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { AddressCardDocument, LoadedAddressCard } from '../src/mcp/address-card.js'
import {
  AML_ADDRESS_RISK_DESCRIPTION,
  addressNodeQuery,
  addressRiskFromMembers,
} from '../src/mcp/address-risk.js'
import { accountAuthOf, AUTH_KINDS, AUTH_KINDS_BY_NETWORK, authKindOf } from '../src/mcp/auth-kind.js'
import { mirrorGraphNetworkCapabilities, withAuthKinds } from '../src/mcp/capabilities.js'
import { cardDictionariesOf } from '../src/mcp/address-card.js'
import { KNOWN_PUBLIC_TOOL_DESCRIPTIONS } from '../src/mcp/proxy.js'
import { repoRoot } from './dex-registry.js'

// The auth kind of an account: how it proves it owns its address. It comes
// from the address card, it is a fact, and it never reaches the risk word.

const card: LoadedAddressCard = {
  document: JSON.parse(
    readFileSync(join(repoRoot, 'registry', 'address-card.json'), 'utf8')
  ) as AddressCardDocument,
  source: 'packaged',
}

const SUBJECT = '0x31a817802ee183eb8b13167ffe24bd28dcc6f30c'

const ROW = {
  node_labels: ['Address', 'Account'],
  card_version: '2',
  identity: null,
  identity_name: null,
  identities: [],
  address_roles: [],
  behaviour: null,
  evidence: ['victim'],
  judgements: [],
  sources: ['rule'],
  risk_level: 'MEDIUM',
  risk_score: 0.41,
  exchange_role: null,
}

const answerOf = async (row: Record<string, unknown>) => {
  const dictionary = await cardDictionariesOf(async () => card, {})
  const members = new Map([
    ['node', { id: 'node', ok: true, results: [row] }],
    ['in', { id: 'in', ok: true, results: [] }],
    ['out', { id: 'out', ok: true, results: [] }],
  ])
  const built = addressRiskFromMembers('robinhood', SUBJECT, members as never, dictionary, [])
  if ('failure' in built) throw new Error(built.failure)
  return built.result
}

describe('accountAuthOf reads the card once, at the edge', () => {
  it('reads the kind, the scheme and the other kinds, strongest first', () => {
    expect(
      accountAuthOf({
        auth_kind: 'SMART_ACCOUNT',
        auth_scheme: 'p256',
        auth_all: ['classical', 'delegated', 'smart_account', 'delegated'],
      })
    ).toEqual({ auth_kind: 'smart_account', auth_scheme: 'p256', auth_all: ['delegated', 'classical'] })
  })

  it('gives nothing for a card with no kind, or a kind the tools do not know', () => {
    expect(accountAuthOf(undefined)).toBeNull()
    expect(accountAuthOf({ auth_kind: null, auth_scheme: 'secp256k1' })).toBeNull()
    expect(accountAuthOf({ auth_kind: 'quantum_magic' })).toBeNull()
  })

  it('answers classical for a plain account that has no auth label, and for no contract', () => {
    expect(accountAuthOf({ node_labels: ['Address', 'Account'] })).toEqual({ auth_kind: 'classical' })
    expect(accountAuthOf({ node_labels: ['Address', 'Contract'] })).toBeNull()
    expect(accountAuthOf({ node_labels: ['Address'] })).toBeNull()
    expect(accountAuthOf({ node_labels: ['Address', 'Account'], auth_kind: 'delegated' })?.auth_kind).toBe('delegated')
  })

  it('leaves out a scheme of another shape and kinds it does not know', () => {
    expect(
      accountAuthOf({ auth_kind: 'pq_ml_dsa', auth_scheme: 'ml dsa <65>', auth_all: ['other', 7] })
    ).toEqual({ auth_kind: 'pq_ml_dsa' })
  })

  it('knows the eight kinds, and every network lists only them', () => {
    expect(AUTH_KINDS).toHaveLength(8)
    for (const kinds of Object.values(AUTH_KINDS_BY_NETWORK)) {
      for (const kind of kinds) expect(authKindOf(kind)).toBe(kind)
    }
  })
})

describe('aml_address_risk names the auth kind beside the word', () => {
  it('reads the three card properties on the node read', () => {
    expect(addressNodeQuery(SUBJECT)).toContain(
      'a.auth_kind AS auth_kind, a.auth_scheme AS auth_scheme, a.auth_all AS auth_all LIMIT 1'
    )
  })

  it('carries auth_kind, auth_scheme and auth_all, and the risk word is the same as without them', async () => {
    const plain = await answerOf(ROW)
    expect(plain.auth_kind).toBe('classical')
    expect(plain).not.toHaveProperty('auth_scheme')
    expect(plain).not.toHaveProperty('auth_all')
    for (const kind of AUTH_KINDS) {
      const answer = await answerOf({ ...ROW, auth_kind: kind, auth_scheme: 'scheme-1', auth_all: ['classical'] })
      expect(answer.auth_kind).toBe(kind)
      expect(answer.auth_scheme).toBe('scheme-1')
      expect(answer.risk).toEqual(plain.risk)
      expect(answer.model).toEqual(plain.model)
    }
  })

  it('says in the description that a kind is a fact, never a risk', () => {
    expect(AML_ADDRESS_RISK_DESCRIPTION).toContain(
      'a post-quantum, delegated or smart account is not by itself a risk, and the kind never changes risk.word'
    )
  })
})

describe('meta_network_capabilities lists the kinds each network serves', () => {
  const mirrored = mirrorGraphNetworkCapabilities({
    networks: [
      { network: 'robinhood', tools: {} },
      { network: 'bittensor', tools: {} },
      { network: 'bittensor_evm', tools: {} },
      { network: 'another', tools: {} },
    ],
  })
  const networks = withAuthKinds(mirrored).networks

  it('adds auth_kinds to a network it knows', () => {
    expect(networks.map((network) => [network.network, network.auth_kinds])).toEqual([
      ['robinhood', ['classical', 'delegated', 'smart_account']],
      ['bittensor', ['classical', 'pq_ml_dsa', 'pq_slh_dsa', 'rotating', 'recovered']],
      ['bittensor_evm', ['classical', 'delegated', 'smart_account', 'pq_h160', 'recovered']],
      ['another', undefined],
    ])
    expect(networks[3]).not.toHaveProperty('auth_kinds')
  })

  it('names no network the server did not list, and leaves the mirror itself unchanged', () => {
    expect(withAuthKinds(mirrorGraphNetworkCapabilities({ networks: [] })).networks).toEqual([])
    expect(mirrored.networks.every((network) => !('auth_kinds' in network))).toBe(true)
  })

  it('says what auth_kinds is in its description', () => {
    expect(KNOWN_PUBLIC_TOOL_DESCRIPTIONS.meta_network_capabilities).toContain('auth_kinds')
  })
})
