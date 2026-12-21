import type { ApiPromise } from '@polkadot/api'
import { FINNEY } from '../gamma/identity.js'
import { quietLibraryLogs, RECONNECTING } from '../gamma/quiet.js'

const FINNEY_WS = 'wss://entrypoint-finney.opentensor.ai:443'
const ONE = 1_000_000_000n
const READ_TIMEOUT_MS = 15_000

/** An amount in the 9 decimals of TAO and Gamma, trailing zeros cut. */
export function formatNine(value: bigint): string {
  const fraction = (value % ONE).toString().padStart(9, '0').replace(/0+$/, '')
  return (value / ONE).toString() + (fraction ? '.' + fraction : '')
}

const big = (value: unknown) => BigInt(typeof value === 'number' ? value : String(value))

/**
 * The TAO and Gamma of one Bittensor wallet at the finalized block, over one
 * connection held until `close`. Gamma is the loose Gamma of the owner key
 * plus the deposit of the payer key when the owner holds it. A failed read
 * drops the connection; the next read opens a new one.
 */
export function bittensorBalances(owner: string, payer?: string) {
  let connection: Promise<ApiPromise> | null = null
  let closed = false
  // Said once per drop: the page shows Unavailable and the next read connects again.
  let lost = false
  quietLibraryLogs()

  function drop() {
    const old = connection
    connection = null
    void old?.then((api) => api.disconnect()).catch(() => undefined)
  }

  async function connect() {
    const { ApiPromise, WsProvider } = await import('@polkadot/api')
    const provider = new WsProvider(FINNEY_WS, false, {}, READ_TIMEOUT_MS)
    await provider.connect()
    const api = await ApiPromise.create({ provider, noInitWarn: true, throwOnConnect: true })
    if (api.genesisHash.toHex() !== FINNEY.network_genesis) {
      await api.disconnect()
      throw new Error('Wrong network')
    }
    return api
  }

  async function read() {
    if (closed) throw new Error('Closed')
    connection ??= connect()
    const api = await connection
    const at = await api.at(await api.rpc.chain.getFinalizedHead())
    const q = at.query.subtensorModule
    const [account, loose, deposit] = await Promise.all([
      at.query.system.account(owner),
      q.gammaBalances(FINNEY.netuid, owner),
      payer ? q.gammaDeposits(FINNEY.netuid, payer) : null,
    ])
    const free = (account.toJSON() as { data: { free: unknown } }).data.free
    const slot = deposit?.toJSON() as { coldkey?: string; balance?: unknown } | null | undefined
    const deposited = slot?.coldkey === owner ? big(slot.balance) : 0n
    return {
      tao: formatNine(big(free)),
      gamma: formatNine(big(loose.toString()) + deposited),
    }
  }

  return {
    async read() {
      let timer: NodeJS.Timeout | undefined
      try {
        const result = await Promise.race([
          read(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Finney read timed out')), READ_TIMEOUT_MS)
          }),
        ])
        lost = false
        return result
      } catch (error) {
        if (connection && !lost && !closed) {
          lost = true
          process.stderr.write(RECONNECTING + '\n')
        }
        drop()
        throw error
      } finally {
        clearTimeout(timer)
      }
    },
    close() {
      closed = true
      drop()
    },
  }
}
