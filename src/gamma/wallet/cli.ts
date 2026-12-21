import { loadConfig } from '../../config/index.js'
import type { CheckReadiness } from './checkout.js'
import { gammaTopupInfo, topupInfo } from '../../wallet/balance.js'
import { showReceive } from '../../wallet/receive.js'
import { GammaError } from '../identity.js'
import { addresses, checkEndpoint, closed, connect, readAccount } from './account.js'
import {
  activate,
  finishOrder,
  openBackup,
  withWalletChange,
  requireWallet,
  saveBackup,
  withOrderLock,
} from './files.js'
import { askRecovery, confirmBackup, isTerminal, requireTerminal } from './prompt.js'
import { backupMaterial, protectDevice, recoveryLabel, savedCode, unlockLocal } from './keychain.js'
import { decimal, parseOrder, PILOT_CAP, TRIAL_PAYMENT, type Evidence } from './purchase.js'
import type { WalletAddresses, WalletEnvelope } from './vault.js'

import { observe } from './events.js'

export async function nativeAddress() {
  console.log((await requireWallet()).owner.address)
}
function identity(wallet: WalletAddresses) {
  return ['Network:     Bittensor (Finney)', 'Wallet:      ' + wallet.owner].join('\n')
}

function recoveryInstructions(wallet: WalletEnvelope, file: string) {
  console.log(
    [
      '',
      'Back up your Bittensor wallet',
      '',
      'Encrypted file      ' + file,
      'Password manager    ' + recoveryLabel(wallet),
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
  return withWalletChange(async () => {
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
      'Wallet restored. Check your public address.\n\n' + identity(addresses(local.wallet))
    )
    console.log('\nKeep the original backup. Run cia credits status to check existing credit.')
  })
}

export async function topup(json = false, checkReadiness?: CheckReadiness, openBrowser = true) {
  if (json) {
    // Metadata only. A machine never requests the customer's only funding allocation.
    console.log(JSON.stringify(topupInfo((await requireWallet()).owner.address), null, 2))
    return
  }
  requireTerminal()
  const { graphMcpEndpoint: endpoint } = await loadConfig()
  const data = await requireWallet()
  const wallet = addresses(data)
  try {
    checkEndpoint(endpoint)
    const { snapshot, withFinney } = await import('./finney.js')
    if (!(await withFinney(async (api) => (await snapshot(api, wallet)).state.eligible)))
      throw new GammaError(closed)
  } catch (error) {
    if (!(error instanceof GammaError)) throw error
    console.log(identity(wallet) + '\n\n' + closed)
    return
  }
  const { prepareFunding } = await import('./checkout.js')
  const { amount, policy, quote, block, phoneFee, digest } = await prepareFunding({
    data,
    endpoint,
    passphrase: await unlockLocal(data),
    checkReadiness,
  })
  await showReceive(
    {
      asset: 'TAO',
      address: wallet.owner,
      details: [
        '',
        'One transfer for $1.00 of prepaid query credit',
        'Network:          Bittensor (Finney)',
        'From your phone:  ' + policy.source,
        'To your wallet:   ' + wallet.owner,
        'Send exactly:     ' + decimal(amount) + ' TAO',
        'Conversion:       ' +
          decimal(quote.input) +
          ' TAO for about ' +
          decimal(quote.output) +
          ' Gamma',
        'Mint fee:         ' + decimal(quote.fee) + ' TAO estimated',
        'Fee reserve:      ' + decimal(policy.mintFee) + ' TAO included in the transfer',
        'Phone estimate:   ' + decimal(phoneFee) + ' TAO for a standard transfer',
        'Phone fee limit:  ' + decimal(policy.transferFee) + ' TAO extra',
        'Total reserved:   ' +
          decimal(amount + policy.prior + policy.transferFee) +
          ' of ' +
          decimal(PILOT_CAP) +
          ' TAO',
        'Quote at block:   ' + block,
        '',
        'Stop if the fee exceeds the limit. Send once. A transfer alone buys no credit.',
        'After confirmation, run cia credits buy --usd 1 --pay-with tao.',
      ].join('\n'),
    },
    openBrowser
  )
  observe({
    kind: 'funding',
    digest,
    input: quote.input,
    estimated: quote.output,
    fee: quote.fee,
    phone: phoneFee,
    allocation: amount,
    block,
  })
}

export async function purchase(
  options: Parameters<typeof parseOrder>[0],
  checkReadiness?: CheckReadiness
) {
  const request = parseOrder(options)
  if (request.kind !== 'mint' && request.amount !== TRIAL_PAYMENT)
    throw new GammaError('This trial allows one $1.00 credit purchase.')
  requireTerminal()
  const data = await requireWallet()
  const { graphMcpEndpoint: endpoint } = await loadConfig()
  checkEndpoint(endpoint)
  const { buyCredit } = await import('./checkout.js')
  const { state } = await buyCredit(
    { data, endpoint, passphrase: await unlockLocal(data), checkReadiness },
    request
  )
  console.log(
    [
      request.kind === 'mint'
        ? 'Gamma deposited. No credit purchased.'
        : 'Service payment finalized. Check cia wallet balance for available credit.',
      'Finalized:   Block ' + state.height,
      'Deposit:     ' + decimal(state.deposit) + ' Gamma',
    ].join('\n')
  )
}

const names = {
  none: 'Not requested',
  unknown: 'Unconfirmed',
  failed: 'Needs review',
  final: 'Finalized',
}
export function statusText(evidence: Evidence) {
  if (Object.values(evidence).some((e) => e === 'unknown' || e === 'failed'))
    return 'Do not pay again. Check the pending transaction.'
  if (evidence.spend === 'final')
    return 'Payment finalized. Only available credit can be used for queries.'
  if (evidence.mint === 'final')
    return 'Gamma is in your deposit. A conversion alone adds no credit.'
  if (evidence.fund === 'final') return 'TAO received. No conversion yet.'
  return 'No purchase has been requested.'
}

export async function creditStatus(json = false) {
  const endpoint = (await loadConfig()).graphMcpEndpoint
  const { history, MAX_HISTORY } = await import('./finality.js')
  const { snapshot, withFinney } = await import('./finney.js')
  const { report, evidence, state, old } = await withOrderLock(async (saved) => {
    const data = await requireWallet()
    const w = addresses(data)
    if (!json && isTerminal()) await connect(endpoint, data, await unlockLocal(data))
    const { policy, report } = await readAccount(endpoint, w, saved)
    return withFinney(async (api) => {
      const { state } = await snapshot(api, w)
      const evidence = await history(api, w)(policy, state, 'status')
      const first = policy.fund ?? policy.spend
      const old =
        first &&
        state.height - first.height > MAX_HISTORY &&
        Object.values(evidence).some((phase) => phase === 'unknown')
      if (saved) await finishOrder(saved, policy, evidence)
      observe({
        kind: 'status',
        mint: policy.mint?.call_hash || null,
        spend: policy.spend?.call_hash || null,
        terms: policy.spend?.terms_digest ?? policy.mint?.terms_digest ?? null,
        fundState: evidence.fund,
        mintState: evidence.mint,
        spendState: evidence.spend,
        block: state.height,
      })
      return { report, evidence, state, old }
    })
  })
  const info = {
    block: state.height,
    hash: state.hash,
    tao: decimal(state.free),
    unallocated_gamma: decimal(state.unallocated),
    deposited_gamma: decimal(state.deposit),
    phases: evidence,
    credited_usd: report.credited_usd,
    remaining_usd: report.remaining_usd,
    credit_block: report.finalized_height,
    withdrawable: false,
    message: old
      ? 'This order is older than the local history window. Only the available credit is confirmed. Do not send funds again.'
      : statusText(evidence),
  }
  if (json) console.log(JSON.stringify(info, null, 2))
  else
    console.log(
      [
        'Chain Insights · Prepaid query credit',
        '',
        'Phone transfer       ' + names[evidence.fund],
        'Gamma conversion     ' + names[evidence.mint],
        'Service payment      ' + names[evidence.spend],
        '',
        'Wallet               ' + info.tao + ' TAO',
        'Unallocated          ' + info.unallocated_gamma + ' Gamma',
        'Unspent deposit      ' + info.deposited_gamma + ' Gamma',
        'Credited             $' + info.credited_usd,
        'Available            $' + info.remaining_usd,
        'Finalized block      ' + state.height,
        'Credit checked at    ' + info.credit_block,
        '',
        info.message,
      ].join('\n')
    )
}

export async function gammaTopup(json = false, openBrowser = true) {
  const endpoint = (await loadConfig()).graphMcpEndpoint
  checkEndpoint(endpoint)
  const data = await requireWallet()
  if (json) {
    console.log(JSON.stringify(gammaTopupInfo(addresses(data)), null, 2))
    return
  }
  requireTerminal()
  const { prepareGammaFunding } = await import('./checkout.js')
  const { instructions, call } = await prepareGammaFunding({
    endpoint,
    data,
    passphrase: await unlockLocal(data),
  })
  await showReceive({ asset: 'Gamma', call, details: instructions }, openBrowser)
}
