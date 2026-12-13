import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { publicSkillNames } from '../src/skill-refresh.js'
import { chainCatalogue } from './support/chain-catalogue.js'
import { factsColumns } from './support/facts-columns.js'
import { flat, sectionWith } from './support/schema-text.js'

// The graph query compatibility guide describes the graph as it is built now:
// every link type, the ten ML pattern link types, role words, and none of the
// retired names or Bittensor labels. The EVM schema skill is gone: the cypher
// skill shows how to read the keys of a sample instead of listing them.

const root = process.cwd()

function read(path: string): string {
  return readFileSync(join(root, path), 'utf8')
}

const CYPHER = 'skills/chain-insights-cypher/SKILL.md'
const COMPAT = 'docs/graph-query-compatibility.md'
const GRAPH_TOOLS = 'docs/graph-tools.md'
const PROXY = 'src/mcp/proxy.ts'

// Every file a reader is served, walked, so no file can keep an old wording.
function filesUnder(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const path = `${dir}/${name}`
    return statSync(join(root, path)).isDirectory() ? filesUnder(path) : [path]
  })
}

const SERVED_FILES = ['src', 'skills', 'docs']
  .flatMap(filesUnder)
  .filter((file) => /\.(md|ts|json|cjs)$/.test(file))

const LINK_TYPES = [
  'APPROVED',
  'DEPLOYED_CONTRACT',
  'SPONSORED',
  'BUNDLED',
  'SIGNED_FOR',
  'SIGNED_AUTHORIZATION',
] as const

const ML_PATTERN_TYPES = [
  'CYCLE_PARTICIPANT',
  'LAYERING_HOP',
  'SMURFING_CLUSTER',
  'SYBIL_CLUSTER',
  'MOTIF_PARTICIPANT',
  'RISK_PROXIMITY',
  'BURST_ACTIVITY',
  'DORMANT_REACTIVATION',
  'THRESHOLD_EVASION',
  'FLASH_LOAN_ENVELOPE',
] as const

const RETIRED = [
  'first_tx_id',
  'last_tx_id',
  'bucket_start_timestamp',
  'bucket_end_timestamp',
  'owner_last_height',
  'BRIDGE_CROSSED',
  ':Instrument',
  ':Coinbase',
  ':Neuron',
]

describe.each([COMPAT])('%s', (file) => {
  const text = read(file).replace(/\s+/g, ' ')

  it('documents registered subnets and excludes retired names', () => {
    expect(text).toContain(':Subnet {address: "subnet:90@8618670"}')
    for (const name of RETIRED) expect(text.includes(name), `${file} names ${name}`).toBe(false)
  })

  it.each(LINK_TYPES)('describes %s', (type) => {
    expect(text.includes(`\`${type}\``), `${file} does not name ${type}`).toBe(true)
  })

  it('describes the EIP-7702 link: a SET_CODE authorization, and a permit lands on APPROVED', () => {
    expect(text).toContain('EIP-7702')
    expect(text).toContain('`SET_CODE`')
    expect(text).toMatch(/permit lands on `APPROVED`, never here/)
  })

  it('names the three layers setting :Pool', () => {
    expect(text).toMatch(/Three layers set `:Pool` \(`dex_pools`,\s+`dex_swaps` and `dex_liquidity`\)/)
    expect(text).toMatch(/pool with liquidity and no swap carries\s+it/)
    expect(text).toMatch(/so does a pool with neither/)
  })

  it('gives BRIDGED one link per event kind and asset, and gives LINKED a last_height', () => {
    expect(text).toMatch(/`BRIDGED` has one link per [^.]{0,80}event kind and asset/)
    expect(text).not.toMatch(/totals_raw/)
    expect(text).toMatch(/`last_height`/)
  })
})

