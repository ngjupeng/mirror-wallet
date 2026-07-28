/**
 * Demo config. One token, one chain, no pickers.
 *
 * The asymmetry that matters: the "same" USDC is 18 decimals on the EVM side
 * (Epoch's mock ERC-20) and 6 decimals on the Miden side (faucet). Every
 * display path has to know which side it is rendering.
 */

import { baseSepolia } from "viem/chains";

export const MIRROR_CHAIN = baseSepolia;
export const MIRROR_CHAIN_ID = baseSepolia.id; // 84532

/** Epoch mock USDC. Same address on every Epoch testnet chain. 18 decimals. */
export const EVM_USDC = {
  address: "0x2BB4FfD7E2c6D432b697554Efd77fA13bdbefd69" as const,
  symbol: "USDC",
  decimals: 18,
} as const;

/** Miden USDC faucet. 6 decimals. Source: the faucet→decimals map. */
export const MIDEN_USDC = {
  faucetId: "0xfc90f0f4da30e51168453b60eafed7",
  symbol: "USDC",
  decimals: 6,
} as const;

/**
 * Floor we ask the solver to clear, expressed as a discount on what we hold.
 *
 * This is our policy, not Epoch's: `minTokenOut` is a minimum, and the solver
 * quotes whatever input it needs to clear it. The solver's own spread is not
 * configurable and the quote does not itemize it, so some loss per hop is
 * unavoidable.
 *
 * Do not tighten this without testing. At 150 the quote still returned, the
 * Compact deposit still went through, and then SIO rejected the intent with a
 * 400 — stranding the deposit, because the deposit happens BEFORE the intent is
 * accepted. 300 is the value that has actually settled.
 */
export const RECEIVE_SLIPPAGE_BPS = 300n;

export const BPS_DENOMINATOR = 10_000n;

/** Rescale a base-unit amount between the two sides' decimals. */
export function rescale(
  amount: bigint,
  fromDecimals: number,
  toDecimals: number,
): bigint {
  if (fromDecimals === toDecimals) return amount;
  if (fromDecimals > toDecimals) {
    return amount / 10n ** BigInt(fromDecimals - toDecimals);
  }
  return amount * 10n ** BigInt(toDecimals - fromDecimals);
}

export const EVM_TO_MIDEN = (amount: bigint) =>
  rescale(amount, EVM_USDC.decimals, MIDEN_USDC.decimals);

export const MIDEN_TO_EVM = (amount: bigint) =>
  rescale(amount, MIDEN_USDC.decimals, EVM_USDC.decimals);
