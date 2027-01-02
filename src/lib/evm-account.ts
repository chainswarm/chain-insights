import { hexToU8a, stringToU8a, u8aConcat } from '@polkadot/util'
import { blake2AsU8a, encodeAddress } from '@polkadot/util-crypto'

/** The account the service books for an EVM wallet: SS58 (42) of blake2b-256("evm:" + its 20 bytes). */
export function evmAccount(address: string) {
  return encodeAddress(
    blake2AsU8a(u8aConcat(stringToU8a('evm:'), hexToU8a(address.toLowerCase())), 256),
    42
  )
}
