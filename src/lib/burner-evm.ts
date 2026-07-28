import {
  createPublicClient,
  createWalletClient,
  fallback,
  http,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { MIRROR_CHAIN, EVM_USDC } from "../constants/mirror";

const PK_STORAGE_KEY = "miden-mirror:evm-pk";

const isPrivateKey = (v: string | null | undefined): v is Hex =>
  !!v && /^0x[0-9a-fA-F]{64}$/.test(v);

/**
 * Burner key, pinned by `VITE_BURNER_PK` when set, otherwise generated into
 * localStorage.
 *
 * The env pin exists because clearing browser storage regenerates the burner
 * and strands whatever the old address was funded with. That is cheap on
 * testnet and infuriating in the middle of a demo.
 *
 * This is a testnet toy holding mock tokens with a permissionless mint, so the
 * key is worth nothing. Do not reuse this pattern anywhere real.
 */
export function loadOrCreateEvmPrivateKey(): Hex {
  const pinned = import.meta.env.VITE_BURNER_PK as string | undefined;
  if (isPrivateKey(pinned)) return pinned;

  const existing = localStorage.getItem(PK_STORAGE_KEY);
  if (isPrivateKey(existing)) return existing;

  const fresh = generatePrivateKey();
  localStorage.setItem(PK_STORAGE_KEY, fresh);
  return fresh;
}

/**
 * True when the key came from `VITE_BURNER_PK`.
 *
 * Worth surfacing, because a pinned key is shared by every browser that opens
 * the app and each one auto-mirrors independently. Two clients then race for
 * the same inbound deposit, and the loser reports an RPC error that looks like
 * a bridge bug but is really two wallets fighting over one nonce.
 */
export const IS_PINNED_BURNER = /^0x[0-9a-fA-F]{64}$/.test(
  (import.meta.env.VITE_BURNER_PK as string | undefined) ?? "",
);

export function resetEvmBurner(): void {
  localStorage.removeItem(PK_STORAGE_KEY);
}

/**
 * Inferred rather than declared. Annotating these as viem's bare `PublicClient`
 * drops the chain generic, and the chain-specific block formatters then fail to
 * unify with the ones `baseSepolia` brings in.
 */
export type EvmBurner = ReturnType<typeof createEvmBurner>;

/**
 * Read/write endpoints, tried in order.
 *
 * A single public RPC is not enough. `sepolia.base.org` throttles under the
 * polling this app does, and a throttled `eth_estimateGas` surfaces as viem's
 * `RPC Request failed` — which kills a whole mirror leg for reasons that have
 * nothing to do with the bridge. Set `VITE_BASE_RPC_URL` to put a keyed
 * endpoint in front of the public ones.
 */
const RPC_URLS = [
  import.meta.env.VITE_BASE_RPC_URL as string | undefined,
  "https://base-sepolia-rpc.publicnode.com",
  "https://base-sepolia.gateway.tenderly.co",
  "https://base-sepolia.drpc.org",
  "https://sepolia.base.org",
].filter((url): url is string => !!url);

export function createEvmBurner() {
  const account = privateKeyToAccount(loadOrCreateEvmPrivateKey());
  const transport = fallback(
    RPC_URLS.map((url) => http(url, { retryCount: 2, timeout: 20_000 })),
    // No ranking: ranking probes every endpoint on a timer, which is more
    // traffic, and the order here is already deliberate.
    { rank: false, retryCount: 1 },
  );
  const publicClient = createPublicClient({
    chain: MIRROR_CHAIN,
    transport,
  });

  const walletClient = createWalletClient({
    account,
    chain: MIRROR_CHAIN,
    transport,
  }).extend((client) => ({
    /**
     * Replace viem's EIP-7966 `eth_sendRawTransactionSync` with plain send plus
     * a receipt poll.
     *
     * The Epoch SDK calls `sendTransactionSync({ timeout: 180_000 })` on every
     * EVM-collateral leg, and the value is hardcoded, not configurable. Base
     * Sepolia's public RPC caps the sync timeout at 6s and rejects anything
     * larger outright:
     *
     *   -32602  time out too long, timeout: 180000 ms, max: 6000 ms
     *
     * so every deposit fails before it is broadcast. Sending normally and
     * waiting for the receipt is equivalent and works on any RPC.
     */
    async sendTransactionSync(args: Record<string, unknown>) {
      const { timeout, throwOnReceiptRevert, ...rest } = args;
      const hash = await client.sendTransaction(
        rest,
      );
      const receipt = await publicClient.waitForTransactionReceipt({
        hash,
        timeout: typeof timeout === "number" ? timeout : undefined,
        // The public RPC is load balanced, so a freshly mined approve is not
        // yet visible to whichever node serves the next estimateGas. One
        // confirmation is not enough; the deposit reverts in simulation.
        confirmations: 2,
      });
      if (throwOnReceiptRevert && receipt.status === "reverted") {
        throw new Error(`Transaction ${hash} reverted`);
      }
      return receipt;
    },
  }));

  return { address: account.address, walletClient, publicClient };
}

let cached: EvmBurner | null = null;

/** There is exactly one burner per browser, so no context is needed. */
export function getEvmBurner(): EvmBurner {
  if (!cached) cached = createEvmBurner();
  return cached;
}

export const ERC20_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
  {
    // Epoch's mock token has no owner() and no access control, so anyone can
    // call this. Verified against the deployed bytecode on Base Sepolia.
    type: "function",
    name: "mint",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "event",
    name: "Transfer",
    inputs: [
      { name: "from", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "value", type: "uint256", indexed: false },
    ],
  },
] as const;

