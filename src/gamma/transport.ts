import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { GammaError } from './identity.js'
import { decideReceipt, GammaReceiptOnly, type GammaReceipt } from './receipt.js'
import { readSelection } from './storage.js'
import { FINAL_SPEND_WARNING } from './warning.js'

type Route = { kind: 'ordinary' } | { kind: 'gamma'; attempt: string }
type Blocked = { kind: 'blocked'; message: string }
type Selection = { kind: 'unselected' } | Blocked | { kind: 'active'; session: { attempt: string } }
type Retry = { tool: 'graph_query' | 'graph_query_batch'; id: string }
type Operation = {
  route?: Route
  retry?: Retry
  query?: { id: string; state: 'fresh' | 'sent' }
  stopped?: GammaError
  onReceipt?: (receipt: GammaReceipt) => void
}

const changed =
  'The Gamma selection changed. Check cia wallet balance before starting another request.'
const signIn = 'Check prepaid access with cia credits status in your terminal.'
const operation = new AsyncLocalStorage<Operation>()

/** Pin the first choice for a workflow. Each new proxy tool call starts fresh. */
export function decideRoute(
  prior: Route | undefined,
  access: Selection,
  retry?: Retry
): Route | Blocked {
  if (access.kind === 'blocked') return access
  if (access.kind === 'unselected') {
    if (retry) return { kind: 'blocked', message: signIn }
    if (prior?.kind === 'gamma') return { kind: 'blocked', message: changed }
    return { kind: 'ordinary' }
  }
  if (prior && (prior.kind !== 'gamma' || prior.attempt !== access.session.attempt))
    return { kind: 'blocked', message: changed }
  return { kind: 'gamma', attempt: access.session.attempt }
}

export function withGraphOperation<T>(
  run: () => Promise<T> | T,
  onReceipt?: Operation['onReceipt']
): Promise<T> {
  return operation.run({ onReceipt }, async () => {
    try {
      const result = await run()
      assertGraphOpen()
      return result
    } catch (error) {
      assertGraphOpen(error)
      throw error
    }
  })
}

/** Some tools intentionally tolerate missing data. A billing stop must survive this fallback. */
export function assertGraphOpen(error?: unknown): void {
  const stopped = operation.getStore()?.stopped
  if (stopped) throw stopped
  for (let depth = 0; depth < 8 && error instanceof Error; depth++, error = error.cause)
    if (error instanceof GammaError) throw error
}

export function claimGraphRoute<T extends Selection>(
  access: T
): asserts access is Exclude<T, Blocked> {
  const scope = operation.getStore()
  if (scope?.stopped) throw scope.stopped
  if (scope?.query && access.kind === 'unselected') stopGraphOperation(new GammaError(signIn))
  const route = decideRoute(scope?.route, access, scope?.retry)
  if (route.kind === 'blocked') stopGraphOperation(new GammaError(route.message))
  if (scope) scope.route = route
}

/** Do not continue a multi-step investigation after an uncertain or refused charge. */
export function stopGraphOperation(error: GammaError): never {
  const scope = operation.getStore()
  if (scope) scope.stopped ??= error
  throw error
}

/** A second callTool would generate a new request ID, possibly with different arguments. */
export function mayResubmitGraphCall(): boolean {
  const scope = operation.getStore()
  return !scope?.stopped && !scope?.retry && scope?.route?.kind !== 'gamma'
}

export async function gammaSelected(): Promise<boolean> {
  const scope = operation.getStore()
  if (scope?.route?.kind === 'gamma' || scope?.retry || scope?.stopped) return true
  return readSelection().then(
    (value) => value !== null,
    () => true
  )
}

type WalletUse =
  { kind: 'purchase' } | { kind: 'allowance'; wallet: 'available' | 'absent' | 'unavailable' }

/** An existing wallet may prove allowance eligibility only. A locked subscription must not become a debit. */
export function decideGammaWallet(
  use: WalletUse
): Blocked | { kind: 'wallet-proof' } | { kind: 'installation-proof' } {
  if (use.kind === 'purchase')
    return {
      kind: 'blocked',
      message:
        'Gamma is selected. Run cia wallet balance to check your credit. Run cia logout before using another wallet.',
    }
  if (use.wallet === 'unavailable')
    return {
      kind: 'blocked',
      message:
        'Unlock the configured Ethereum wallet to check your allowance before using Gamma credit.',
    }
  return use.wallet === 'available' ? { kind: 'wallet-proof' } : { kind: 'installation-proof' }
}

