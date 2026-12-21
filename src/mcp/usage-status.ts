export type UsageStatusResult = {
  schema: 'chain-insights.result.v1'
  tool: 'account_usage_status'
  facts: {
    usage: {
      mode: 'primitive_graph_backend'
      quota_enforced: false
      usage_status_tool: 'unavailable'
    }
    backend: {
      endpoint: string
      reason: string
    }
  }
  hint: string
}

export function primitiveBackendUsageStatus(endpoint: string): UsageStatusResult {
  return {
    schema: 'chain-insights.result.v1',
    tool: 'account_usage_status',
    facts: {
      usage: {
        mode: 'primitive_graph_backend',
        quota_enforced: false,
        usage_status_tool: 'unavailable',
      },
      backend: {
        endpoint,
        reason: 'The graph backend exposes primitive graph tools but no usage_status quota tool.',
      },
    },
    hint: 'This backend does not expose Chain Insights quota telemetry; calls against it are treated as unmetered by Chain Insights.',
  }
}

export function usageStatusText(result: UsageStatusResult): string {
  return JSON.stringify(result, null, 2)
}

export function isMissingUsageStatusToolError(err: unknown): boolean {
  const message = String((err as Error).message ?? err).toLowerCase()
  return (
    message.includes('unknown tool') ||
    message.includes('tool not found') ||
    message.includes('method not found') ||
    message.includes('usage_status')
  )
}

export type FreeLimit = 'units' | 'calls' | 'slots'

export function freeLimit(value: unknown): FreeLimit | undefined {
  return value === 'units' || value === 'calls' || value === 'slots' ? value : undefined
}

export function globalLimitText(limit: FreeLimit, until?: unknown): string {
  const reset =
    typeof until === 'string' && Number.isFinite(Date.parse(until)) ? resetAtText(until) : undefined
  const reason = {
    units: `The shared daily pool resets at ${reset ?? 'midnight UTC'}.`,
    calls: `The shared request limit was reached. Retry ${reset ? 'at ' + reset : 'in a minute'}.`,
    slots: 'All free query slots are busy. Retry when a query finishes.',
  }
  return `Free use is full right now. ${reason[limit]} Pay as you go is available.`
}

/** A shared limit can block a call even when the caller has units left. */
export function freeTierSpentText(usage: unknown): string | undefined {
  if (typeof usage !== 'object' || usage === null) return undefined
  const u = usage as Record<string, unknown>
  if (u['access_mode'] !== 'public_free') return undefined
  // The address's total can be spent while the caller's own count has units left.
  const freeTier = freeTierOf(u)
  const limitReached = freeLimit(freeTier?.['global_full'])
  if (limitReached)
    return globalLimitText(limitReached, limitReached === 'units' ? u['reset_at'] : undefined)
  const addressSpent = freeTier?.['spent'] === 'ip'
  const remaining = Number(u['remaining_units'])
  if (!addressSpent && (!Number.isFinite(remaining) || remaining > 0)) return undefined
  const limit = Number(addressSpent ? freeTier?.['ip_units_limit'] : u['daily_units_limit'])
  const used = addressSpent
    ? limit - Number(freeTier?.['ip_units_remaining'])
    : Number(u['daily_units_used'])
  const units =
    Number.isFinite(used) && Number.isFinite(limit)
      ? `${used.toLocaleString('en-US')} of ${limit.toLocaleString('en-US')} free units`
      : 'every free unit'
  const resetAt = typeof u['reset_at'] === 'string' ? u['reset_at'] : undefined
  const reset = resetAt ? resetAtText(resetAt) : 'midnight UTC'
  const who = addressSpent
    ? 'this network address (all users behind it together)'
    : freeTier && freeTier['counted_on'] !== 'ip'
      ? 'this installation'
      : u['identifier_kind'] === 'ip'
        ? 'this network address'
        : 'this caller'
  return (
    `The free tier for today is used up: ${who} spent ${units}, and the quota resets at ${reset}. ` +
    'Until then every graph call is paid per call.'
  )
}

function freeTierOf(usage: Record<string, unknown>): Record<string, unknown> | undefined {
  const freeTier = usage['free_tier']
  return typeof freeTier === 'object' && freeTier !== null
    ? (freeTier as Record<string, unknown>)
    : undefined
}

/**
 * One line about the free allowance of this installation, from the
 * `free_tier` object of a `usage_status` answer: what is left for the
 * installation, what is left for the network address, and the shared pool.
 * Undefined when the server sends no `free_tier`.
 */
export function freeTierStatusLine(usage: unknown): string | undefined {
  if (typeof usage !== 'object' || usage === null) return undefined
  const freeTier = freeTierOf(usage as Record<string, unknown>)
  if (!freeTier) return undefined
  const n = (key: string) => {
    const value = freeTier[key]
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? value.toLocaleString('en-US')
      : undefined
  }
  const own =
    freeTier['counted_on'] === 'ip' ? 'this network address without a key' : 'this installation'
  const counts: string[] = []
  const keyRemaining = n('key_units_remaining')
  const keyLimit = n('key_units_limit')
  const ipRemaining = n('ip_units_remaining')
  const ipLimit = n('ip_units_limit')
  const pool = n('global_units_remaining')
  if (keyRemaining && keyLimit) counts.push(`${keyRemaining} of ${keyLimit} units left for ${own}`)
  if (ipRemaining && ipLimit) counts.push(`${ipRemaining} of ${ipLimit} left for this network address`)
  if (pool) counts.push(`${pool} units left in the shared pool`)
  const limit = freeLimit(freeTier['global_full'])
  const line = counts.length ? `Free tier: ${counts.join(', ')}.` : undefined
  if (!limit) return line
  return [
    line,
    globalLimitText(
      limit,
      limit === 'units' ? (usage as Record<string, unknown>)['reset_at'] : undefined
    ),
    'Check your USDC allowance on Base with \`cia wallet approval\`.',
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * A `usage_status` result with the free-tier line as its hint, when the
 * server sent a `free_tier` object and no hint of its own.
 */
export function withFreeTierHint<T extends Record<string, unknown>>(result: T): T {
  const facts = result['facts']
  const usage =
    typeof facts === 'object' && facts !== null
      ? (facts as Record<string, unknown>)['usage']
      : undefined
  const line = freeTierStatusLine(usage)
  return line && (result['hint'] === null || result['hint'] === undefined)
    ? { ...result, hint: line }
    : result
}

function resetAtText(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`
}
