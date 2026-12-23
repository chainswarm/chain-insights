import { loadConfig } from '../../config/index.js'
import { screen } from '../../lib/screen.js'
import { GammaError, isWalletEndpoint } from '../identity.js'
import { dollars, isRateLimited, nano, rateLimitedText, screenCredit, usableUsd, type Credit } from '../service.js'
import { readCredit, TEXT, type CreditRead } from '../session.js'
import { activate, openBackup, readRecord, requireWallet, saveBackup, withWalletChange, withWalletLock } from './files.js'
import { askRecovery, confirmBackup, requireOwnTerminal } from './prompt.js'
import { backupMaterial, protectDevice, recoveryLabel, savedCode, unlockLocal } from './keychain.js'
import { creditWaiting, exactAmount, gamma, parseUsd, tao, usdOfNano, type OrderRecord } from './plan.js'
import { joinAfterRead, readCreditAndJoin } from './join-shell.js'
import type { WalletEnvelope } from './vault.js'

function recoveryInstructions(wallet: WalletEnvelope, file: string) {
  console.log(
    [
      '',
      'Back up your Bittensor wallet',
      '',
      screen.row('File', file),
      screen.row('Code', recoveryLabel(wallet) + ' in your system password manager'),
      '',
      'Copy the file somewhere safe. Save the recovery code from your',
      'system password manager separately. You need both on a new device.',
      'Keep both private.',
      '',
    ].join('\n')
  )
}

export async function backup(out: string) {
  requireOwnTerminal()
  const native = await requireWallet()
  // A wallet of this release keeps both keys in wallet.json; only earlier files export.
  if (native.version === 2)
    throw new GammaError('This wallet keeps its keys in ~/.chain-insights/wallet.json. See them with `cia wallet backup`.')
  const { wallet, code } = await backupMaterial(native)
  await saveBackup(wallet, out, code)
  console.log('Encrypted backup verified.')
  recoveryInstructions(wallet, out)
}

export async function restore(from: string) {
  requireOwnTerminal()
  return withWalletChange('changed', async () => {
    const original = await openBackup(from)
    const known = await savedCode(original)
    let local
    if (known === null) {
      local = await protectDevice({ wallet: original, password: await askRecovery() })
    } else {
      // A previous setup may have stopped before backup confirmation.
      recoveryInstructions(original, from)
      await confirmBackup()
      local = { wallet: original, code: known }
    }
    await activate(local.wallet, local.code)
    console.log(
      ['Wallet restored', screen.row('Bittensor', local.wallet.owner.address), 'Keep the original backup.', 'Next: cia credits status'].join('\n')
    )
  })
}

export async function purchase(options: { usd: string }) {
  const cents = parseUsd(options.usd)
  const wallet = await requireWallet()
  const { graphMcpEndpoint: endpoint } = await loadConfig()
  const { buyCredit } = await import('./buy.js')
  const result = await buyCredit({ endpoint, wallet, passphrase: await unlockLocal(wallet) }, cents)
  if (result.kind === 'earlier') {
    console.log(
      [result.text, 'Nothing new was sent. Check your credit with `cia credits status`. To buy more, run `cia credits buy` again.'].join('\n')
    )
    return
  }
  if (result.kind === 'waiting') {
    console.log('Payment finalized. The credit appears within a few minutes. Check it with `cia credits status`.')
    return
  }
  console.log(
    [
      'Payment finalized. Prepaid credit is now used for graph queries on this device.',
      screen.row('Available', dollars(usableUsd(result.credit))),
      'Next: cia workflows',
    ].join('\n')
  )
}

type Funds = { tao: bigint; loose: bigint; deposit: bigint; height: number; hash: string; total: bigint }

/** Paid on chain, not credited by the service yet, nano; `unknown` when the credit is unreadable. */
function waitingFor(funds: Funds, read: CreditRead) {
  return creditWaiting(
    funds.total,
    read.kind === 'credit'
      ? { kind: 'credited', credited: nano(read.credit.credited_usd) }
      : read.code === 'no_payment_yet'
        ? { kind: 'none' }
        : { kind: 'unknown' }
  )
}