export async function requireOrdinaryWallet(): Promise<void> {
  assertGraphOpen()
  if (!(await gammaSelected())) return
  const decision = decideGammaWallet({ kind: 'purchase' })
  if (decision.kind === 'blocked') throw new GammaError(decision.message)
}

function validateRetry(retry: { tool: string; id: string }): asserts retry is Retry {
  if (
    !['graph_query', 'graph_query_batch'].includes(retry.tool) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(retry.id)
  )
    throw new GammaError(
      'Use --gamma-request-id with a UUID v4 and the original graph_query or graph_query_batch.'
    )
}

/** The CLI option belongs to one direct call. It is never a tool argument. */
export function selectGammaRetry(tool: string, id: string) {
  const scope = operation.getStore()
  if (!scope || scope.route || scope.retry || scope.query) throw new GammaError(changed)
  const retry = { tool, id }
  validateRetry(retry)
  scope.retry = retry
}

type Planned = Readonly<{
  kind: 'control' | 'call' | 'receipt-only'
  body: string | null
  headers: Headers
  id: string
  tool?: string
}>

export function planGammaRequest(
  body: string | null,
  source: Headers,
  fresh: string,
  retry?: Retry
): Planned {
  let message
  try {
    message = body === null ? null : JSON.parse(body)
  } catch {
    throw new GammaError('Gamma needs a JSON MCP request.')
  }
  if (body !== null && (!message || typeof message !== 'object' || Array.isArray(message)))
    throw new GammaError('Send one MCP message at a time with Gamma.')
  let tool: string | undefined
  let id = fresh
  if (message?.method === 'tools/call') {
    if (typeof message.params?.name !== 'string' || !message.params.name)
      throw new GammaError('Gamma needs an MCP tool name.')
    tool = message.params.name
    if (retry) {
      validateRetry(retry)
      if (retry.tool !== tool) throw new GammaError('Retry the original Gamma tool only.')
      id = retry.id.toLowerCase()
    }
  }
  const headers = new Headers(source)
  for (const header of [
    'Authorization',
    'X-MCP-Debug-Token',
    'X-MCP-Test-Key',
    'X-Chain-Insights-Test-Key',
    'Payment-Signature',
    'X-Payment',
    'X-CIA-Wallet-Proof',
    'X-CIA-Gamma-Receipt-Only',
    'Cookie',
  ])
    headers.delete(header)
  headers.set('X-Chain-Insights-Payment', 'gamma')
  headers.set('Idempotency-Key', id)
  const kind = !tool ? 'control' : retry ? 'receipt-only' : 'call'
  if (kind === 'receipt-only') headers.set('X-CIA-Gamma-Receipt-Only', 'true')
  return { kind, body, headers, id, tool }
}

type Reply =
  { kind: 'accept' } | { kind: 'retry'; request: Planned } | { kind: 'stop'; message: string }

export function decideGammaReply(
  request: Planned,
  status: number | 'lost' | 'cancelled',
  attempt: 1 | 2
): Reply {
  if (
    status === 200 ||
    (!request.tool && typeof status === 'number' && status >= 200 && status < 300)
  )
    return { kind: 'accept' }
  if (status === 'lost' && request.kind === 'call' && attempt === 1)
    return { kind: 'retry', request }
  const reference = request.tool ? ' Keep request ID ' + request.id + '.' : ''
  if (status === 401) return { kind: 'stop', message: signIn + (attempt === 2 ? reference : '') }
  if (request.kind === 'receipt-only')
    return {
      kind: 'stop',
      message:
        'No matching terminal Gamma receipt was confirmed.' +
        reference +
        ' Check the original account with cia wallet balance. Do not start a new query to check a charge.',
    }
  if (status === 402)
    return {
      kind: 'stop',
      message:
        FINAL_SPEND_WARNING +
        ' Run cia wallet balance before you top up. Wait for the credit to appear before trying again.' +
        (attempt === 2 ? reference : ''),
    }
  const reason =
    status === 409
      ? 'That Gamma request is pending, closed or conflicts with an earlier call.'
      : status === 503
        ? 'Gamma is paused or unavailable.'
        : 'The Gamma result could not be confirmed.'
  if (!request.tool)
    return { kind: 'stop', message: reason + ' Run cia wallet balance to check the service.' }
  const check = ' Run cia wallet balance. Check the wallet and service you used.' + reference
  const guidance =
    status === 409 || status === 503
      ? ' Wait for confirmation of this request.'
      : ['graph_query', 'graph_query_batch'].includes(request.tool)
        ? ' To look up the receipt, use the identical direct cia mcp call with --gamma-request-id ' +
          request.id +
          '. This asks for the receipt only.'
        : ''
  return {
    kind: 'stop',
    message: reason + check + guidance + ' Do not rerun an investigation to check a charge.',
  }
}