export async function readUsdcBalance(
  publicClient: EvmBurner["publicClient"],
  address: `0x${string}`,
): Promise<bigint> {
  return publicClient.readContract({
    address: EVM_USDC.address,
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: [address],
  });
}

/**
 * The Compact, at its canonical vanity address (same on every chain it is
 * deployed to). Read off the deposit calldata the Epoch SDK builds.
 */
export const THE_COMPACT = "0x00000000000000171ede64904551eeDF3C6C9788" as const;

const MAX_UINT256 = (1n << 256n) - 1n;

/**
 * Approve The Compact once, for everything.
 *
 * The SDK otherwise emits an approve for the exact deposit amount on every
 * single leg, and the deposit that follows it is gas-estimated against an
 * allowance the RPC has not caught up to yet. Approving once up front makes the
 * steady-state path a single transaction and removes the race entirely.
 *
 * Costs gas, so it is skipped on the gasless path: the relay batches the
 * approve with the deposit, and a visitor with no ETH could not send it anyway.
 */
export async function ensureCompactAllowance(
  burner: EvmBurner,
  needed: bigint,
): Promise<void> {
  const current = await burner.publicClient.readContract({
    address: EVM_USDC.address,
    abi: ERC20_ABI,
    functionName: "allowance",
    args: [burner.address, THE_COMPACT],
  });
  if (current >= needed) return;

  const hash = await burner.walletClient.writeContract({
    account: burner.walletClient.account,
    chain: MIRROR_CHAIN,
    address: EVM_USDC.address,
    abi: ERC20_ABI,
    functionName: "approve",
    args: [THE_COMPACT, MAX_UINT256],
  });
  await burner.publicClient.waitForTransactionReceipt({
    hash,
    confirmations: 2,
  });
}

/** Self-serve funding. Needs Base Sepolia ETH for gas. */
export async function mintUsdc(
  burner: EvmBurner,
  amount: bigint,
): Promise<Hex> {
  const hash = await burner.walletClient.writeContract({
    account: burner.walletClient.account,
    chain: MIRROR_CHAIN,
    address: EVM_USDC.address,
    abi: ERC20_ABI,
    functionName: "mint",
    args: [burner.address, amount],
  });
  await burner.publicClient.waitForTransactionReceipt({ hash });
  return hash;
}