// OPERATED_BY points at the actor, not at an approval (design.md, "Merge rules
// that are not a plain add"; decision log R10 and R16).
describe('OPERATED_BY is the transaction sender, never the approved spender', () => {
  const SENTENCE =
    "the transaction sender that moved the owner's tokens (ERC-20/721), or the event operator (ERC-1155); not the approved spender"

  it.each([COMPAT, GRAPH_TOOLS, PROXY])('%s gives the ruled sentence', (file) => {
    const text = read(file).replace(/\s+/g, ' ')
    expect(text.includes(SENTENCE), `${file} lacks the ruled OPERATED_BY sentence`).toBe(true)
    // The task check greps line by line: the closing words stay on one line.
    expect(read(file).includes('not the approved spender'), `${file} wraps the closing words`).toBe(
      true
    )
  })

  it('no file under src, skills or docs calls the destination an approved operator', () => {
    for (const file of SERVED_FILES) {
      const text = read(file).replace(/\s+/g, ' ')
      expect(/approved operator/i.test(text), `${file} says approved operator`).toBe(false)
      expect(/operator executed transfers on the owner/i.test(text), `${file} says on behalf`).toBe(
        false
      )
      expect(/executed a transfer on the owner/i.test(text), `${file} says on behalf`).toBe(false)
    }
  })
})

// EVM only on the reader side: the Bittensor schema skill and every link to it
// are gone. Past CHANGELOG.md entries stay as history (decision log R11). The
// installer is the one file that still names it, in its retired-skill list, so
// an install from an earlier release deletes the old copy (decision log R25).
describe('the Bittensor schema skill is gone', () => {
  const NAME = ['chain-insights', 'schema', 'bittensor'].join('-')

  it('ships no folder for it', () => {
    expect(existsSync(join(root, 'skills', NAME))).toBe(false)
  })

  it('no served file or contract test links to it', () => {
    const files = [
      ...SERVED_FILES,
      'README.md',
      ...filesUnder('tests').filter((file) => /\.(ts|json)$/.test(file)),
    ]
    for (const file of files) {
      expect(read(file).includes(NAME), `${file} names ${NAME}`).toBe(false)
    }
  })

  it('the installer lists it as retired and never as a shipped skill', () => {
    const installer = read('bin/install.cjs')
    const list = (name: string): string => {
      const match = new RegExp(`const ${name} = Object\\.freeze\\(\\[([^\\]]*)\\]\\)`).exec(
        installer
      )
      expect(match, `bin/install.cjs has no ${name} list`).not.toBeNull()
      return match?.[1] ?? ''
    }
    expect(list('RETIRED_SKILL_NAMES')).toContain(`'${NAME}'`)
    // The installer ships what skills/ holds, never a retired name
    // (tests/installer.test.ts), and skills/ holds no folder for it.
    expect(publicSkillNames(join(root, 'skills'))).not.toContain(NAME)
  })
})

// The ML layer writes the run id in the property run_id (decision log R3). The
// risk layer is off on the live server (layers.risk.enabled is false), so the
// schema skill no longer maps the ML pattern links or the risk verdict. The
// compatibility guide still does.
describe('the ML pattern links', () => {
  const guide = read(COMPAT).replace(/\s+/g, ' ')

  it('the compatibility guide names the ten ML pattern link types, FLASH_LOAN_ENVELOPE included', () => {
    for (const type of ML_PATTERN_TYPES) {
      expect(guide.includes(`\`${type}\``), `${COMPAT} does not name ${type}`).toBe(true)
    }
  })

  it('the compatibility guide names run_id as the run id property, beside kind and source_event', () => {
    expect(guide).toMatch(/`kind`, `source_event` `ml_pattern` and the run id in `run_id`/)
  })
})

