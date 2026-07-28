import { useEffect, useReducer } from "react";
import type { WalletClient } from "viem";
import type { EpochIntentSDK } from "@epoch-protocol/epoch-intents-sdk";
import { getEvmBurner } from "./burner-evm";

export const EPOCH_API_BASE_URL: string =
  import.meta.env.VITE_ALLOCATOR_URL || "https://testnet-dev.epochprotocol.xyz";

const sdkCache = new Map<string, EpochIntentSDK>();

/**
 * Instantiate `EpochIntentSDK` against the burner wallet.
 *
 * `chainIdOverride` rewrites `walletClient.chain.id` before handing the client
 * to the SDK. Miden→EVM passes `MIDEN_VIRTUAL_CHAIN_ID` so `solveIntent`
 * resolves the Miden arbiter rather than the wallet's EVM arbiter; EVM→Miden
 * and status polling leave the real chain intact.
 *
 * Unlike the wagmi version this is derived from, the burner never changes
 * identity, so an SDK can be cached by override alone and read during render.
 */
export function useEpochSdk(chainIdOverride?: number): EpochIntentSDK | null {
  const key = String(chainIdOverride ?? "native");
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (sdkCache.has(key)) return;
    let cancelled = false;

    void import("@epoch-protocol/epoch-intents-sdk")
      .then(({ EpochIntentSDK: SDK }) => {
        const burner = getEvmBurner();
        const client: WalletClient =
          chainIdOverride == null
            ? burner.walletClient
            : {
                ...burner.walletClient,
                chain: { ...burner.walletClient.chain, id: chainIdOverride },
              };
        sdkCache.set(
          key,
          new SDK({
            apiBaseUrl: EPOCH_API_BASE_URL,
            walletClient: client,
            // The burner is a local (private-key) account, so SIO can relay its
            // EIP-7702 authorization and pay for Compact deposits. Without this
            // every visitor would need Base Sepolia ETH before they could
            // receive anything.
            allowGaslessSmartAccount: true,
            gaslessDefault: true,
          }),
        );
        if (!cancelled) rerender();
      })
      .catch((err: unknown) => {
        console.error("[Epoch] SDK load failed:", err);
      });

    return () => {
      cancelled = true;
    };
  }, [key, chainIdOverride]);

  return sdkCache.get(key) ?? null;
}