const waitingRow = (waiting: bigint) =>
  screen.row('Waiting', usdOfNano(waiting) + ' paid, not credited yet. This usually takes under a minute.')

/** The credit rows of `cia credits status`: one credit, every row the sum over all accounts. Waiting is this wallet's own. */
export function creditText(read: CreditRead, waiting: bigint | 'unknown'): string[] {
  if (typeof waiting === 'bigint' && waiting > 0n && read.kind !== 'credit')
    return [screen.row('Available', '$0.00'), waitingRow(waiting)]
  if (read.kind === 'credit') {
    const c: Credit = read.credit
    const shown = screenCredit(c)
    return [
      screen.row('Available', dollars(shown.remaining_usd)),
      screen.row('Used', dollars(shown.used_usd)),
      screen.row('Held', dollars(shown.held_usd)),
      screen.row('Credited', dollars(shown.credited_usd)),
      ...(c.pending_gamma === null
        ? [screen.row('Pending', 'Unavailable')]
        : c.pending_gamma !== '0.00'
          ? [screen.row('Pending', c.pending_gamma + ' Gamma')]
          : []),
      ...(typeof waiting === 'bigint' && waiting > 0n ? [waitingRow(waiting)] : []),
      screen.row('Payments', read.prepaid ? 'prepaid credit on this device' : 'other methods on this device; use credit with `cia credits on`'),
    ]
  }
  if (read.code === 'no_payment_yet') return [screen.row('Available', '$0.00, no payment yet')]
  if (isRateLimited(read)) return [rateLimitedText(read.retryAfter)]
  if (read.code === 'closed' || read.status === 404 || read.status === 503)
    return ['Prepaid credit is closed now. Your credit is kept.']
  return [screen.row('Credit', 'Unavailable. Chain Insights did not accept the sign-in of this wallet.')]
}

function paymentText(record: OrderRecord | null) {
  if (!record) return screen.row('Payment', 'nothing pending')
  return screen.row('Payment', 'sent at block ' + record.height + ', not final yet. Do not pay again.')
}

function nextLine(record: OrderRecord | null, waiting: bigint | 'unknown', stuck: boolean, read: CreditRead) {
  if (record) return 'Next: cia credits status'
  // Prepaid credit is selected but the sign-in is refused: queries cannot run until the customer leaves it.
  if (stuck) return 'Next: cia credits off'
  // A payment waiting for its credit: use it, never buy again.
  if (waiting !== 'unknown' && waiting > 0n) return 'Next: cia credits on'
  // Credit of the Base key is left: no advice to buy.
  if (read.kind === 'credit' && read.credit.shared && nano(usableUsd(read.credit)) > 0n)
    return read.prepaid ? 'Next: cia workflows' : 'Next: cia credits on'
  return 'Next: cia credits buy --usd 1'
}

