import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { AddressCardDocument, LoadedAddressCard } from '../src/mcp/address-card.js'
import { AML_ADDRESS_RISK_DESCRIPTION, handleAmlAddressRisk } from '../src/mcp/address-risk.js'
import { ANSWER_HINT, answerHintFor } from '../src/mcp/answer-hint.js'
import { handleAmlDeployerScreen } from '../src/mcp/deployer-screen.js'
import { handleAmlExchangeDepositCheck } from '../src/mcp/exchange-deposit-check.js'
import type { ExchangeRegistryDocument, LoadedExchangeRegistry } from '../src/mcp/exchange-registry.js'
import {
  addressInputDescription,
  addressRuleOf,
  isReadAddress,
  isSs58Key,
  parseNetworkAddress,
  rowAddressOrNull,
} from '../src/mcp/network-address.js'
import { addressOrNull } from '../src/mcp/row-values.js'
import { handleAmlTopCounterparties, parseTopCounterpartiesArgs } from '../src/mcp/top-counterparties.js'
import { repoRoot } from './dex-registry.js'
import { readV2 } from './helpers/v2-reply.js'

// The address a network takes, checked once at the edge. The keys below are the
// public development keys of Substrate (Alice and Bob) under the generic prefix
// 42 that Bittensor uses, and Alice under prefix 0. No server is reached: every
// graph port answers in memory and records what it was sent.

const ALICE = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'
const BOB = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty'
const ALICE_PREFIX_0 = '15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5'
const EVM = '0x31a817802ee183eb8b13167ffe24bd28dcc6f30c'

/** The key with its last character swapped for another of the alphabet: the checksum no longer holds. */
const wrongChecksum = ALICE.slice(0, -1) + (ALICE.endsWith('Y') ? 'Z' : 'Y')

describe('the address rule of a network', () => {
  it('takes the EVM rule for a network the table does not name', () => {
    expect(addressRuleOf('robinhood')).toEqual({ family: 'evm' })
    expect(addressRuleOf('some-new-chain')).toEqual({ family: 'evm' })
    expect(addressRuleOf('bittensor')).toMatchObject({ family: 'ss58', prefix: 42 })
  })

  it('accepts a valid SS58 key on bittensor and keeps its case', () => {
    const parsed = parseNetworkAddress('bittensor', `  ${ALICE} `)
    expect(parsed).toEqual({ ok: true, address: ALICE })
    expect(isSs58Key(BOB, 42)).toBe(true)
  })

  it('refuses a key whose checksum fails', () => {
    expect(isSs58Key(wrongChecksum)).toBe(false)
    const parsed = parseNetworkAddress('bittensor', wrongChecksum)
    expect(parsed.ok).toBe(false)
    expect(!parsed.ok && parsed.reason).toContain('fails its checksum')
  })

  it('refuses a key of the wrong length', () => {
    expect(isSs58Key(ALICE.slice(0, -1))).toBe(false)
    expect(isSs58Key(`${ALICE}1`)).toBe(false)
    const parsed = parseNetworkAddress('bittensor', ALICE.slice(0, 40))
    expect(!parsed.ok && parsed.reason).toContain('network bittensor takes the full Bittensor account key, 48 characters')
  })

  it('refuses a key whose case was changed: base58 is case-sensitive', () => {
    expect(isSs58Key(ALICE.toLowerCase())).toBe(false)
    expect(parseNetworkAddress('bittensor', ALICE.toLowerCase()).ok).toBe(false)
  })

  it('refuses a key of another network prefix on bittensor', () => {
    expect(isSs58Key(ALICE_PREFIX_0, 0)).toBe(true)
    const parsed = parseNetworkAddress('bittensor', ALICE_PREFIX_0)
    expect(!parsed.ok && parsed.reason).toContain('another network prefix')
  })

  it('refuses a 0x address on bittensor and names what the network takes', () => {
    const parsed = parseNetworkAddress('bittensor', EVM)
    expect(parsed.ok).toBe(false)
    expect(!parsed.ok && parsed.reason).toContain('network bittensor takes the full Bittensor account key')
    expect(!parsed.ok && parsed.reason).toContain('is a 0x address')
  })

  it('refuses an SS58 key on an EVM network and names the network it belongs to', () => {
    const parsed = parseNetworkAddress('robinhood', ALICE)
    expect(parsed.ok).toBe(false)
    expect(!parsed.ok && parsed.reason).toBe(
      `address is required: 0x plus 40 hex characters. ${ALICE} is a Bittensor account key: pass it with network=bittensor.`
    )
  })

  it('keeps the EVM rule unchanged: 0x plus 40 hex, lowered', () => {
    expect(parseNetworkAddress('robinhood', EVM.toUpperCase().replace('0X', '0x'))).toEqual({ ok: true, address: EVM })
    expect(parseNetworkAddress('robinhood', '0xabc')).toEqual({
      ok: false,
      reason: 'address is required: 0x plus 40 hex characters.',
    })
  })

  it('lets both shapes into a read and nothing that could leave its quotes', () => {
    expect(isReadAddress(EVM)).toBe(true)
    expect(isReadAddress(ALICE)).toBe(true)
    expect(isReadAddress(EVM.toUpperCase())).toBe(false)
    expect(isReadAddress('5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHG"}) RETURN 1')).toBe(false)
  })

  it('reads an answer row address of either shape', () => {
    expect(rowAddressOrNull(ALICE)).toBe(ALICE)
    expect(addressOrNull(EVM.toUpperCase().replace('0X', '0x'))).toBe(EVM)
    expect(addressOrNull(ALICE)).toBe(ALICE)
    expect(addressOrNull(wrongChecksum)).toBeNull()
  })

  it('says in every description which key shape each network takes', () => {
    expect(addressInputDescription()).toBe(
      '0x plus 40 hex characters, any case; on network bittensor, the full Bittensor account key, 48 characters starting with 5, as written (the case counts)'
    )
    expect(AML_ADDRESS_RISK_DESCRIPTION).toContain('on network bittensor, all 48 characters of the Bittensor account key')
  })

  it('keeps the answer hint of an EVM network word for word', () => {
    expect(answerHintFor('robinhood')).toBe(ANSWER_HINT)
    expect(answerHintFor('bittensor')).toContain('(the Bittensor account key, all 48 characters, its case as written)')
    expect(answerHintFor('bittensor')).not.toContain('0x plus 40')
  })
})

