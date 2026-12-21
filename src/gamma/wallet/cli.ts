import { loadConfig } from '../../config/index.js'
import { screen } from '../../lib/screen.js'
import { gammaTopupInfo, topupInfo } from '../../wallet/balance.js'
import { showReceive } from '../../wallet/receive.js'
import { GammaError, isWalletEndpoint } from '../identity.js'
import { dollars, type Credit } from '../service.js'
import { readCredit, TEXT, type CreditRead } from '../session.js'
import { activate, openBackup, readRecord, requireWallet, saveBackup, withWalletChange, withWalletLock } from './files.js'
import { askRecovery, confirmBackup, requireTerminal } from './prompt.js'
import { backupMaterial, protectDevice, recoveryLabel, savedCode, unlockLocal } from './keychain.js'
import { EARLIER_TEXT, gamma, parseUsd, tao, type OrderRecord } from './plan.js'
import type { WalletEnvelope } from './vault.js'

export async function nativeAddress() {
  console.log((await requireWallet()).owner.address)
}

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
  requireTerminal()
  const { wallet, code } = await backupMaterial(await requireWallet())
  await saveBackup(wallet, out, code)
  console.log('Encrypted backup verified.')
  recoveryInstructions(wallet, out)
}

export async function restore(from: string) {
  requireTerminal()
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

// The top-up rails are rebuilt separately. These keep the address display working meanwhile.
export async function topup(json = false, openBrowser = true) {
  const address = (await requireWallet()).owner.address
  if (json) {
    console.log(JSON.stringify(topupInfo(address), null, 2))
    return
  }
  const balance = openBrowser
    ? await import('./chain.js')
        .then(({ readTao }) => readTao(address))
        .then((rao) => tao(rao).replace(/ TAO$/, ''))
        .catch(() => null)
    : null
  await showReceive({ asset: 'TAO', address, balance }, openBrowser)
}

export async function gammaTopup(json = false, openBrowser = true) {
  const data = await requireWallet()
  if (json) {
    console.log(JSON.stringify(gammaTopupInfo({ owner: data.owner.address, payer: data.payer.address }), null, 2))
    return
  }
  // TAO and Gamma live on the same Bittensor address: the owner key.
  await topup(false, openBrowser)
}

export async function purchase(options: { usd: string }) {
  const cents = parseUsd(options.usd)
  const wallet = await requireWallet()
  const { graphMcpEndpoint: endpoint } = await loadConfig()
  const { buyCredit } = await import('./buy.js')
  const credit = await buyCredit({ endpoint, wallet, passphrase: await unlockLocal(wallet) }, cents)
  if (!credit) {
    console.log('Payment finalized. The credit appears within a few minutes. Check it with `cia credits status`.')
    return
  }
  console.log(
    [
      'Payment finalized. Prepaid credit is now used for graph queries on this device.',
      screen.row('Available', dollars(credit.remaining_usd)),
      'Next: cia workflows',
    ].join('\n')
  )
}

type Funds = { tao: bigint; loose: bigint; deposit: bigint; height: number; hash: string }

function creditText(read: CreditRead): string[] {
  if (read.kind === 'credit') {
    const c: Credit = read.credit
    return [
      screen.row('Available', dollars(c.remaining_usd)),
      screen.row('Used', dollars(c.used_usd)),
      screen.row('Held', dollars(c.held_usd)),
      screen.row('Credited', dollars(c.credited_usd)),
      ...(c.pending_gamma === null
        ? [screen.row('Pending', 'Unavailable')]
        : c.pending_gamma !== '0.00'
          ? [screen.row('Pending', c.pending_gamma + ' Gamma')]
          : []),
      screen.row('Payments', read.prepaid ? 'prepaid credit on this device' : 'other methods on this device; use credit with `cia credits use`'),
    ]
  }
  if (read.code === 'no_payment_yet') return [screen.row('Available', '$0.00, no payment yet')]
  if (read.code === 'closed' || read.status === 404 || read.status === 503)
    return ['Prepaid credit is closed now. Your credit is kept.']
  return [screen.row('Available', 'Unavailable: Chain Insights did not accept the sign-in of this wallet.')]
}

function paymentText(record: OrderRecord | null) {
  if (!record) return screen.row('Payment', 'nothing pending')
  return screen.row('Payment', 'sent at block ' + record.height + ', not final yet. Do not pay again.')
}

function nextLine(record: OrderRecord | null) {
  return record ? 'Next: cia credits status' : 'Next: cia credits buy --usd <amount>'
}

/** Never changes the payment method. Resolves a finished or cleared payment record. */
export async function creditStatus(json = false) {
  const wallet = await requireWallet()
  const { graphMcpEndpoint: endpoint } = await loadConfig()
  if (!isWalletEndpoint(endpoint)) throw new GammaError(TEXT.endpoint)
  const passphrase = await unlockLocal(wallet)
  const addresses = { owner: wallet.owner.address, payer: wallet.payer.address }
  const { resolveRecord } = await import('./buy.js')
  const { snapshot, withFinney } = await import('./chain.js')
  const [funds, read] = await Promise.all([
    withWalletLock(() =>
      withFinney(async (api): Promise<Funds & { record: OrderRecord | null; earlier: string | null }> => {
        const earlier = await resolveRecord(api, addresses)
        const { view } = await snapshot(api, addresses)
        return {
          tao: view.tao,
          loose: view.loose,
          deposit: view.slot?.owner === addresses.owner ? view.slot.balance : 0n,
          height: view.height,
          hash: view.hash,
          record: earlier.outcome === 'unknown' ? earlier.record : await readRecord(addresses.owner),
          earlier: (earlier.outcome && EARLIER_TEXT[earlier.outcome]) ?? null,
        }
      })
    ),
    readCredit(endpoint, wallet, passphrase),
  ])
  if (json) {
    console.log(
      JSON.stringify(
        {
          wallet_address: addresses.owner,
          tao: tao(funds.tao).replace(/ TAO$/, ''),
          gamma: gamma(funds.loose + funds.deposit).replace(/ Gamma$/, ''),
          gamma_deposit: gamma(funds.deposit).replace(/ Gamma$/, ''),
          finalized_height: funds.height,
          finalized_hash: funds.hash,
          payment_pending: funds.record !== null,
          earlier_payment: funds.earlier,
          credit:
            read.kind === 'credit'
              ? {
                  remaining_usd: read.credit.remaining_usd,
                  used_usd: read.credit.used_usd,
                  held_usd: read.credit.held_usd,
                  credited_usd: read.credit.credited_usd,
                  pending_gamma: read.credit.pending_gamma,
                  withdrawable: false,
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
      ...creditText(read),
      '',
      screen.row('Wallet', addresses.owner),
      screen.row('TAO', tao(funds.tao)),
      screen.row('Gamma', gamma(funds.loose + funds.deposit)),
      paymentText(funds.record),
      ...(funds.earlier ? [funds.earlier] : []),
      '',
      nextLine(funds.record),
    ].join('\n')
  )
}

/** `cia credits use`: sign in and select prepaid credit when the reply shows credit above 0. */
export async function useCredit() {
  const wallet = await requireWallet()
  const { graphMcpEndpoint: endpoint } = await loadConfig()
  if (!isWalletEndpoint(endpoint)) throw new GammaError(TEXT.endpoint)
  const read = await readCredit(endpoint, wallet, await unlockLocal(wallet), true)
  if (read.kind === 'credit' && read.prepaid) {
    console.log(
      ['Prepaid credit is now used for graph queries on this device.', screen.row('Available', dollars(read.credit.remaining_usd)), 'Next: cia workflows'].join('\n')
    )
    return
  }
  if (read.kind === 'credit') throw new GammaError('This wallet has no prepaid credit left. Buy it with `cia credits buy --usd <amount>`.')
  if (read.code === 'no_payment_yet')
    throw new GammaError('This wallet has no prepaid credit yet. Buy it with `cia credits buy --usd <amount>`.')
  if (read.code === 'closed' || read.status === 404 || read.status === 503) throw new GammaError(TEXT.closed)
  throw new GammaError('Chain Insights did not accept the sign-in of this wallet. Nothing was changed. Try again later.')
}
