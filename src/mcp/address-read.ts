/**
 * The one check every graph read of the risk tools applies to an address it
 * writes into a query: a lowercase 0x address, validated once at the edge.
 */

const ADDRESS_READ = /^0x[0-9a-f]{40}$/

export function assertReadAddress(address: string): void {
  if (!ADDRESS_READ.test(address)) {
    throw new Error(`address risk: ${JSON.stringify(address)} is not a lowercase 0x address`)
  }
}
