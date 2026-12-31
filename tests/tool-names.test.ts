import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ACCOUNT_TOOL_PREFIX,
  RENAMED_TOOLS,
  TOOL_TYPES,
  isAccountTool,
  renamedTo,
  toolChainFamily,
} from '../src/mcp/tool-names.js'
import {
  assertPublicMcpToolName,
  formatMcpCallError,
  isHiddenRemoteToolName,
  unknownMcpToolMessage,
  visibleRemoteTools,
} from '../src/mcp/tool-visibility.js'

const renamed = Object.entries(RENAMED_TOOLS)
const ACCOUNT_TOOL_NAMES = [
  'account_subscription_status',
  'account_subscription_topup',
  'account_usage_status',
  'account_wallet_balance',
  'account_wallet_topup',
]

describe('tool names follow <type>_<chain family>_<what>', () => {
  it('renames tools to names that start with their type', () => {
    expect(renamedTo('aml_evidence')).toBe('aml_money_trail')
    for (const [old, now] of renamed) {
      expect(TOOL_TYPES, now).toContain(now.split('_')[0])
      expect(RENAMED_TOOLS, now).not.toHaveProperty(now)
      expect(old).not.toBe(now)
    }
  })

  it('every tool this tree serves starts with a type word, and no old name is served', async () => {
    const { readTree } = await import('../src/eval-coverage/tree.js')
    const parts = await readTree(join(import.meta.dirname, '..'))
    for (const tool of parts.tools) expect(TOOL_TYPES, tool).toContain(tool.split('_')[0])
    expect(parts.tools.length).toBeGreaterThan(0)
    // A family word sits right after the type, with a what behind it, and nowhere else.
    for (const tool of parts.tools) {
      const words = tool.split('_')
      const at = words.findIndex((word) => word === 'evm' || word === 'bittensor')
      if (at === -1) continue
      expect(at, tool).toBe(1)
      expect(words.length, tool).toBeGreaterThan(2)
      expect(words.slice(2), tool).not.toContain('evm')
      expect(words.slice(2), tool).not.toContain('bittensor')
    }
    for (const [old, now] of renamed) {
      expect(parts.tools, old).not.toContain(old)
      expect(parts.tools, now).toContain(now)
    }
  })
})

describe('the chain family of a tool is read from its name', () => {
  it.each([
    ['meta_evm_dex_lookup', 'EVM'],
    ['trade_bittensor_subnet_activity', 'Bittensor'],
    ['aml_transaction_risk', 'all'],
    ['meta_exchange_lookup', 'all'],
    ['account_wallet_balance', 'all'],
    ['graph_query', 'all'],
  ])('%s is %s', (name, family) => {
    expect(toolChainFamily(name)).toBe(family)
  })
})

describe('an old name is an unknown tool that names its new name', () => {
  it.each(renamed)('%s answers "renamed to %s"', (old, now) => {
    expect(renamedTo(old)).toBe(now)
    expect(unknownMcpToolMessage(old)).toContain(`renamed to \`${now}\``)
    expect(() => assertPublicMcpToolName(old)).toThrow(`renamed to \`${now}\``)
    expect(formatMcpCallError(old, new Error(`Unknown tool: ${old}`))).toContain(`renamed to \`${now}\``)
  })

  it('an old name is never passed through, even when the graph endpoint lists it', () => {
    for (const [old, now] of renamed) {
      expect(isHiddenRemoteToolName(old), old).toBe(true)
      expect(isHiddenRemoteToolName(now), now).toBe(false)
      expect(() => assertPublicMcpToolName(now)).not.toThrow()
    }
    const listed = [...Object.keys(RENAMED_TOOLS), 'graph_query'].map((name) => ({ name }))
    expect(visibleRemoteTools(listed).map((tool) => tool.name)).toEqual(['graph_query'])
  })

  it('the changelog prints the same old to new table, and nothing more', () => {
    const changelog = readFileSync(join(import.meta.dirname, '..', 'CHANGELOG.md'), 'utf8')
    const rows = [...changelog.matchAll(/^ {2}\| `([a-z_]+)` +\| `([a-z_]+)` +\|$/gm)].map((row) => [row[1], row[2]])
    expect(Object.fromEntries(rows)).toEqual(RENAMED_TOOLS)
    expect(rows).toHaveLength(renamed.length)
  })

  it('a name that was never renamed keeps the plain unknown-tool message', () => {
    expect(renamedTo('graph_query')).toBeUndefined()
    expect(unknownMcpToolMessage('no_such_tool')).not.toContain('renamed')
  })
})

describe('the account and money tools are known by the account_ prefix', () => {
  it('the prefix finds exactly the five account tools this tree serves', async () => {
    const { readTree } = await import('../src/eval-coverage/tree.js')
    const parts = await readTree(join(import.meta.dirname, '..'))
    expect(ACCOUNT_TOOL_PREFIX).toBe('account_')
    expect(parts.tools.filter(isAccountTool).sort()).toEqual(ACCOUNT_TOOL_NAMES)
  })

  it('the eval coverage leaves out every account_ tool and only those', async () => {
    const { readTree } = await import('../src/eval-coverage/tree.js')
    const { buildInventory } = await import('../src/eval-coverage/count.js')
    const parts = await readTree(join(import.meta.dirname, '..'))
    const inventory = buildInventory({ ...parts, tools: [...parts.tools, 'account_new_door'] })
    expect(inventory.account_tools_left_out).toEqual([...ACCOUNT_TOOL_NAMES, 'account_new_door'].sort())
    expect(inventory.tools.filter(isAccountTool)).toEqual([])
    expect(inventory.tools).toEqual(parts.tools.filter((tool) => !isAccountTool(tool)).sort())
  })
})