// ------------------------------------------------- the key reaches the read unchanged

type Batch = { network: string; queries: Array<{ id: string; query: string }> }

const card: LoadedAddressCard = {
  document: JSON.parse(readFileSync(join(repoRoot, 'registry', 'address-card.json'), 'utf8')) as AddressCardDocument,
  source: 'packaged',
}
const exchanges: LoadedExchangeRegistry = {
  document: JSON.parse(
    readFileSync(join(repoRoot, 'registry', 'exchanges', 'robinhood.json'), 'utf8')
  ) as ExchangeRegistryDocument,
  source: 'packaged',
}

const batchPort = (members: unknown[], sent: Batch[]) => async (batch: Batch) => {
  sent.push(batch)
  return { structuredContent: { facts: { queries: members } } }
}

describe('a Bittensor key on each tool path', () => {
  it('aml_address_risk sends the key as written, and no delegation read', async () => {
    const sent: Batch[] = []
    const node = { id: 'node', ok: true, results: [{ address: ALICE, node_labels: ['Address'], degree_total: 3 }] }
    const result = await handleAmlAddressRisk(
      { network: 'bittensor', address: ALICE },
      {
        loadAddressCard: async () => card,
        loadExchangeRegistry: async () => exchanges,
        graphQueryBatch: batchPort([node], sent),
        describeFailure: (err) => (err as Error).message,
      }
    )
    expect(result.isError).toBe(false)
    expect(sent[0]!.network).toBe('bittensor')
    expect(sent[0]!.queries[0]!.query).toContain(`{address: "${ALICE}"}`)
    const ids = sent.flatMap((batch) => batch.queries.map((query) => query.id))
    expect(ids).not.toContain('chain')
    expect(ids).not.toContain('authorizations')
  })

  it('aml_address_risk refuses a 0x address on bittensor before any read', async () => {
    const sent: Batch[] = []
    const result = await handleAmlAddressRisk(
      { network: 'bittensor', address: EVM },
      {
        loadAddressCard: async () => card,
        loadExchangeRegistry: async () => exchanges,
        graphQueryBatch: batchPort([], sent),
        describeFailure: (err) => (err as Error).message,
      }
    )
    expect(result.isError).toBe(true)
    const { error } = readV2(result)
    expect(error).toMatchObject({ code: 'invalid_argument', rule: 'address', class: 'refused' })
    expect(error?.fix).toMatch(/^address is required: network bittensor takes/)
    expect(sent).toHaveLength(0)
  })

  it('aml_exchange_deposit_check sends the key as written', async () => {
    const sent: Batch[] = []
    await handleAmlExchangeDepositCheck(
      { network: 'bittensor', address: ALICE },
      {
        loadExchangeRegistry: async () => exchanges,
        graphQueryBatch: batchPort([], sent),
        describeFailure: (err) => (err as Error).message,
      }
    )
    expect(sent[0]!.network).toBe('bittensor')
    for (const { query } of sent[0]!.queries) expect(query).toContain(`"${ALICE}"`)
  })

  it('aml_top_counterparties sends the key as written', async () => {
    expect(parseTopCounterpartiesArgs({ network: 'bittensor', address: ALICE })).toMatchObject({
      input: { address: ALICE },
    })
    const queries: Array<{ network: string; query: string }> = []
    await handleAmlTopCounterparties(
      { network: 'bittensor', address: ALICE },
      {
        graphQuery: async (args) => {
          queries.push(args)
          return { structuredContent: { facts: { query: { ok: true, results: [] } } } }
        },
        graphQueryBatch: async () => ({ structuredContent: { facts: { queries: [] } } }),
        describeFailure: (err) => (err as Error).message,
        now: () => new Date('2026-12-10T12:00:00Z'),
      }
    )
    expect(queries[0]!.network).toBe('bittensor')
    expect(queries[0]!.query).toContain(`(a:Address {address: "${ALICE}"})`)
  })

  it('aml_evm_deployer_screen sends the key as written', async () => {
    const sent: Batch[] = []
    await handleAmlDeployerScreen(
      { network: 'bittensor', address: ALICE },
      { graphQueryBatch: batchPort([], sent), describeFailure: (err) => (err as Error).message }
    )
    expect(sent[0]!.network).toBe('bittensor')
    expect(sent[0]!.queries.some(({ query }) => query.includes(`{address:'${ALICE}'}`))).toBe(true)
  })
})
