import { randomBytes } from 'node:crypto'
import { cryptoWaitReady, mnemonicValidate } from '@polkadot/util-crypto'
import { toHex } from 'viem'
import { english, generateMnemonic, mnemonicToAccount } from 'viem/accounts'
import { GammaError } from '../gamma/identity.js'
import { createWallet, verifyRecovery } from '../gamma/wallet/vault.js'
import { assertPrivateKeyNotPublic } from './known-keys.js'
import { walletAddressFromPrivateKey } from './index.js'

/** One versioned convention for new wallets. Existing accounts keep their addresses. */
export function createPhrase() {
  return generateMnemonic(english, 256)
}

export async function recoverFromPhrase(input: string) {
  const phrase = input.trim().replace(/\s+/gu, ' ')
  await cryptoWaitReady()
  if (!/^([a-z]+ ){23}[a-z]+$/.test(phrase) || !mnemonicValidate(phrase)) {
    throw new GammaError('Check the 24 words of your CIA recovery phrase and their order.')
  }
  try {
    const account = mnemonicToAccount(phrase, { path: "m/44'/60'/0'/0/0" })
    const node = account.getHdKey()
    if (!node.privateKey) throw new Error()
    const evm = toHex(node.privateKey)
    node.wipePrivateData()
    assertPrivateKeyNotPublic(evm)
    if (walletAddressFromPrivateKey(evm) !== account.address) throw new Error()
    const code = randomBytes(32).toString('base64url')
    const wallet = await createWallet(code, phrase)
    await verifyRecovery(wallet, code)
    return { evm, wallet, code }
  } catch {
    // Third-party exceptions may include the input. Never forward them.
    throw new GammaError('Could not restore this recovery phrase. No accounts were changed.')
  }
}