// The EVM schema skill is gone (operator ruling 2026-10-06): the cypher skill
// teaches how to read the keys of a sample, so no map of labels and properties
// can go stale. Past CHANGELOG.md entries stay as history. The installer is the
// one file that still names it, in its retired-skill list, so an install from
// an earlier release deletes the old copy. The name is built from two halves,
// so that no test and no served file carries it whole.
describe('the EVM schema skill is gone', () => {
  const NAME = ['chain-insights', 'schema', 'evm'].join('-')

  it('ships no folder for it, in skills/ or in the plugin', () => {
    expect(existsSync(join(root, 'skills', NAME))).toBe(false)
    expect(existsSync(join(root, 'plugin', 'skills', NAME))).toBe(false)
  })

  it('no served file, plugin file or test links to it', () => {
    const files = [
      ...SERVED_FILES,
      ...filesUnder('plugin').filter((file) => /\.(md|json|yaml)$/.test(file)),
      'README.md',
      ...filesUnder('tests').filter((file) => /\.(ts|json)$/.test(file)),
    ]
    for (const file of files) {
      expect(read(file).includes(NAME), `${file} names ${NAME}`).toBe(false)
    }
  })

  it('the installer lists it as retired and never as a shipped skill', () => {
    const installer = read('bin/install.cjs')
    const list = (name: string): string => {
      const match = new RegExp(`const ${name} = Object\\.freeze\\(\\[([^\\]]*)\\]\\)`).exec(
        installer
      )
      expect(match, `bin/install.cjs has no ${name} list`).not.toBeNull()
      return match?.[1] ?? ''
    }
    expect(list('RETIRED_SKILL_NAMES')).toContain(`'${NAME}'`)
    // The installer ships what skills/ holds, never a retired name
    // (tests/installer.test.ts), and skills/ holds no folder for it.
    expect(publicSkillNames(join(root, 'skills'))).not.toContain(NAME)
  })
})

// One address, one transaction and one name on topology, facts and chain. The
// cypher skill teaches the kind labels, `network`, the chain `Address` lookup and
// the two names of a swap, a liquidity event and a bridge crossing.
describe('the cypher skill teaches the unified names', () => {
  const skill = read(CYPHER)

  it('names :Account and :Contract as a second label on Address, with is_contract kept', () => {
    const names = flat(sectionWith(skill, 'One name'))
    expect(names).toContain('`:Account`')
    expect(names).toContain('`:Contract`')
    expect(names).toContain('`:Contract:SmartAccount`')
    expect(names).toContain('`is_contract`')
    // A kind is a chain fact: none for an address that only received, none on facts.
    expect(names).toMatch(/only received has none/i)
    expect(names).toMatch(/Facts serves no kind/)
    // Never both kinds on one address.
    expect(names).toMatch(/Never both on one address/)
  })

  it("says network is the query's network on every node and relationship, never stored, except on :Chain", () => {
    const names = flat(sectionWith(skill, 'One name'))
    expect(names).toMatch(/`network` is a property of every node and every relationship/)
    expect(names).toMatch(/its value is the query's `network`/)
    expect(names).toMatch(/never stored, except on a `:Chain` node/)
  })

  it('lists every chain label of the pinned catalogue with its keys, and at_block', () => {
    const chain = flat(sectionWith(skill, 'Chain:'))
    for (const { label, keys } of chainCatalogue().labels) {
      expect(chain, `the USE chain section names no ${label}`).toContain(`\`${label}\``)
      for (const key of keys) expect(chain, `${label} key ${key}`).toContain(`\`${key}\``)
    }
    for (const word of ['balance', 'nonce', 'is_contract', 'delegated_to', 'code_size']) {
      expect(chain, `the Address lookup misses ${word}`).toContain(`\`a.${word}\``)
    }
    expect(chain).toContain('chain_admission.at_block_min_depth')
    expect(flat(skill)).toMatch(/epoch milliseconds on every layer, chain included/)
  })

  it('shows facts rows and topology links by their two names, a summary and an event', () => {
    const names = flat(sectionWith(skill, 'One name'))
    for (const name of ['SWAPPED', 'ADDED_LIQUIDITY', 'REMOVED_LIQUIDITY']) {
      expect(names, `the section misses the topology link ${name}`).toContain(`\`${name}\``)
    }
    for (const name of ['SWAP', 'LIQUIDITY_ADD', 'LIQUIDITY_REMOVE']) {
      expect(names, `the section misses the facts row ${name}`).toContain(`\`${name}\``)
    }
    expect(names).toMatch(/lifetime summary of a pair/i)
    expect(names).toMatch(/a facts row is one event/i)
  })

  it("names network among the facts properties as the query's network, never a mapped column", () => {
    for (const { relationship, properties } of factsColumns().relationships) {
      expect(properties, `${relationship} maps a stored network`).not.toContain('network')
    }
    expect(flat(sectionWith(skill, 'Facts'))).toMatch(/carry `network`, the query's `network`/)
  })
})
