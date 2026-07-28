import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ensureBurnerAccount, readMidenBalance } from "../lib/miden-client";
import { MIDEN_USDC } from "../constants/mirror";

export interface MidenBurner {
  accountId: string | null;
  /** Base units, 6 decimals. */
  balance: bigint;
  isReady: boolean;
  isCreating: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** Publish a balance we already read, without waiting on the next poll. */
  applyBalance: (next: bigint) => void;
  /** When the balance last came back from the client. 0 means never. */
  lastReadAt: number;
  /** True while a read is in flight. */
  isReading: boolean;
}

/**
 * A Miden wallet the app owns, created in-browser on first load.
 *
 * The point is that nothing here prompts. The wallet-adapter path
 * (`requestSend`) opens an approval dialog per note, which makes an automatic
 * mirror impossible. Keys live in the client's IndexedDB store; we only
 * remember which account id is ours.
 */
const balanceKey = (accountId: string | undefined) => [
  "midenBalance",
  accountId,
];

export function useMidenBurner(): MidenBurner {
  const queryClient = useQueryClient();
  const {
    data: accountId,
    isLoading: isCreating,
    error: accountError,
  } = useQuery({
    queryKey: ["midenAccount"],
    queryFn: ensureBurnerAccount,
    staleTime: Infinity,
    retry: 1,
  });

  const {
    data: balance,
    refetch,
    error: balanceError,
    dataUpdatedAt,
    isFetching,
  } = useQuery({
    queryKey: balanceKey(accountId),
    queryFn: () => readMidenBalance(accountId!, MIDEN_USDC.faucetId),
    enabled: !!accountId,
    refetchInterval: 8_000,
    // Without this the poll stops whenever the page loses focus, so the balance
    // freezes mid-bridge the moment you switch tabs to look at an explorer.
    refetchIntervalInBackground: true,
  });

  const refresh = useCallback(async () => {
    await refetch();
  }, [refetch]);

  const applyBalance = useCallback(
    (next: bigint) => {
      queryClient.setQueryData(balanceKey(accountId), next);
    },
    [queryClient, accountId],
  );

  const error = accountError ?? balanceError;

  return {
    accountId: accountId ?? null,
    balance: balance ?? 0n,
    isReady: !!accountId,
    isCreating,
    error: error instanceof Error ? error.message : null,
    refresh,
    applyBalance,
    lastReadAt: dataUpdatedAt,
    isReading: isFetching,
  };
}
