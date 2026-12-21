import { createHash, randomBytes } from 'node:crypto'
import { GammaError } from '../identity.js'
import {
  exportNative,
  rewrapWallet,
  verifyRecovery,
  type NativeWallet,
  type WalletEnvelope,
} from './vault.js'

const unavailable =
  'Unlock your system password manager and try again. Keep your recovery information.'
const missing = 'Cannot unlock this wallet. Keep the original recovery phrase or backup.'

// Each authenticated export gets a separate entry, including when a customer
// restores the same pair on another device. Session revocation never deletes it.
export function deviceId(wallet: WalletEnvelope) {
  const id = createHash('sha256').update(wallet.ownerProof).update(wallet.payerProof).digest('hex')
  return id
}

export function recoveryLabel(wallet: WalletEnvelope) {
  return 'Chain Insights wallet ' + deviceId(wallet).slice(0, 16)
}

async function entry(id: string) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new GammaError(unavailable)
  const { AsyncEntry } = await import('@napi-rs/keyring')
  return new AsyncEntry('Chain Insights wallet ' + id.slice(0, 16), id, {
    linux: { store: 'secret-service' },
  })
}

export async function store(wallet: WalletEnvelope, code: string) {
  try {
    const item = await entry(deviceId(wallet))
    if ((await item.getPassword()) !== null) throw new Error()
    await item.setPassword(code)
    if ((await item.getPassword()) !== code) throw new Error()
  } catch {
    throw new GammaError(unavailable)
  }
}

export async function savedCode(wallet: WalletEnvelope) {
  return deviceSecret(deviceId(wallet))
}

export async function deviceSecret(id: string) {
  try {
    return await (await entry(id)).getPassword()
  } catch {
    throw new GammaError(unavailable)
  }
}

export async function backupMaterial(wallet: NativeWallet) {
  if (wallet.version === 1) {
    const code = await unlockLocal(wallet)
    if (!code) throw new GammaError(missing)
    return { wallet, code }
  }
  const code = randomBytes(32).toString('base64url')
  const backup = exportNative(wallet, code)
  await store(backup, code)
  return { wallet: backup, code }
}

export async function unlockLocal(wallet: NativeWallet) {
  if (wallet.version === 2) return null
  const code = await savedCode(wallet)
  if (code === null) throw new GammaError(missing)
  await verifyRecovery(wallet, code)
  return code
}

export async function protectDevice(backup: { wallet: WalletEnvelope; password: string }) {
  const code = randomBytes(32).toString('base64url')
  const wallet = await rewrapWallet(backup.wallet, backup.password, code)
  await store(wallet, code)
  return { wallet, code }
}
