import { z } from 'zod'
import { isSs58Key } from '../mcp/network-address.js'
import { readJson } from './http.js'
import { CURRENT_PUBLISHER, FINNEY, GammaError, type GammaSession } from './identity.js'
import { readGammaAccess } from './session.js'
import { FINAL_SPEND_WARNING } from './warning.js'

// A decimal string represents an exact number of billionths. Never round a balance.
const amount = z.string().regex(/^(0|[1-9]\d{0,28})\.\d{2,9}$/)
const address = z.string().refine((value) => isSs58Key(value, 42))
const balanceSchema = z.object({
  network_genesis: z.literal(FINNEY.network_genesis),
  netuid: z.literal(FINNEY.netuid),
  registration: z.literal(FINNEY.registration),
  hotkey: address,
  publisher: address,
  current_publisher: z.literal(CURRENT_PUBLISHER),
  deposit_gamma: amount.nullable(),
  pending_gamma: amount.nullable(),
  credited_usd: amount,
  held_usd: amount,
  used_usd: amount,
  remaining_usd: amount,
  finalized_height: z.int().positive(),
  finalized_hash: z.string().regex(/^0x(?!0{64}$)[a-f0-9]{64}$/),
  withdrawable: z.literal(false),
  queries_enabled: z.boolean(),
  accepting_payments: z.boolean(),
})

export function billionths(value: string) {
  const [whole, fraction] = value.split('.')
  return BigInt(whole + fraction!.padEnd(9, '0'))
}

const pricing = z.object({
  gamma_usd: z.literal('1.00'),
  units_per_cent: z.literal(100),
  window_seconds: z.literal(60),
  withdrawable: z.literal(false),
  warning: z.literal(FINAL_SPEND_WARNING),
  accepting_payments: z.literal(true),
})

function publishedTerms(session: GammaSession, directory: unknown, prices: unknown) {
  const { origin, publisher, netuid, network_genesis } = session
  const listing = z
    .object({
      version: z.literal(1),
      pilot: z.literal(true),
      name: z.literal('Chain Insights Graph'),
      description: z
        .string()
        .startsWith('Private pilot. Only the approved paying hotkey can use query credit. ')
        .includes(FINAL_SPEND_WARNING),
      network_genesis: z.literal(network_genesis),
      publishers: z.tuple([
        z.strictObject({ netuid: z.literal(netuid), hotkey: z.literal(publisher) }),
      ]),
      services: z.tuple([
        z.strictObject({ type: z.literal('mcp'), endpoint: z.literal(origin + '/mcp') }),
      ]),
      pricing: z.literal(origin + '/pricing.json'),
      payments: z
        .array(
          z.discriminatedUnion('type', [
            z.strictObject({
              type: z.literal('gamma'),
              balance: z.literal(origin + '/gamma/balance'),
            }),
            z.strictObject({ type: z.literal('x402') }),
          ])
        )
        .length(2),
      accepting_payments: z.literal(true),
    })
    .safeParse(directory)
  return (
    listing.success &&
    new Set(listing.data.payments.map((x) => x.type)).size === 2 &&
    pricing.safeParse(prices).success
  )
}

export function balanceReport(
  session: GammaSession,
  raw: unknown,
  directory: unknown,
  prices: unknown
) {
  const result = balanceSchema.safeParse(raw)
  if (!result.success)
    throw new GammaError('Cannot verify this Gamma balance. Check the service before spending.')
  const b = result.data
  if (
    b.publisher !== session.publisher ||
    b.hotkey !== session.hotkey ||
    b.network_genesis !== session.network_genesis ||
    b.netuid !== session.netuid ||
    b.registration !== session.registration ||
    billionths(b.credited_usd) !==
      billionths(b.used_usd) + billionths(b.held_usd) + billionths(b.remaining_usd)
  ) {
    throw new GammaError('This balance does not match your Gamma account or its recorded charges.')
  }
  const current = b.publisher === b.current_publisher
  const eligible =
    current &&
    b.accepting_payments &&
    b.queries_enabled &&
    b.deposit_gamma !== null &&
    b.pending_gamma !== null &&
    b.pending_gamma === '0.00' &&
    publishedTerms(session, directory, prices)
  return {
    service: session.origin,
    ...b,
    ...(session.method === 'wallet-v1' ? { local: true as const } : {}),
    payment: eligible
      ? {
          warning: FINAL_SPEND_WARNING,
          instructions:
            session.method === 'wallet-v1'
              ? 'Run cia credits buy --gamma 1 to spend 1 Gamma for $1.00 of query credit. Only you can approve a purchase.'
              : `Verify the publisher and price at ${session.origin}/services.json and ${session.origin}/pricing.json. In your wallet, spend from the paying hotkey to the publisher shown above on Finney subnet 134. Each finalized spend of 1 Gamma adds $1.00 of query credit. Minting alone adds no credit.`,
        }
      : null,
  }
}

/** The service checks the local signer. Customers only fund their wallet. */
export function publicBalance(report: ReturnType<typeof balanceReport>) {
  if (!report.local) return report
  const { local: _local, hotkey: _hotkey, ...summary } = report
  return summary
}

export function formatBalance(b: ReturnType<typeof balanceReport>) {
  const gamma = (value: string | null) => (value === null ? 'Unavailable' : value + ' Gamma')
  const previous = b.publisher !== b.current_publisher
  const lines = [
    `Chain Insights · ${b.service} · Finney subnet ${b.netuid}`,
    ...(b.local ? [] : ['Paying hotkey       ' + b.hotkey]),
    ...(previous || !b.local
      ? [(previous ? 'Previous publisher  ' : 'Publisher           ') + b.publisher]
      : []),
    `Finalized block     ${b.finalized_height} (${b.finalized_hash})`,
    '',
    'Unspent deposit     ' + gamma(b.deposit_gamma),
    'Pending credit      ' + gamma(b.pending_gamma),
    '',
    'Credited            $' + b.credited_usd,
    'Used                $' + b.used_usd,
    'Held for queries    $' + b.held_usd,
    'Available           $' + b.remaining_usd,
  ]
  if (!b.queries_enabled) lines.push('Gamma queries are paused for this account.')
  if (b.payment) lines.push('', b.payment.warning, b.payment.instructions)
  else
    lines.push(
      '',
      'Do not send Gamma to this account now. Existing service credit cannot be withdrawn.'
    )
  return lines.join('\n')
}

export async function gammaBalance(endpoint: string) {
  const access = await readGammaAccess(endpoint)
  if (access.kind === 'blocked') throw new GammaError(access.message)
  if (access.kind === 'unselected')
    throw new GammaError('Run cia login --gamma to check your balance.')
  const { session } = access
  // Only the private balance call may carry the bearer token. Discovery is optional for reads.
  const [account, directory, prices] = await Promise.all([
    readJson(session.origin + '/gamma/balance', {}, access.fetch),
    readJson(session.origin + '/services.json').catch(() => null),
    readJson(session.origin + '/pricing.json').catch(() => null),
  ])
  return balanceReport(session, account, directory, prices)
}
