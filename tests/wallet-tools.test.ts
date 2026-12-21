import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { privateKeyToAccount } from 'viem/accounts'
import jsQR from 'jsqr'

const readContractMock = vi.hoisted(() => vi.fn())
// Every signing method of every local account, spied: the top-up view must
// never reach one.
const signSpies = vi.hoisted(() => ({
  sign: vi.fn(),
  signAuthorization: vi.fn(),
  signMessage: vi.fn(),
  signTransaction: vi.fn(),
  signTypedData: vi.fn(),
}))

vi.mock('viem/accounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('viem/accounts')>()
  return {
    ...actual,
    privateKeyToAccount: vi.fn((key: `0x${string}`) => {
      const account = actual.privateKeyToAccount(key) as unknown as Record<string, unknown>
      for (const [name, spy] of Object.entries(signSpies)) {
        const original = account[name]
        if (typeof original !== 'function') continue
        spy.mockImplementation((...args: unknown[]) => (original as Function)(...args))
        account[name] = spy
      }
      return account
    }),
  }
})
const getBalanceMock = vi.hoisted(() => vi.fn())
const writeContractMock = vi.hoisted(() => vi.fn())
const waitForTransactionReceiptMock = vi.hoisted(() => vi.fn())

vi.mock('viem', async (importOriginal) => {
  const actual = await importOriginal<typeof import('viem')>()
  return {
    ...actual,
    createPublicClient: vi.fn(() => ({
      readContract: readContractMock,
      getBalance: getBalanceMock,
      waitForTransactionReceipt: waitForTransactionReceiptMock,
    })),
    createWalletClient: vi.fn(() => ({ writeContract: writeContractMock })),
    http: vi.fn((url: string) => ({ url })),
  }
})

