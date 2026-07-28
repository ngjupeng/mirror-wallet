import { useQuery } from "@tanstack/react-query";
import { getEvmBurner, readUsdcBalance } from "../lib/burner-evm";

/**
 * Polls the burner's real on-chain state.
 *
 * `gas` and `usdc` stay `undefined` until a read actually succeeds. Defaulting
 * them to 0n instead conflates "we have not looked yet" with "the wallet is
 * empty", which greys out the faucet button on a funded wallet the moment the
 * public RPC rate-limits us or a single poll fails.
 */
export function useEvmBalances() {
  const burner = getEvmBurner();

  const { data, refetch, isLoading, error } = useQuery({
    queryKey: ["evmBalances", burner.address],
    queryFn: async () => {
      const [usdc, gas] = await Promise.all([
        readUsdcBalance(burner.publicClient, burner.address),
        burner.publicClient.getBalance({ address: burner.address }),
      ]);
      return { usdc, gas };
    },
    refetchInterval: 10_000,
    // Otherwise the poll stops whenever the page loses focus and the panel
    // freezes mid-bridge.
    refetchIntervalInBackground: true,
    retry: 3,
  });

  return {
    address: burner.address,
    usdc: data?.usdc,
    gas: data?.gas,
    isLoading,
    error: error instanceof Error ? error.message : null,
    refetch,
  };
}
