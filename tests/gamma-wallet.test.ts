import { randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
import { FINNEY } from '../src/gamma/identity.js'
import {
  createWallet,
  inspectWallet,
  rewrapWallet,
  verifyRecovery,
  withSigner,
} from '../src/gamma/wallet/vault.js'

it('restores a single payment key and keeps the existing Bittensor wallet if present', async () => {
  const { newSpendingWallet, walletFromKeys, readLocalWallet } = await import('../src/wallet/recovery.js')
  const previous = await newSpendingWallet()
  const next = await newSpendingWallet()
  const only = await walletFromKeys(next.paymentKey, '')
  expect('gamma' in only).toBe(false)
  expect((await readLocalWallet(only)).address).toBe(next.address)
  const kept = await readLocalWallet(await walletFromKeys(next.paymentKey, '', previous))
  expect(kept.address).toBe(next.address)
  expect('gamma' in kept && kept.gamma.owner).toBe(previous.gamma.owner)
  const both = await readLocalWallet(await walletFromKeys(next.paymentKey, next.gamma.key, previous))
  expect('gamma' in both && both.gamma.owner).toBe(next.gamma.owner)
  await expect(walletFromKeys(next.paymentKey, 'bad', previous)).rejects.toThrow()
  await expect(walletFromKeys('', next.gamma.key, previous)).rejects.toThrow()
})

it('recovers both native roles from one encrypted backup without exposing a signing key', async () => {
  const password = randomBytes(24).toString('base64')
  const wallet = await createWallet(password)
  const backup = JSON.stringify(wallet)
  const publicInfo = await verifyRecovery(JSON.parse(backup), password)
  expect(publicInfo.owner).not.toEqual(publicInfo.payer)
  expect(publicInfo).toEqual({ owner: wallet.owner.address, payer: wallet.payer.address })
  expect(backup).not.toContain(password)
  expect(wallet.owner.encoding.type).toEqual(['scrypt', 'xsalsa20-poly1305'])
  expect(wallet.payer.encoding.type).toEqual(wallet.owner.encoding.type)
  const signedBy = await withSigner(wallet, password, 'payer', async (key) => key.address)
  expect(signedBy).toEqual(publicInfo.payer)
  await expect(verifyRecovery(wallet, randomBytes(24).toString('hex'))).rejects.toThrow(/unlock/)
}, 20000)

it('rejects swapped, modified, weak or unrelated wallet material before funding', async () => {
  await expect(createWallet('')).rejects.toThrow(/passphrase/)
  const wallet = await createWallet(randomBytes(23).toString('hex'))
  for (const damaged of [
    {},
    { ...wallet, genesis: FINNEY.network_genesis.slice(0, -1) },
    { ...wallet, version: 2 },
    { ...wallet, owner: wallet.payer },
    { ...wallet, owner: wallet.payer, payer: wallet.owner },
    { ...wallet, payer: { ...wallet.payer, encoded: wallet.owner.encoded } },
    { ...wallet, owner: { ...wallet.owner, encoding: { type: ['none'] } } },
    { ...wallet, ownerProof: wallet.payerProof, payerProof: wallet.ownerProof },
  ])
    await expect(inspectWallet(damaged)).rejects.toThrow(/wallet|backup/i)
}, 15000)

it('moves an earlier backup to device protection without changing either address or the original', async () => {
  const prior = randomBytes(24).toString('base64')
  const next = randomBytes(32).toString('hex')
  const backup = await createWallet(prior)
  const before = JSON.stringify(backup)
  const expected = await verifyRecovery(backup, prior)
  await expect(rewrapWallet(backup, next, prior)).rejects.toThrow(/unlock/)
  const local = await rewrapWallet(backup, prior, next)
  expect(JSON.stringify(backup) === before).toBe(true)
  expect(await verifyRecovery(local, next)).toEqual(expected)
  expect(local.owner.encoded !== backup.owner.encoded).toBe(true)
  expect(local.payer.encoded !== backup.payer.encoded).toBe(true)
  await expect(verifyRecovery(local, prior)).rejects.toThrow(/unlock/)
}, 30000)

it('recovers earlier phrase backups without changing the address of either role', async () => {
  const { recoverFromPhrase } = await import('../src/wallet/recovery.js')
  const { english, generateMnemonic, mnemonicToAccount } = await import('viem/accounts')
  const { Keyring } = await import('@polkadot/keyring')
  const words = generateMnemonic(english, 256)
  const first = await recoverFromPhrase(words)
  const other = await recoverFromPhrase(words.split(' ').join('   '))
  expect(first.address).toBe(mnemonicToAccount(words).address)
  expect(first.gamma.payer).toEqual(other.gamma.payer)
  const ring = new Keyring({ type: 'sr25519', ss58Format: 42 })
  expect(first.gamma.owner).toBe(ring.addFromMnemonic(words).address)
  expect(first.gamma.payer).toBe(ring.addFromUri(words + '//cia//gamma//0').address)
  for (const bad of [
    '',
    words.split(' ').slice(0, 23).join(' '),
    words + '//other',
    'absent '.repeat(24),
  ])
    await expect(recoverFromPhrase(bad)).rejects.toThrow(/phrase/)
}, 25000)

it('recovers the whole spending wallet from two raw keys without a password or keychain', async () => {
  const { newSpendingWallet, spendingWallet, readSpendingWallet } =
    await import('../src/wallet/recovery.js')
  const { privateKeyToAccount } = await import('viem/accounts')
  const { Keyring } = await import('@polkadot/keyring')
  const a = await newSpendingWallet()
  const b = await spendingWallet(a.paymentKey, a.gamma.key)
  const restored = await readSpendingWallet(JSON.parse(JSON.stringify(b)))
  expect(restored.address).toBe(privateKeyToAccount(a.paymentKey).address)
  const ring = new Keyring({ type: 'sr25519', ss58Format: 42 })
  expect(restored.gamma.owner).toBe(ring.addFromUri(a.gamma.key).address)
  expect(restored.gamma.payer).toBe(ring.addFromUri(a.gamma.key + '//cia//gamma//0').address)
  expect(restored.gamma.owner).not.toBe(a.gamma.payer)
  const { nativeWallet } = await import('../src/gamma/wallet/vault.js')
  const w = await nativeWallet(restored.gamma.key)
  expect(JSON.stringify(w).includes(a.gamma.key)).toBe(false)
  const payer = await withSigner(w, null, 'payer', async (key) => key.address)
  expect(payer).toBe(a.gamma.payer)
  const { topupInfo } = await import('../src/wallet/balance.js')
  const info = topupInfo(w.owner.address)
  expect(info).toEqual({ network: 'finney', asset: 'tao', wallet_address: a.gamma.owner })
  expect(JSON.stringify(info)).not.toContain(payer)
  for (const bad of [a.paymentKey, 'bad', '0x' + '00'.repeat(32)]) {
    await expect(spendingWallet(a.paymentKey, bad)).rejects.toThrow(/key/)
  }
  for (const bad of [
    { ...b, address: a.gamma.payer },
    { ...b, gamma: { ...a.gamma, payer: a.gamma.owner } },
    { ...b, extra: true },
  ])
    await expect(readSpendingWallet(bad)).rejects.toThrow(/wallet/i)
})