describe('wallet tools', () => {
  let fakeHome: string
  let prevHome: string | undefined

  beforeEach(async () => {
    vi.clearAllMocks()
    waitForTransactionReceiptMock.mockResolvedValue({ status: 'success' })
    writeContractMock.mockResolvedValue('0xapproval')
    fakeHome = join(
      tmpdir(),
      `ci-wallet-tools-test-${Date.now()}-${Math.random().toString(36).slice(2)}`
    )
    await mkdir(join(fakeHome, '.chain-insights'), { recursive: true })
    prevHome = process.env['HOME']
    process.env['HOME'] = fakeHome
  })

  afterEach(async () => {
    process.env['HOME'] = prevHome
    await rm(fakeHome, { recursive: true, force: true })
  })

  it('derives the local payment wallet address from the encrypted private key', async () => {
    const { encryptKey } = await import('../src/wallet/index.js')
    const { getWalletAccount } = await import('../src/wallet/tools.js')
    const privateKey = '0x0000000000000000000000000000000000000000000000000000000000000001'

    await encryptKey(privateKey)

    const account = await getWalletAccount()

    expect(account.privateKey).toBe(privateKey)
    expect(account.address).toBe(privateKeyToAccount(privateKey).address)
  })

  it('reads and formats the Base USDC balance', async () => {
    const { getBalanceUsdc } = await import('../src/wallet/tools.js')
    const { http } = await import('viem')
    readContractMock.mockResolvedValueOnce(1_234_567n)

    const balance = await getBalanceUsdc('0x0000000000000000000000000000000000000001')

    expect(balance).toBe('1.234567')
    expect(http).toHaveBeenCalledWith('https://mainnet.base.org')
    expect(readContractMock).toHaveBeenCalledWith(
      expect.objectContaining({
        address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        functionName: 'balanceOf',
        args: ['0x0000000000000000000000000000000000000001'],
      })
    )
  })

  it('reads and formats the Base ETH balance for gas', async () => {
    const { getBalanceEth } = await import('../src/wallet/tools.js')
    getBalanceMock.mockResolvedValueOnce(100_000_000_000_000n)

    const balance = await getBalanceEth('0x0000000000000000000000000000000000000001')

    expect(balance).toBe('0.0001')
    expect(getBalanceMock).toHaveBeenCalledWith({
      address: '0x0000000000000000000000000000000000000001',
    })
  })

  it('falls back across public Base RPC endpoints before returning unknown', async () => {
    const { getBalanceUsdc } = await import('../src/wallet/tools.js')
    const { http } = await import('viem')
    readContractMock.mockRejectedValueOnce(new Error('forbidden')).mockResolvedValueOnce(2_000_000n)

    const balance = await getBalanceUsdc('0x0000000000000000000000000000000000000001')

    expect(balance).toBe('2')
    expect(http).toHaveBeenNthCalledWith(1, 'https://mainnet.base.org')
    expect(http).toHaveBeenNthCalledWith(2, 'https://base-rpc.publicnode.com')
  })

  it('renders operator-friendly balance text', async () => {
    const { formatWalletBalance } = await import('../src/wallet/tools.js')

    expect(formatWalletBalance('0xabc', '2.500000', '0.0001')).toContain('Payment wallet: 0xabc')
    expect(formatWalletBalance('0xabc', '2.500000', '0.0001')).toContain('USDC on Base: 2.500000')
    expect(formatWalletBalance('0xabc', '2.500000', '0.0001')).toContain('Gas on Base: 0.0001 ETH')
    expect(formatWalletBalance('0xabc', '2.500000', '0.0001')).toContain('Payment network: Base')
    expect(formatWalletBalance('0xabc', '2.500000', '0.0001')).toContain(
      'Base ETH is used only for one-time payment setup gas.'
    )
    expect(formatWalletBalance('0xabc', '2.500000', '0.0001')).not.toContain('Network: Base')
    expect(formatWalletBalance('0xabc', '2.500000', '0.0001')).not.toContain('Permit2')
    expect(formatWalletBalance('0xabc', '2.500000', '0.0001')).not.toContain('approval')
    expect(formatWalletBalance('0xabc', '2.500000', '0.0001')).not.toContain('Capacity:')
    expect(formatWalletBalance('0xabc', '2.500000', '0.0001')).not.toContain('tool calls')
  })

  it('builds structured wallet balance facts', async () => {
    const { formatWalletBalanceResult, getWalletBalanceResult } =
      await import('../src/wallet/tools.js')
    readContractMock.mockResolvedValueOnce(2_500_000n)
    getBalanceMock.mockResolvedValueOnce(100_000_000_000_000n)

    const result = await getWalletBalanceResult({
      address: '0x0000000000000000000000000000000000000001',
      privateKey: '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
    })

    expect(result).toMatchObject({
      schema: 'chain-insights.result.v1',
      tool: 'account_wallet_balance',
      hint: null,
      facts: {
        wallet: {
          address: '0x0000000000000000000000000000000000000001',
          payment_network: 'base',
          payment_network_display: 'Base',
          chain_id: 8453,
          token: 'USDC',
          token_balance: '2.5',
          gas_token: 'ETH',
          gas_balance: '0.0001',
        },
      },
    })
    expect(formatWalletBalanceResult(result)).toContain('Payment network: Base')
  })

  it('reads and formats the Base USDC payment approval allowance', async () => {
    const { getPaymentApprovalUsdc } = await import('../src/wallet/tools.js')
    readContractMock.mockResolvedValueOnce(1_000_000n)

    const approval = await getPaymentApprovalUsdc('0x0000000000000000000000000000000000000001')

    expect(approval).toBe('1')
    expect(readContractMock).toHaveBeenCalledWith(
      expect.objectContaining({
        address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        functionName: 'allowance',
        args: [
          '0x0000000000000000000000000000000000000001',
          '0x000000000022D473030F116dDEE9F6B43aC78BA3',
        ],
      })
    )
  })

  it('prepares the wallet by sending one capped payment approval when needed', async () => {
    const { prepareWalletForPaidCalls } = await import('../src/wallet/tools.js')
    const account = {
      address: '0x0000000000000000000000000000000000000001' as const,
      privateKey: '0x0000000000000000000000000000000000000000000000000000000000000001' as const,
    }
    readContractMock
      .mockResolvedValueOnce(2_000_000n)
      .mockResolvedValueOnce(0n)
      .mockResolvedValueOnce(0n)
      .mockResolvedValueOnce(1_000_000n)
    getBalanceMock.mockResolvedValueOnce(100_000_000_000_000n)

    const result = await prepareWalletForPaidCalls({ account })

    expect(result.approval).toMatchObject({ status: 'approved', txHash: '0xapproval' })
    expect(result.readiness.ready).toBe(true)
    expect(writeContractMock).toHaveBeenCalledWith(
      expect.objectContaining({
        address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        functionName: 'approve',
        args: ['0x000000000022D473030F116dDEE9F6B43aC78BA3', 1_000_000n],
      })
    )
  })

  it('stops on an unknown allowance and never resubmits after an uncertain receipt', async () => {
    const { runApproval } = await import('../src/wallet/allowance.js')
    const receipts: string[] = []
    let submissions = 0
    const service = {
      submit: async () => { submissions++; return '0x1234' as const },
      confirm: async (hash: string) => { receipts.push(hash); throw new Error('timeout') },
      read: async () => 1n,
    }
    await expect(runApproval(null, 5n, service)).rejects.toThrow(/allowance/)
    expect(await runApproval(20n, 5n, service)).toMatchObject({
      status: 'already_ready', paymentApprovalUnits: 20n,
    })
    expect(submissions).toBe(0)
    await expect(runApproval(1n, 5n, service)).rejects.toThrow(/unconfirmed/)
    expect(submissions).toBe(1)
    expect(receipts).toEqual(['0x1234'])
    await expect(runApproval(1n, 5n, { ...service, confirm: async () => 'reverted' as const }))
      .rejects.toThrow(/reverted/)
    expect(submissions).toBe(2)
    await expect(runApproval(1n, 5n, {
      ...service,
      submit: async () => { submissions++; throw new Error('lost response') },
    })).rejects.toThrow(/unconfirmed/)
    expect(submissions).toBe(3)
    expect(receipts).toHaveLength(1)
    await expect(runApproval(1n, 5n, {
      ...service,
      confirm: async () => 'success' as const,
      read: async () => null,
    })).rejects.toThrow(/confirmed.*cia wallet approval/)
    expect(submissions).toBe(4)
    await expect(runApproval(1n, 5n, {
      ...service,
      confirm: async () => 'success' as const,
      read: async () => 5n,
    })).resolves.toMatchObject({ status: 'approved', paymentApprovalUnits: 5n })
    expect(submissions).toBe(5)
  })

  it('renders wallet readiness without exposing payment approval mechanics', async () => {
    const { formatWalletReadiness } = await import('../src/wallet/tools.js')

    const text = formatWalletReadiness(
      {
        address: '0x0000000000000000000000000000000000000001',
        balanceUsdc: '2',
        balanceEth: '0.0001',
        paymentApprovalUsdc: '1',
        paymentApprovalUnits: 1_000_000n,
        minimumApprovalUnits: 1_000_000n,
        hasUsdc: true,
        hasGas: true,
        hasPaymentApproval: true,
        needsPaymentApproval: false,
        ready: true,
        nextSteps: [],
      },
      {
        status: 'approved',
        txHash: '0xapproval',
        paymentApprovalUnits: 1_000_000n,
        minimumApprovalUnits: 1_000_000n,
      }
    )

    expect(text).toContain('Ready for paid Chain Insights Graph calls')
    expect(text).toContain('Payment setup: ready')
    expect(text).not.toContain('Permit2')
    expect(text).not.toContain('approval')
    expect(text).not.toContain('0xapproval')
    expect(text).not.toContain('transaction')
  })

  it('renders action-needed wallet readiness as one-time setup', async () => {
    const { formatWalletReadiness } = await import('../src/wallet/tools.js')

    const text = formatWalletReadiness({
      address: '0x0000000000000000000000000000000000000001',
      balanceUsdc: '0.99',
      balanceEth: '0.0001',
      paymentApprovalUsdc: '0.99',
      paymentApprovalUnits: 990_000n,
      minimumApprovalUnits: 1_000_000n,
      hasUsdc: true,
      hasGas: true,
      hasPaymentApproval: false,
      needsPaymentApproval: true,
      ready: false,
      nextSteps: ['Check your USDC allowance with `cia wallet approval`.'],
    })

    expect(text).toContain('Action needed before paid Chain Insights Graph calls')
    expect(text).toContain('Payment setup: needs one-time setup')
    expect(text).not.toContain('Permit2')
    expect(text).toContain('cia wallet approval')
    expect(text).not.toContain('0.99 / 1')
  })

  it('builds top-up metadata for MCP and CLI output', async () => {
    const { buildTopupInfo } = await import('../src/wallet/tools.js')

    const info = buildTopupInfo('0xabc', 'http://127.0.0.1:4500')

    expect(info).toEqual(
      expect.objectContaining({
        wallet_address: '0xabc',
        network: 'Base',
        token: 'USDC',
        topup_url: 'http://127.0.0.1:4500',
      })
    )
  })

  it('refuses an auto-approval above the ceiling without touching the chain', async () => {
    const { prepareWalletForPaidCalls, DEFAULT_MAX_AUTO_APPROVAL_UNITS } =
      await import('../src/wallet/tools.js')
    const account = {
      address: '0x0000000000000000000000000000000000000001' as const,
      privateKey: '0x0000000000000000000000000000000000000000000000000000000000000001' as const,
    }

    await expect(
      prepareWalletForPaidCalls({
        account,
        minimumApprovalUnits: DEFAULT_MAX_AUTO_APPROVAL_UNITS + 1n,
        maxApprovalUnits: DEFAULT_MAX_AUTO_APPROVAL_UNITS,
      })
    ).rejects.toThrow(/exceeds the automatic payment-approval ceiling/)

    // No RPC reads and, crucially, no on-chain approve is submitted.
    expect(readContractMock).not.toHaveBeenCalled()
    expect(writeContractMock).not.toHaveBeenCalled()
  })

  it('approves an endpoint amount at or below the ceiling', async () => {
    const { prepareWalletForPaidCalls, DEFAULT_MAX_AUTO_APPROVAL_UNITS } =
      await import('../src/wallet/tools.js')
    const account = {
      address: '0x0000000000000000000000000000000000000001' as const,
      privateKey: '0x0000000000000000000000000000000000000000000000000000000000000001' as const,
    }
    readContractMock
      .mockResolvedValueOnce(2_000_000n) // balanceOf → 2 USDC
      .mockResolvedValueOnce(0n) // allowance (readiness)
      .mockResolvedValueOnce(0n) // allowance (pre-approve check)
      .mockResolvedValueOnce(2_000_000n) // allowance (post-approve)
    getBalanceMock.mockResolvedValueOnce(100_000_000_000_000n)

    const result = await prepareWalletForPaidCalls({
      account,
      minimumApprovalUnits: 2_000_000n,
      maxApprovalUnits: DEFAULT_MAX_AUTO_APPROVAL_UNITS,
    })

    expect(result.approval).toMatchObject({ status: 'approved' })
    expect(writeContractMock).toHaveBeenCalledWith(
      expect.objectContaining({
        functionName: 'approve',
        args: ['0x000000000022D473030F116dDEE9F6B43aC78BA3', 2_000_000n],
      })
    )
  })

  it('resolveMaxAutoApprovalUnits honors a valid env override and rejects a bad one', async () => {
    const { resolveMaxAutoApprovalUnits, DEFAULT_MAX_AUTO_APPROVAL_UNITS } =
      await import('../src/wallet/tools.js')

    expect(resolveMaxAutoApprovalUnits({})).toBe(DEFAULT_MAX_AUTO_APPROVAL_UNITS)
    expect(resolveMaxAutoApprovalUnits({ CHAIN_INSIGHTS_MAX_AUTO_APPROVAL_USDC: '25' })).toBe(
      25_000_000n
    )
    expect(() =>
      resolveMaxAutoApprovalUnits({ CHAIN_INSIGHTS_MAX_AUTO_APPROVAL_USDC: '-1' })
    ).toThrow()
  })

  describe('top-up view (ui://chain-insights/topup)', () => {
    type RegisteredCall = [string, ...unknown[]]
    function fakeServer() {
      const tools: RegisteredCall[] = []
      const resources: RegisteredCall[] = []
      return {
        tools,
        resources,
        server: {
          registerTool: vi.fn((...args: RegisteredCall) => tools.push(args)),
          registerResource: vi.fn((...args: RegisteredCall) => resources.push(args)),
        },
      }
    }

    function decodeQr(modules: number[][]): string | null {
      const quiet = 4
      const scale = 6
      const side = (modules.length + quiet * 2) * scale
      const pixels = new Uint8ClampedArray(side * side * 4).fill(255)
      for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
          const row = Math.floor(y / scale) - quiet
          const col = Math.floor(x / scale) - quiet
          if (modules[row]?.[col] !== 1) continue
          const i = (y * side + x) * 4
          pixels[i] = pixels[i + 1] = pixels[i + 2] = 0
        }
      }
      return jsQR(pixels, side, side)?.data ?? null
    }

    it('shows the wallet address, its QR code, Base Mainnet and USDC, and signs or sends nothing', async () => {
      const { encryptKey } = await import('../src/wallet/index.js')
      const tools = await import('../src/wallet/tools.js')
      const { registerTopupView, TOPUP_VIEW_URI, qrModulesSource } =
        await import('../src/wallet/mcp-proxy/topup-server.js')
      const viem = await import('viem')
      const walletSpies = [
        vi.spyOn(tools, 'approvePaymentAllowance'),
        vi.spyOn(tools, 'prepareWalletForPaidCalls'),
      ]
      const privateKey = '0x0000000000000000000000000000000000000000000000000000000000000001'
      await encryptKey(privateKey)
      const address = actualAddress(privateKey)

      const { server, tools: registeredTools, resources } = fakeServer()
      await registerTopupView(server as never, {
        walletAddress: async () => (await tools.getWalletAccount()).address,
      })

      const [name, config, handler] = registeredTools[0] as [
        string,
        Record<string, unknown>,
        Function,
      ]
      expect(name).toBe('account_wallet_topup')
      expect(config._meta).toMatchObject({
        ui: { resourceUri: TOPUP_VIEW_URI },
        'ui/resourceUri': TOPUP_VIEW_URI,
      })
      expect(config.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false })

      const result = await handler({}, {})
      expect(result.isError).toBe(false)
      expect(result.content[0].text).toContain(address)
      expect(result.content[0].text).toContain('Base Mainnet')
      expect(result.content[0].text).toContain('USDC')
      expect(result.structuredContent.facts.topup).toMatchObject({
        wallet_address: address,
        network_display: 'Base Mainnet',
        chain_id: 8453,
        token: 'USDC',
      })

      const [resourceName, resourceUri, metadata, read] = resources[0] as [
        string,
        string,
        Record<string, unknown>,
        Function,
      ]
      expect(resourceName).toBe('Chain Insights wallet top-up')
      expect(resourceUri).toBe(TOPUP_VIEW_URI)
      expect(metadata).toMatchObject({
        mimeType: 'text/html;profile=mcp-app',
        description: expect.stringContaining('wallet address and its QR code'),
        _meta: { ui: { prefersBorder: false } },
      })
      const resource = await read(new URL(TOPUP_VIEW_URI), {})
      const content = resource.contents[0]
      expect(content.mimeType).toBe('text/html;profile=mcp-app')
      const html = content.text as string

      // Both themes, chosen by Claude's hostContext.theme.
      expect(html).toContain("html[data-theme='dark']")
      expect(html).toContain('applyDocumentTheme(context.theme)')
      expect(html).toContain('onhostcontextchanged')
      // The view itself holds no wallet, payment or network code.
      const viewScript = html.slice(html.lastIndexOf('<script type="module">'))
      expect(viewScript).not.toMatch(
        /fetch\(|XMLHttpRequest|WebSocket|sign[A-Z]|sendTransaction|writeContract|eth_send|callServerTool/
      )

      // The QR source the view inlines works on its own and encodes the address.
      const inlined = new Function(`return ${qrModulesSource()}`)() as (text: string) => number[][]
      expect(viewScript).toContain(qrModulesSource())
      expect(decodeQr(inlined(address))).toBe(address)

      for (const spy of walletSpies) expect(spy).not.toHaveBeenCalled()
      for (const spy of Object.values(signSpies)) expect(spy).not.toHaveBeenCalled()
      expect(viem.createWalletClient).not.toHaveBeenCalled()
      expect(writeContractMock).not.toHaveBeenCalled()
    })

    it('names cia wallet create when no wallet exists', async () => {
      const { registerTopupView } = await import('../src/wallet/mcp-proxy/topup-server.js')
      const { server, tools: registeredTools, resources } = fakeServer()
      await registerTopupView(server as never, { walletAddress: async () => null })

      const handler = registeredTools[0]![2] as Function
      const result = await handler({}, {})
      expect(result.isError).toBe(false)
      expect(result.content[0].text).toContain('cia wallet create')
      expect(result.structuredContent.facts).toEqual({ wallet_configured: false, topup: null })

      const read = resources[0]![3] as Function
      const html = (await read(new URL('ui://chain-insights/topup'), {})).contents[0].text
      expect(html).toContain('No payment wallet yet')
      expect(html).toContain('cia wallet create')
      expect(signSpies.signTypedData).not.toHaveBeenCalled()
    })

    it('reports an unreadable wallet as an error, not as a missing one', async () => {
      const { registerTopupView } = await import('../src/wallet/mcp-proxy/topup-server.js')
      const { server, tools: registeredTools } = fakeServer()
      await registerTopupView(server as never, {
        walletAddress: async () => {
          throw new Error('Wallet decryption failed.')
        },
      })
      const result = await (registeredTools[0]![2] as Function)({}, {})
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('Wallet decryption failed.')
    })
  })
})

function actualAddress(privateKey: `0x${string}`): string {
  return privateKeyToAccount(privateKey).address
}
