import { createPublicClient, createWalletClient, http, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ERC20_ABI } from "./burner-evm";
import { EVM_USDC, MIRROR_CHAIN } from "../constants/mirror";

/**
 * Optional treasury that mints test USDC straight to a visitor.
 *
 * Why this exists: with per-visitor wallets, a new visitor has no ETH, so they
 * cannot call `mint()` themselves. Everything after that point is gasless — the
 * Epoch relay pays for receiving, and sending never needed gas — so this one
 * step is the only thing standing between a stranger and a working demo.
 *
 * SECURITY: `VITE_FAUCET_PK` is inlined into the client bundle, so anyone who
 * opens devtools can read it and drain whatever it holds. Only ever put a
 * throwaway key with a small amount of testnet ETH here. It mints rather than
 * transfers, so it never needs to hold USDC — the mock token's `mint()` is
 * permissionless.
 */
const FAUCET_PK = import.meta.env.VITE_FAUCET_PK as string | undefined;

export const FAUCET_ENABLED = /^0x[0-9a-fA-F]{64}$/.test(FAUCET_PK ?? "");

const DRIP = parseUnits("25", EVM_USDC.decimals);
const CLAIMED_KEY = "miden-mirror:faucet-claimed";

/** Client-side only. Stops double taps, not a determined visitor. */
export function hasClaimed(address: string): boolean {
  try {
    return localStorage.getItem(CLAIMED_KEY) === address.toLowerCase();
  } catch {
    return false;
  }
}

export async function dripUsdc(to: `0x${string}`): Promise<`0x${string}`> {
  if (!FAUCET_ENABLED) throw new Error("Faucet is not configured");

  const transport = http();
  const account = privateKeyToAccount(FAUCET_PK as `0x${string}`);
  const wallet = createWalletClient({
    account,
    chain: MIRROR_CHAIN,
    transport,
  });
  const publicClient = createPublicClient({
    chain: MIRROR_CHAIN,
    transport,
  });

  const gas = await publicClient.getBalance({ address: account.address });
  if (gas === 0n) {
    throw new Error("Faucet is out of gas. Top up the treasury address.");
  }

  const hash = await wallet.writeContract({
    account,
    chain: MIRROR_CHAIN,
    address: EVM_USDC.address,
    abi: ERC20_ABI,
    functionName: "mint",
    args: [to, DRIP],
  });
  await publicClient.waitForTransactionReceipt({ hash, confirmations: 1 });

  try {
    localStorage.setItem(CLAIMED_KEY, to.toLowerCase());
  } catch {
    // Non-fatal: the guard is a courtesy, not a control.
  }
  return hash;
}