/** Never changes the payment method. Resolves a finished or cleared payment record. */
export async function creditStatus(json = false) {
  const wallet = await requireWallet()
  const { graphMcpEndpoint: endpoint } = await loadConfig()
  if (!isWalletEndpoint(endpoint)) throw new GammaError(TEXT.endpoint)
  const passphrase = await unlockLocal(wallet)
  const addresses = { owner: wallet.owner.address, payer: wallet.payer.address }
  const { resolveRecord } = await import('./buy.js')
  const { readFunds, seen, withFinney } = await import('./chain.js')
  const [funds, first] = await Promise.all([
    withWalletLock(() =>
      withFinney(async (api): Promise<Funds & { record: OrderRecord | null; earlier: string | null; outcome: string | null }> => {
        const earlier = await resolveRecord({ seen: (record) => seen(api, record, addresses) }, addresses.owner)
        // The one reader of Bittensor funds, as every balance screen.
        const funds = await readFunds(api, addresses)
        return {
          ...funds,
          record: earlier?.outcome === 'unknown' ? earlier.record : await readRecord(addresses.owner),
          // The pending record is shown on the Payment row; every other outcome gets its line.
          earlier: earlier && earlier.outcome !== 'unknown' ? earlier.text : null,
          outcome: earlier && earlier.outcome !== 'unknown' ? earlier.outcome : null,
        }
      })
    ),
    readCredit(endpoint, wallet, passphrase),
  ])
  // The join runs after the wallet lock is free again: its record is written under that lock.
  const ctx = { endpoint, wallet, passphrase }
  const read = (await joinAfterRead(ctx, first)) ? await readCredit(endpoint, wallet, passphrase).catch(() => first) : first
  const waiting = waitingFor(funds, read)
  const { readSelection } = await import('../storage.js')
  const refused =
    read.kind === 'refused' &&
    read.code !== 'no_payment_yet' &&
    read.code !== 'closed' &&
    read.status !== 404 &&
    read.status !== 503 &&
    !isRateLimited(read)
  const stuck = refused && (await readSelection().catch(() => null))?.kind === 'prepaid'
  if (json) {
    console.log(
      JSON.stringify(
        {
          wallet_address: addresses.owner,
          tao: exactAmount(funds.tao),
          gamma: exactAmount(funds.loose + funds.deposit),
          gamma_deposit: exactAmount(funds.deposit),
          finalized_height: funds.height,
          finalized_hash: funds.hash,
          payment_pending: funds.record !== null,
          waiting_usd: waiting === 'unknown' ? null : waiting > 0n ? usdOfNano(waiting).slice(1) : '0.00',
          earlier_payment: funds.outcome,
          credit:
            read.kind === 'credit'
              ? {
                  remaining_usd: read.credit.remaining_usd,
                  used_usd: read.credit.used_usd,
                  held_usd: read.credit.held_usd,
                  credited_usd: read.credit.credited_usd,
                  pending_gamma: read.credit.pending_gamma,
                  withdrawable: false,
                  usable_usd: usableUsd(read.credit),
                }
              : null,
          credit_status: read.kind === 'credit' ? 'active' : (read.code ?? 'refused_' + read.status),
          prepaid_selected: read.kind === 'credit' && read.prepaid,
        },
        null,
        2
      )
    )
    return
  }
  console.log(
    [
      screen.title('Prepaid query credit'),
      '',
      ...creditText(read, waiting),
      '',
      screen.row('Wallet', addresses.owner),
      screen.row('TAO', tao(funds.tao)),
      screen.row('Gamma', gamma(funds.loose + funds.deposit)),
      paymentText(funds.record),
      ...(funds.earlier ? [funds.earlier] : []),
      '',
      nextLine(funds.record, waiting, stuck, read),
    ].join('\n')
  )
}

/** `cia credits on`: sign in and select prepaid credit when the reply shows credit above 0. */
export async function useCredit() {
  const wallet = await requireWallet()
  const { graphMcpEndpoint: endpoint } = await loadConfig()
  if (!isWalletEndpoint(endpoint)) throw new GammaError(TEXT.endpoint)
  const passphrase = await unlockLocal(wallet)
  const read = await readCreditAndJoin({ endpoint, wallet, passphrase }, true)
  if (read.kind === 'credit' && read.prepaid) {
    console.log(
      ['Prepaid credit is now used for graph queries on this device.', screen.row('Available', dollars(usableUsd(read.credit))), 'Next: cia workflows'].join('\n')
    )
    return
  }
  if (read.kind === 'credit') throw new GammaError('This wallet has no prepaid credit left. Buy it with `cia credits buy --usd <amount>`.')
  if (isRateLimited(read)) throw new GammaError(rateLimitedText(read.retryAfter))
  if (read.code === 'no_payment_yet')
    throw new GammaError('This wallet has no prepaid credit yet. Buy it with `cia credits buy --usd <amount>`.')
  if (read.code === 'closed' || read.status === 404 || read.status === 503) throw new GammaError(TEXT.closed)
  throw new GammaError(TEXT.refused)
}
