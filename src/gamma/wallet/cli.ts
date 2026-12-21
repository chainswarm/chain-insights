import { loadConfig } from '../../config/index.js'
import { qrTerminalText } from '../../wallet/mcp-proxy/qr.js'
import { GammaError } from '../identity.js'
import { addresses, checkEndpoint, closed, readAccount } from './account.js'
import { exportBackup, installWallet, readWallet, requireWallet, withOrderLock } from './files.js'
import { askBackupPath, askPassphrase, requireTerminal } from './prompt.js'
import { decimal, parseOrder, PILOT_CAP, TRIAL_PAYMENT, type Evidence } from './purchase.js'
import type { WalletAddresses } from './vault.js'

import { observe } from './events.js'

export async function nativeAddress() {
  console.log((await requireWallet()).owner.address)
}
export async function nativeBalance() {
  const wallet = addresses(await requireWallet())
  const { snapshot, withFinney } = await import('./finney.js')
  const s = await withFinney(async (api) => (await snapshot(api, wallet)).state)
  console.log(
    [
      'Wallet:      ' + wallet.owner,
      'Network:     Bittensor (Finney)',
      'Balance:     ' + decimal(s.free) + ' TAO',
      'Deposit:     ' + decimal(s.deposit) + ' Gamma on subnet 134',
      'Finalized:   Block ' + s.height,
    ].join('\n')
  )
}

function identity(wallet: WalletAddresses) {
  return [
    'Network:     Bittensor (Finney)',
    'Wallet:      ' + wallet.owner,
    'Spending ID: ' + wallet.payer,
  ].join('\n')
}

export async function backup(out: string) {
  requireTerminal()
  await exportBackup(out, await askPassphrase())
  console.log('Encrypted backup verified. Keep the file and passphrase separate.')
}
export async function restore(from: string) {
  requireTerminal()
  const wallet = addresses(await installWallet('restore', from, await askPassphrase()))
  console.log('Wallet restored. Check your public addresses.\n\n' + identity(wallet))
  console.log('\nRun cia login --gamma to sign in on this device.')
}

export async function topup(json = false) {
  if (json) {
    // Metadata only. A machine never requests the customer's only funding allocation.
    const wallet = addresses(await requireWallet())
    console.log(
      JSON.stringify(
        {
          network: 'finney',
          asset: 'tao',
          wallet_address: wallet.owner,
          spending_address: wallet.payer,
        },
        null,
        2
      )
    )
    return
  }
  requireTerminal()
  const { graphMcpEndpoint: endpoint } = await loadConfig()
  let data = await readWallet()
  let passphrase: string | undefined
  if (!data) {
    process.stderr.write(
      'Create a Bittensor wallet for CIA. If you have a backup, cancel and use cia wallet restore --asset tao --from <file>.\n'
    )
    const destination = await askBackupPath()
    passphrase = await askPassphrase('create')
    data = await installWallet('new', destination, passphrase)
    console.log('Wallet created. Encrypted backup verified.\n')
  }
  const wallet = addresses(data)
  console.log(identity(wallet))
  try {
    checkEndpoint(endpoint)
    const { snapshot, withFinney } = await import('./finney.js')
    if (!(await withFinney(async (api) => (await snapshot(api, wallet)).state.eligible)))
      throw new GammaError(closed)
  } catch (error) {
    if (!(error instanceof GammaError)) throw error
    console.log('\n' + closed)
    return
  }
  const { prepareFunding } = await import('./checkout.js')
  const { amount, policy, quote, block, phoneFee, digest } = await prepareFunding({
    data,
    endpoint,
    passphrase: passphrase ?? (await askPassphrase()),
  })
  console.log(
    [
      '',
      'One transfer for $1.00 of prepaid query credit',
      'From:             ' + policy.source,
      'To:               ' + wallet.owner,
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
      qrTerminalText(wallet.owner),
      '',
      'Scan the address in your wallet. Check the network, address, amount and fee.',
      'Stop if the fee exceeds the limit. Send once. A transfer alone buys no credit.',
      'After confirmation, run cia credits buy --usd 1 --pay-with tao.',
    ].join('\n')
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

export async function purchase(options: Parameters<typeof parseOrder>[0]) {
  const request = parseOrder(options)
  if (request.kind !== 'mint' && request.amount !== TRIAL_PAYMENT)
    throw new GammaError('This trial allows one $1.00 credit purchase.')
  requireTerminal()
  const data = await requireWallet()
  const { graphMcpEndpoint: endpoint } = await loadConfig()
  checkEndpoint(endpoint)
  const { buyCredit } = await import('./checkout.js')
  const { state } = await buyCredit({ data, endpoint, passphrase: await askPassphrase() }, request)
  console.log(
    [
      request.kind === 'mint'
        ? 'Gamma deposited. No credit purchased.'
        : 'Service payment finalized. Check cia credits status for your credit.',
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
  const w = addresses(await requireWallet())
  const { history, MAX_HISTORY, reconcile } = await import('./finality.js')
  const { snapshot, withFinney } = await import('./finney.js')
  const { report, evidence, state, old } = await withOrderLock(async (saved) => {
    const { policy, report } = await readAccount(endpoint, w, saved)
    return withFinney(async (api) => {
      const { state } = await snapshot(api, w)
      const old = policy.fund && state.height - policy.fund.height > MAX_HISTORY
      const evidence = old ? reconcile(policy, w, state, []) : await history(api, w)(policy, state)
      return { report, evidence, state, old }
    })
  })
  const info = {
    block: state.height,
    hash: state.hash,
    tao: decimal(state.free),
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
