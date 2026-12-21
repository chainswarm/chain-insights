import { randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
import { FINNEY } from '../src/gamma/identity.js'
import {
  createWallet,
  inspectWallet,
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
