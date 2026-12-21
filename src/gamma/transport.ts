import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { GammaError } from './identity.js'
import { readSelection } from './storage.js'
import { FINAL_SPEND_WARNING } from './warning.js'

type Route = { kind: 'ordinary' } | { kind: 'gamma'; attempt: string }
type Blocked = { kind: 'blocked'; message: string }
type Selection = { kind: 'unselected' } | Blocked | { kind: 'active'; session: { attempt: string } }
type Retry = { tool: string; id: string }
type Operation = { route?: Route; retry?: Retry; stopped?: GammaError }

const changed =
  'The Gamma selection changed. Check cia gamma balance before starting another request.'
const signIn = 'Sign in with the paying hotkey. Run cia login --gamma.'
const operation = new AsyncLocalStorage<Operation>()

/** Pin the first choice for a workflow. Each new proxy tool call starts fresh. */
export function decideRoute(
  prior: Route | undefined,
  access: Selection,
  retry = false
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

export function withGraphOperation<T>(run: () => T): T {
  return operation.run({}, run)
}

export function claimGraphRoute<T extends Selection>(
  access: T
): asserts access is Exclude<T, Blocked> {
  const scope = operation.getStore()
  if (scope?.stopped) throw scope.stopped
  const route = decideRoute(scope?.route, access, !!scope?.retry)
  if (route.kind === 'blocked') throw new GammaError(route.message)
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

export async function requireOrdinaryWallet(): Promise<void> {
  if (await gammaSelected())
    throw new GammaError('Gamma is selected. Run cia gamma balance to check your credit.')
}

function validateRetry(retry: Retry) {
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
  if (!scope || scope.route || scope.retry) throw new GammaError(changed)
  const retry = { tool, id }
  validateRetry(retry)
  scope.retry = retry
}

type Planned = Readonly<{ body: string | null; headers: Headers; id: string; tool?: string }>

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
    'Cookie',
  ])
    headers.delete(header)
  headers.set('X-Chain-Insights-Payment', 'gamma')
  headers.set('Idempotency-Key', id)
  return { body, headers, id, tool }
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
  if (status === 'lost' && request.tool && attempt === 1) return { kind: 'retry', request }
  const reference = request.tool ? ' Keep request ID ' + request.id + '.' : ''
  if (status === 401) return { kind: 'stop', message: signIn + (attempt === 2 ? reference : '') }
  if (status === 402)
    return {
      kind: 'stop',
      message:
        FINAL_SPEND_WARNING +
        ' Run cia gamma balance. Verify the network, current publisher and paying hotkey. Follow the service instructions there to top up. Wait for the credit to appear before trying again.' +
        (attempt === 2 ? reference : ''),
    }
  const reason =
    status === 409
      ? 'That Gamma request is pending, closed or conflicts with an earlier call.'
      : status === 503
        ? 'Gamma is paused or unavailable.'
        : 'The Gamma result could not be confirmed.'
  if (!request.tool)
    return { kind: 'stop', message: reason + ' Run cia gamma balance to check the service.' }
  const check = ' Run cia gamma balance. Verify the original payer and publisher.' + reference
  const guidance =
    status === 409 || status === 503
      ? ' Wait for confirmation before starting another request.'
      : ['graph_query', 'graph_query_batch'].includes(request.tool)
        ? ' For a direct cia mcp call, repeat only the original command with --gamma-request-id ' +
          request.id +
          ' and identical arguments. A completed call returns its receipt.'
        : ''
  return {
    kind: 'stop',
    message: reason + check + guidance + ' Do not rerun an investigation to check a charge.',
  }
}

/** Only a lost tool response permits one transport retry. The SDK sees the original reply or its receipt. */
export async function sendGammaRequest(request: Request, send: typeof fetch): Promise<Response> {
  const plan = planGammaRequest(
    request.body ? await request.text() : null,
    request.headers,
    randomUUID(),
    operation.getStore()?.retry
  )
  async function attempt(call: Planned, number: 1 | 2): Promise<Response> {
    let response: Response | undefined
    try {
      response = await send(request.url, {
        method: request.method,
        signal: request.signal,
        headers: call.headers,
        body: call.body,
      })
      // The SDK treats 405 as the normal absence of an optional events stream.
      if (request.method === 'GET' && response.status === 405) return response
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
        if (number === 2) throw new GammaError(error.message + ' Keep request ID ' + call.id + '.')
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
    if (decision.kind === 'accept' && response) return response
    await response?.body?.cancel().catch(() => undefined)
    throw new GammaError(decision.kind === 'stop' ? decision.message : changed)
  }
  return attempt(plan, 1)
}
