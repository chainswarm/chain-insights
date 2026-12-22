import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { GammaError } from './identity.js'
import { decideReceipt, GammaReceiptOnly, type GammaReceipt } from './receipt.js'
import { readSelection } from './storage.js'
import { rateLimitedText, replyCode, retryAfter, type ServiceCode } from './service.js'
import { TEXT } from './session.js'

type Route = { kind: 'ordinary' } | { kind: 'gamma'; hotkey: string }
type Blocked = { kind: 'blocked'; message: string }
type Selection = { kind: 'unselected' } | Blocked | { kind: 'active'; session: { hotkey: string } }
type Retry = { tool: 'graph_query' | 'graph_query_batch'; id: string }
type Operation = {
  route?: Route
  retry?: Retry
  query?: { id: string; state: 'fresh' | 'sent' }
  stopped?: GammaError
  onReceipt?: (receipt: GammaReceipt) => void
}

const changed = 'Your payment method changed during this command. Run it again.'
const signIn = TEXT.signInAgain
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
  // A renewed sign-in of the same wallet keeps the route.
  if (prior && (prior.kind !== 'gamma' || prior.hotkey !== access.session.hotkey))
    return { kind: 'blocked', message: changed }
  return { kind: 'gamma', hotkey: access.session.hotkey }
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
  // Only prepaid credit counts. A purchase waiting for its credit keeps the other methods.
  return readSelection().then(
    (value) => value?.kind === 'prepaid',
    () => true
  )
}

export async function requireOrdinaryWallet(): Promise<void> {
  assertGraphOpen()
  if (!(await gammaSelected())) return
  throw new GammaError(
    'This device uses prepaid credit, so cia makes no USDC payment. To pay with USDC, run `cia credits off`.'
  )
}

function validateRetry(retry: { tool: string; id: string }): asserts retry is Retry {
  if (
    !['graph_query', 'graph_query_batch'].includes(retry.tool) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(retry.id)
  )
    throw new GammaError(
      'Use --gamma-request-id with the request ID cia printed and the same graph_query or graph_query_batch call.'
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
    throw new GammaError('A prepaid query must be one JSON MCP message. Nothing was charged.')
  }
  if (body !== null && (!message || typeof message !== 'object' || Array.isArray(message)))
    throw new GammaError('A prepaid query must be one JSON MCP message. Nothing was charged.')
  let tool: string | undefined
  let id = fresh
  if (message?.method === 'tools/call') {
    if (typeof message.params?.name !== 'string' || !message.params.name)
      throw new GammaError('A prepaid query needs an MCP tool name. Nothing was charged.')
    tool = message.params.name
    if (retry) {
      validateRetry(retry)
      if (retry.tool !== tool)
        throw new GammaError('Look up a request ID only with the tool that sent it. Nothing was charged.')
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

/** Pure. The text comes from the code of the reply, never from its prose. */
export function decideGammaReply(
  request: Planned,
  status: number | 'lost' | 'cancelled',
  attempt: 1 | 2,
  code: ServiceCode | null = null,
  wait: number | null = null
): Reply {
  if (
    status === 200 ||
    (!request.tool && typeof status === 'number' && status >= 200 && status < 300)
  )
    return { kind: 'accept' }
  if (status === 'lost' && request.kind === 'call' && attempt === 1)
    return { kind: 'retry', request }
  const keep = request.tool ? ' Keep request ID ' + request.id + '.' : ''
  const stop = (message: string) => ({ kind: 'stop', message }) as const
  if (request.kind === 'receipt-only')
    return stop('No charge was found for this request ID.' + keep + ' Do not run the query again to check a charge.')
  if (code === 'closed' || status === 404) return stop(TEXT.closed)
  // Before any sign-in text: a 429 is never "sign in again".
  if (code === 'rate_limited' || status === 429) return stop(rateLimitedText(wait))
  if (code === 'credit_used_up' || (status === 402 && code === null)) return stop(TEXT.usedUp)
  if (code === 'credit_held') return stop(TEXT.held)
  if (code === 'sign_in_required' || status === 401) return stop(TEXT.signInAgain)
  if (code === 'wrong_account' || status === 403) return stop(TEXT.otherWallet)
  if (code === 'bad_request' || status === 400) return stop('Chain Insights refused this request. Nothing was charged.')
  const lookup =
    request.tool && ['graph_query', 'graph_query_batch'].includes(request.tool)
      ? ' To look up the charge, repeat the same `cia mcp call` with --gamma-request-id ' + request.id + '.'
      : ''
  if (code === 'request_conflict' || status === 409)
    return stop('This request is still running or was already used.' + keep + ' Wait a minute.' + lookup)
  return stop(
    'The result of this prepaid query is not confirmed.' + keep + lookup + ' Do not run the investigation again to check a charge.'
  )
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

/** Only a lost tool response permits one retry. A terminal receipt never enters the SDK's row validator. */
export async function sendGammaRequest(request: Request, send: typeof fetch): Promise<Response> {
  const plan = planNextRequest(request.body ? await request.text() : null, request.headers)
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
        if (call.tool && !error.message.includes(call.id))
          throw new GammaError(error.message + ' Keep request ID ' + call.id + '.')
        throw error
      }
      response = undefined
    }
    const code = response && response.status >= 400 ? await replyCode(response.clone()) : null
    const decision = decideGammaReply(
      call,
      response?.status ?? (request.signal.aborted ? 'cancelled' : 'lost'),
      number,
      code,
      response && response.status === 429 ? retryAfter(response.headers) : null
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
