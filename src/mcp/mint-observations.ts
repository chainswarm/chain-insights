import type { Checked, issuances } from './evm-payments.js'
import { addressPayments, checkedProfile, coveredHead, profileQuery } from './payment-discovery.js'
import { displayedPayment } from './payment-evidence.js'
import { read } from './payment-graph.js'
import type { PaymentSource } from './payment-source.js'
import { exchangeRole, sharedWallet } from './trail-wallet.js'

type Mint = ReturnType<typeof issuances>[number]

// A zero-sender log does not enter the payment ledger. For an explicit
// issuance in a signed window, offer separate receipts for re-selection.
// An empty result means custody or no later debit. Undefined means unread.
export async function mintObservations(source: PaymentSource, origin: Checked, mint: Mint) {
  const { network, reader } = source
  if (!reader.receiptWindow || network !== origin.network || !(await coveredHead(source, origin)))
    return
  const address = mint.recipient
  const profile = checkedProfile(
    address,
    (await read(reader, [{ id: 'profile', query: profileQuery(address) }], network)).get('profile')
  )
  if (!profile || profile.disputed) return
  if (sharedWallet(profile) || exchangeRole(profile)) return []
  const payments = await addressPayments(source, address, 'out')
  if (!payments) return
  const rows = []
  let precision: number | undefined
  for (const p of payments) {
    // A missing native call cannot change the order of validated ERC-20 logs.
    if (p.ambiguous && p.ambiguityScope !== 'native-only') return
    if (p.kind !== 'erc20' || p.asset.contract !== mint.asset_contract) continue
    if (p.asset.rawUnits || !p.version || p.position === undefined) return
    if (p.block < origin.block) {
      if (p.time > origin.time || p.key[1] === origin.tx) return
      continue
    }
    if (p.block === origin.block) {
      if (
        p.version !== origin.version ||
        p.time !== origin.time ||
        (p.position === origin.position) !== (p.key[1] === origin.tx) ||
        (p.position < origin.position && p.key[2] >= mint.log_index) ||
        (p.position > origin.position && p.key[2] <= mint.log_index) ||
        p.key[2] === mint.log_index
      )
        return
      if (p.key[2] < mint.log_index) continue
    } else if (p.time < origin.time || p.key[1] === origin.tx) return
    precision ??= p.asset.decimals
    if (precision !== p.asset.decimals) return
    rows.push(displayedPayment('choice', p, p.block, p.time))
  }
  return rows
}