/** Assign a new query ID before one SDK call. It can never override a receipt lookup. */
export function bindGammaQuery(id: string) {
  const scope = operation.getStore()
  if (!scope || scope.route || scope.retry || scope.query) throw new GammaError(changed)
  validateRetry({ tool: 'graph_query', id })
  scope.query = { id: id.toLowerCase(), state: 'fresh' }
}

export function planNextRequest(body: string | null, headers: Headers): Planned {
  const scope = operation.getStore()
  const plan = planGammaRequest(body, headers, randomUUID(), scope?.retry)
  const query = scope?.query
  if (!query || plan.kind === 'control') return plan
  if (
    scope.route?.kind !== 'gamma' ||
    plan.kind !== 'call' ||
    plan.tool !== 'graph_query' ||
    query.state !== 'fresh'
  )
    throw new GammaError(changed)
  query.state = 'sent'
  plan.headers.set('Idempotency-Key', query.id)
  return { ...plan, id: query.id }
}

export function allowanceSource(method: 'wallet-v1' | undefined) {
  return method === 'wallet-v1' ? 'device' : 'browser'
}

/** Only a lost tool response permits one retry. A terminal receipt never enters the SDK's row validator. */
export async function sendGammaRequest(
  request: Request,
  baseFetch: typeof fetch,
  withAllowanceProof: ((send: typeof fetch) => Promise<typeof fetch>) | null
): Promise<Response> {
  const plan = planNextRequest(request.body ? await request.text() : null, request.headers)
  const send =
    plan.kind === 'call' && withAllowanceProof ? await withAllowanceProof(baseFetch) : baseFetch
  async function attempt(call: Planned, number: 1 | 2): Promise<Response> {
    let response: Response | undefined
    let current: GammaReceipt | undefined
    assertGraphOpen()
    try {
      response = await send(request.url, {
        method: request.method,
        signal: request.signal,
        headers: call.headers,
        body: call.body,
      })
      // The SDK treats 405 as the normal absence of an optional events stream.
      if (request.method === 'GET' && response.status === 405) return response
      if (response.status === 200) {
        const receipt = decideReceipt(call, response.headers)
        if (receipt.kind === 'replay') throw new GammaReceiptOnly(receipt.receipt)
        if (receipt.kind === 'current') current = receipt.receipt
      }
      // A connection can drop after the headers. Read a finite JSON response inside the retry boundary.
      if (
        call.tool &&
        response.status === 200 &&
        response.headers.get('content-type')?.includes('application/json')
      ) {
        const bytes = await response.arrayBuffer()
        JSON.parse(new TextDecoder().decode(bytes))
        response = new Response(bytes, { headers: response.headers, status: response.status })
      }
    } catch (error) {
      if (error instanceof GammaError) {
        await response?.body?.cancel().catch(() => undefined)
        if (error instanceof GammaReceiptOnly) throw error
        if (call.tool) throw new GammaError(error.message + ' Keep request ID ' + call.id + '.')
        throw error
      }
      response = undefined
    }
    const decision = decideGammaReply(
      call,
      response?.status ?? (request.signal.aborted ? 'cancelled' : 'lost'),
      number
    )
    if (decision.kind === 'retry') return attempt(decision.request, 2)
    if (decision.kind === 'accept' && response) {
      if (current) operation.getStore()?.onReceipt?.(current)
      return response
    }
    await response?.body?.cancel().catch(() => undefined)
    throw new GammaError(decision.kind === 'stop' ? decision.message : changed)
  }
  return attempt(plan, 1)
}
