// `cia mcp call tool key=value` yields strings. A key listed here is coerced
// to a number; anything else stays a string and is rejected by the tool's
// numeric zod schema. Every tunable search bound must therefore appear here,
// or passing it from the CLI fails with a confusing type error.
const NUMERIC_ARG_KEYS = new Set([
  'budget_units',
  'event_index',
  'edge_index',
  'in_offset',
  'out_offset',
  'limit',
  'skip',
  'per_query_timeout_seconds',
  'incident_timestamp',
  'end_timestamp',
  'hours',
  'max_hops',
  'per_address_limit',
  'row_limit',
])

function parseMcpArgValue(key: string, value: string): unknown {
  const trimmed = value.trim()
  if (!trimmed) return value

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return JSON.parse(trimmed) as unknown
  }

  if (NUMERIC_ARG_KEYS.has(key) && /^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return Number(trimmed)
  }

  return value
}

export function parseMcpCallArgs(rawArgs: string[]): Record<string, unknown> {
  const args: Record<string, unknown> = {}
  for (const pair of rawArgs) {
    const eqIdx = pair.indexOf('=')
    if (eqIdx === -1) {
      throw new Error(`Invalid arg format: ${pair} (expected key=value)`)
    }
    const key = pair.slice(0, eqIdx)
    args[key] = parseMcpArgValue(key, pair.slice(eqIdx + 1))
  }
  return args
}

/**
 * The arguments `cia mcp call meta_evm_dex_lookup` hands the lookup: network, name
 * and address as typed, pools as a boolean when given. The CLI builds this call
 * itself, so every argument the tool admits must be carried here; 0.71.3
 * admitted `address` at the gate and dropped it here.
 */
export function metaDexLookupArgs(args: Record<string, unknown>): {
  network: unknown
  name?: unknown
  address?: unknown
  pools?: boolean
} {
  const pools = args['pools'] === undefined ? undefined : String(args['pools']).toLowerCase() !== 'false'
  return {
    network: args['network'],
    ...(args['name'] === undefined ? {} : { name: args['name'] }),
    ...(args['address'] === undefined ? {} : { address: args['address'] }),
    ...(pools === undefined ? {} : { pools }),
  }
}

/**
 * The arguments `cia mcp call meta_evm_token_lookup` hands the lookup: network,
 * symbol and offset as typed. A symbol that looks like a number (a ticker such
 * as 42) stays text, because the tool reads the ticker as the user wrote it.
 */
export function metaTokenLookupArgs(args: Record<string, unknown>): {
  network: unknown
  symbol?: unknown
  offset?: unknown
} {
  const symbol = args['symbol']
  return {
    network: args['network'],
    ...(symbol === undefined ? {} : { symbol: typeof symbol === 'number' ? String(symbol) : symbol }),
    ...(args['offset'] === undefined ? {} : { offset: args['offset'] }),
  }
}

/**
 * The arguments `cia mcp call trade_bittensor_wallet_trades` hands the tool. Its
 * `subnet` is a number, so a digits-only value becomes one; any other value goes
 * to the tool as typed and is refused there. `subnet` stays out of
 * NUMERIC_ARG_KEYS: trade_bittensor_subnet_activity reads `subnet` as text.
 */
export function walletTradesArgs(args: Record<string, unknown>): Record<string, unknown> {
  const subnet = args['subnet']
  return typeof subnet === 'string' && /^\d+$/.test(subnet.trim()) ? { ...args, subnet: Number(subnet.trim()) } : args
}
