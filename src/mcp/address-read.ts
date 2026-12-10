/**
 * The one check every graph read of the risk tools applies to an address it
 * writes into a query: a lowercase 0x address or an SS58 account key whose
 * checksum holds, validated once at the edge (src/mcp/network-address.ts).
 */

import { isReadAddress } from './network-address.js'

export function assertReadAddress(address: string): void {
  if (!isReadAddress(address)) {
    throw new Error(`address risk: ${JSON.stringify(address)} is not a lowercase 0x address or an SS58 account key`)
  }
}
