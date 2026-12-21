import { createHash } from 'node:crypto'
import { CURRENT_PUBLISHER, FINNEY } from '../identity.js'
import { STAGING_GRAPH_MCP_ENDPOINT } from '../../config/mcp-endpoint.js'
import { FINAL_SPEND_WARNING } from '../warning.js'
import type { Policy, Position, Review } from './purchase.js'
import type { WalletAddresses } from './vault.js'

export type Approval = Readonly<{ position: Position; until: number; digest: string }>

export function termsDigest(wallet: WalletAddresses, policy: Policy, terms: object) {
  const subject = {
    purpose: 'cia-gamma-v1',
    origin: new URL(STAGING_GRAPH_MCP_ENDPOINT).origin,
    ...FINNEY,
    publisher: CURRENT_PUBLISHER,
    owner: wallet.owner,
    payer: wallet.payer,
    ledger: policy.ledger,
    source: policy.source,
    prior: policy.prior,
    transferFee: policy.transferFee,
    mintFee: policy.mintFee,
    terms,
  }
  return createHash('sha256')
    .update(JSON.stringify(subject, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)))
    .digest('hex')
}

function orderDigest(review: Review, wallet: WalletAddresses, position: Position, until: number) {
  const { policy, conversion, spend, deposit, change } = review
  return termsDigest(wallet, policy, {
    position,
    until,
    funding: policy.fund,
    mint: policy.mint,
    conversion,
    spend,
    deposit,
    change,
    price: '1.00',
    warning: FINAL_SPEND_WARNING,
  })
}

/** Only an unchanged offer can proceed after the customer approves it. */
export function approve(review: Review, wallet: WalletAddresses, now: number): Approval {
  const until = now + 120_000
  return {
    position: review.position,
    until,
    digest: orderDigest(review, wallet, review.position, until),
  }
}

export function validateApproval(
  approval: Approval,
  current: Review,
  wallet: WalletAddresses,
  now: number
) {
  const { position, until, digest } = approval
  return (
    now >= until - 120_000 &&
    now < until &&
    current.position.height >= position.height &&
    current.position.height - position.height <= 10 &&
    (current.position.height !== position.height || current.position.hash === position.hash) &&
    orderDigest(current, wallet, position, until) === digest
  )
}
