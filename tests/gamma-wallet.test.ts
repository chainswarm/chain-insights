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

it('restores EVM, Bittensor and its distinct spending role from one phrase with no file', async () => {
  const { createPhrase, recoverFromPhrase } = await import('../src/wallet/recovery.js')
  const { mnemonicToAccount } = await import('viem/accounts')
  const { Keyring } = await import('@polkadot/keyring')
  const { walletAddressFromPrivateKey } = await import('../src/wallet/index.js')
  const words = createPhrase()
  expect(words.split(' ')).toHaveLength(24)
  const first = await recoverFromPhrase(words)
  const other = await recoverFromPhrase(words.split(' ').join('   '))
  expect(first.evm === other.evm).toBe(true)
  expect(walletAddressFromPrivateKey(first.evm)).toBe(mnemonicToAccount(words).address)
  const a = await verifyRecovery(first.wallet, first.code)
  const b = await verifyRecovery(other.wallet, other.code)
  expect(a).toEqual(b)
  const ring = new Keyring({ type: 'sr25519', ss58Format: 42 })
  expect(a.owner).toBe(ring.addFromMnemonic(words).address)
  expect(a.payer).toBe(ring.addFromUri(words + '//cia//gamma//0').address)
  expect(first.code === other.code).toBe(false)
  expect(JSON.stringify(first.wallet).includes(words)).toBe(false)
  for (const bad of [
    '',
    words.split(' ').slice(0, 23).join(' '),
    words + '//other',
    'absent '.repeat(24),
  ]) {
    await expect(recoverFromPhrase(bad)).rejects.toThrow(/phrase/)
  }
}, 25000)
