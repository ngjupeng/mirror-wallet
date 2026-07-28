import { useCallback, useEffect, useRef, useState } from "react";
import { parseUnits } from "viem";
import { MIDEN_VIRTUAL_CHAIN_ID } from "@epoch-protocol/epoch-intents-sdk";
import {
  buildCrossChainIntent,
  buildEVMToMidenIntent,
  getCrossChainQuote,
  getEVMToMidenQuote,
} from "../services/epoch-bridge";
import { toast } from "sonner";
import { extractIntentIdentity, readIntentError } from "../lib/intent-result";
import { claimIncomingNotes } from "../lib/miden-client";
import {
  ERC20_ABI,
  ensureCompactAllowance,
  getEvmBurner,
  readUsdcBalance,
} from "../lib/burner-evm";

import { useEpochSdk } from "../lib/epoch-sdk";
import { useLocalP2IDNoteFactory } from "./useLocalP2IDNoteFactory";
import type { MidenBurner } from "./useMidenBurner";
import {
  BPS_DENOMINATOR,
  EVM_TO_MIDEN,
  EVM_USDC,
  MIDEN_USDC,
  MIRROR_CHAIN_ID,
  RECEIVE_SLIPPAGE_BPS,
} from "../constants/mirror";

const TRANSFER_EVENT = ERC20_ABI.find(
  (item): item is Extract<(typeof ERC20_ABI)[number], { type: "event" }> =>
    item.type === "event" && item.name === "Transfer",
)!;

/**
 * Below this, an idle balance is just the remainder a normal leg leaves behind.
 * Sweeping it would spin without ever clearing, so leave it for the next real
 * deposit to pick up.
 */
const IDLE_SWEEP_MIN = 1_000_000_000_000_000_000n; // 1 USDC, 18 decimals

export type LegStage =
  | "detected"
  | "quoting"
  | "locking"
  | "depositing"
  | "settling"
  | "settled"
  | "failed";

export interface MirrorLeg {
  id: string;
  direction: "in" | "out";
  /** Always EVM-side base units (18 decimals) so both panels agree. */
  amount: bigint;
  stage: LegStage;
  note?: string;
  error?: string;
  /** A real Base Sepolia tx: the inbound transfer, or the outbound fill. */
  evmTxHash?: string;
  /** A Miden tx id. Never link this to an EVM explorer. */
  midenTxId?: string;
  midenNoteId?: string;
  intentNonce?: string;
  recipient?: string;
  /**
   * Whose address the allocator files this intent under. `getIntentStatus` is
   * keyed on the sponsor, and outbound intents are sponsored by the recipient
   * (`solveIntent` gets `evmRecipient`), not by us. Polling with our own address
   * silently returns another intent's rows, so the leg never settles.
   */
  sponsor?: string;
  startedAt: number;
}

const legId = (seed: string) => `${seed}-${performance.now().toFixed(0)}`;

const HISTORY_KEY = "miden-mirror:legs";
const HISTORY_MAX = 50;

/** `amount` is a bigint, which JSON refuses, so it round-trips as a string. */
function loadLegs(): MirrorLeg[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    return (JSON.parse(raw) as (Omit<MirrorLeg, "amount"> & {
      amount: string;
    })[]).map((leg) => ({
      ...leg,
      amount: BigInt(leg.amount),
      // Nothing resumes a leg across a reload, so anything still mid-flight is
      // stale rather than pending. Showing it as pending forever is a lie.
      stage:
        leg.stage === "settled" || leg.stage === "failed"
          ? leg.stage
          : ("failed" as const),
      error:
        leg.stage === "settled" || leg.stage === "failed"
          ? leg.error
          : "interrupted by a page reload; check the explorer links",
    }));
  } catch {
    return [];
  }
}

function saveLegs(legs: MirrorLeg[]): void {
  try {
    localStorage.setItem(
      HISTORY_KEY,
      JSON.stringify(
        legs.slice(-HISTORY_MAX).map((leg) => ({
          ...leg,
          amount: leg.amount.toString(),
        })),
      ),
    );
  } catch {
    // Quota or private mode. History is a nicety, never block a transfer on it.
  }
}

/** The settlement hash belongs to the destination chain, which differs per leg. */
export interface SettlementHashes {
  evmTxHash?: string;
  midenTxId?: string;
}

export interface MirrorEngine {
  legs: MirrorLeg[];
  activeLeg: MirrorLeg | null;
  isBusy: boolean;
  /** Live Miden-side progress: syncing, reading inbox, claiming note. */
  midenStatus: string | null;
  sendOut: (to: string, humanAmount: string) => Promise<void>;
  markSettled: (id: string, hashes?: SettlementHashes) => void;
}

export function useMirrorEngine(miden: MidenBurner): MirrorEngine {
  const burner = getEvmBurner();
  const sdkEvm = useEpochSdk();
  const sdkMiden = useEpochSdk(MIDEN_VIRTUAL_CHAIN_ID);

  const [legs, setLegs] = useState<MirrorLeg[]>(loadLegs);
  const [isBusy, setIsBusy] = useState(false);
  /** What the Miden side is doing right now, so the panel is never silent. */
  const [midenStatus, setMidenStatus] = useState<string | null>(null);
  const { accountId, refresh: refreshMiden, applyBalance } = miden;
  const busyRef = useRef(false);
  /**
   * Latch set when an inbound leg fails. The Compact deposit lands BEFORE the
   * intent is accepted, so a failing leg has already moved the money and
   * retrying just strands more of it. Only a fresh inbound transfer clears this.
   */
  const inboundHalted = useRef(false);
  /** Consecutive failures where the deposit provably never left. */
  const cleanFailures = useRef(0);
  /** 7702 delegation is once per wallet, not once per leg. */
  const gaslessReady = useRef(false);
  /** Set just before the deposit is broadcast, so the catch block can tell a
   * committed deposit apart from one that never left. */
  const depositCheck = useRef<{
    legId: string;
    before: bigint;
    required: bigint;
  } | null>(null);

  useEffect(() => {
    saveLegs(legs);
  }, [legs]);

  const patch = useCallback((id: string, next: Partial<MirrorLeg>) => {
    setLegs((prev) =>
      prev.map((leg) => (leg.id === id ? { ...leg, ...next } : leg)),
    );
  }, []);

  /** The note factory reports progress out-of-band, so it needs the current leg. */
  const activeNoteLegId = useRef<string | null>(null);

  const createMidenP2IDNote = useLocalP2IDNoteFactory({
    midenAccountId: miden.accountId,
    onStatus: (message) => {
      const id = activeNoteLegId.current;
      if (id) patch(id, { note: message });
    },
    onNoteCreated: (midenNoteId) => {
      const id = activeNoteLegId.current;
      if (id) patch(id, { midenNoteId });
    },
  });

  /**
   * Inbound. Someone pays the Base address, and the balance is immediately
   * routed to Miden. Mints count too, which is what makes the demo self-serve.
   */
  const mirrorIn = useCallback(
    async (detected: bigint, evmTxHash?: string) => {
      if (!sdkEvm || !miden.accountId) return;
      if (busyRef.current) return;
      busyRef.current = true;
      setIsBusy(true);

      // Sweep the whole balance, not just what this transfer brought in. The
      // solver only takes what its quote needs, so every leg leaves a little
      // behind; sweeping means the next leg picks that up instead of letting it
      // pile up on Base, which is the one thing that would make the "money
      // never sits here" claim visibly false.
      const amount = await readUsdcBalance(
        burner.publicClient,
        burner.address,
      ).catch(() => detected);

      const id = legId("in");
      setLegs((prev) => [
        ...prev,
        {
          id,
          direction: "in",
          amount,
          stage: "detected",
          evmTxHash,
          sponsor: burner.address,
          startedAt: Date.now(),
          note: "Inbound payment seen on Base",
        },
      ]);

      try {
        // Ask for slightly less on the Miden side than arrived, so the solver
        // has room for spread and the reverse quote stays inside our balance.
        const midenTarget =
          (EVM_TO_MIDEN(amount) * (BPS_DENOMINATOR - RECEIVE_SLIPPAGE_BPS)) /
          BPS_DENOMINATOR;
        if (midenTarget <= 0n) throw new Error("Amount too small to mirror");

        patch(id, { stage: "quoting", note: "Pricing the route into Miden" });

        const quote = await getEVMToMidenQuote(
          sdkEvm,
          {
            sourceChainId: MIRROR_CHAIN_ID,
            destinationChainId: MIDEN_VIRTUAL_CHAIN_ID,
            evmSourceAddress: burner.address,
            evmTokenAddress: EVM_USDC.address,
            evmTokenDecimals: EVM_USDC.decimals,
            midenRecipientId: miden.accountId,
            midenFaucetId: MIDEN_USDC.faucetId,
            minTokenOut: midenTarget.toString(),
          },
          burner.address,
        );

        const required = BigInt(quote.quoteResult.tokenIn ?? "0");
        if (required > amount) {
          throw new Error(
            `Route costs ${required} but only ${amount} arrived. Solver spread is wider than the slippage budget.`,
          );
        }

        patch(id, {
          stage: "depositing",
          note: "Depositing into The Compact on Base",
        });

        // One-time EIP-7702 delegation so SIO can pay for the deposit. The
        // wallet only signs; the relay broadcasts. This is what lets a visitor
        // with zero ETH receive at all.
        let relayed = gaslessReady.current;
        if (!relayed) {
          try {
            patch(id, { note: "Enabling gasless deposits (one time)" });
            const result = await sdkEvm.ensureGaslessReady({
              chainId: MIRROR_CHAIN_ID,
            });
            relayed = result.ready;
            gaslessReady.current = result.ready;
            if (!result.ready) {
              console.warn("[Mirror] gasless unavailable:", result.reason);
            }
          } catch (err) {
            console.warn("[Mirror] gasless setup failed, paying own gas:", err);
          }
        }

        // Only when we are paying: the relay batches its own approve, and a
        // visitor with no ETH could not broadcast this anyway.
        if (!relayed) {
          await ensureCompactAllowance(burner, required);
        }

        // Snapshot so a client-side error afterwards can be told apart from a
        // deposit that never happened. See the catch block.
        depositCheck.current = { legId: id, before: amount, required };

        const result = await buildEVMToMidenIntent(sdkEvm, {
          ...quote.params,
          evmSourceAddress: burner.address,
          preFetchedQuote: quote,
        });

        const solverError = readIntentError(result);
        if (solverError) throw new Error(solverError);

        cleanFailures.current = 0;
        const { nonce } = extractIntentIdentity(result);
        patch(id, {
          stage: "settling",
          intentNonce: nonce,
          note: "Solver is filling. Waiting for the note to land on Miden.",
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[Mirror] inbound leg error:", err);

        // A client-side throw after the deposit is broadcast says nothing about
        // whether the solver will fill. The money is already in The Compact, and
        // reporting "failed" while the credit is on its way is worse than
        // useless: it sent us hunting a bug in a leg that had actually settled.
        let committed = false;
        const check = depositCheck.current;
        if (check?.legId === id) {
          try {
            const after = await readUsdcBalance(
              burner.publicClient,
              burner.address,
            );
            committed = check.before - after >= check.required / 2n;
          } catch {
            // Cannot tell. Fall through and report the error as-is.
          }
        }

        if (committed) {
          cleanFailures.current = 0;
          patch(id, {
            stage: "settling",
            note: "Deposit committed. The client errored afterwards, so watch the balance rather than this leg.",
            error: message,
          });
        } else {
          // The balance is untouched, so nothing is stranded and a retry is
          // safe. Transport blips (a throttled estimateGas) land here and
          // should not need a fresh deposit to unstick them. Bounded, so a
          // genuinely broken route stops instead of looping forever.
          const stillFunded = check !== null;
          cleanFailures.current = stillFunded ? cleanFailures.current + 1 : 0;
          if (!stillFunded || cleanFailures.current >= 3) {
            inboundHalted.current = true;
          }
          patch(id, {
            stage: "failed",
            error: message,
            note: inboundHalted.current
              ? "Halted. Nothing was deposited, so the balance is intact."
              : "Nothing was deposited. Retrying shortly.",
          });
        }
      } finally {
        depositCheck.current = null;
        busyRef.current = false;
        setIsBusy(false);
      }
    },
    [sdkEvm, miden.accountId, burner, patch],
  );

  /**
   * Outbound. The recipient is paid on Base directly out of a Miden note, so
   * there is no round trip through our own EVM balance.
   */
  const sendOut = useCallback(
    async (to: string, humanAmount: string) => {
      if (!sdkMiden) throw new Error("Epoch SDK not ready");
      if (!miden.accountId) throw new Error("Miden burner not ready");
      if (busyRef.current) throw new Error("Another mirror is in flight");
      busyRef.current = true;
      setIsBusy(true);

      const amount = parseUnits(humanAmount, EVM_USDC.decimals);
      const id = legId("out");
      activeNoteLegId.current = id;
      setLegs((prev) => [
        ...prev,
        {
          id,
          direction: "out",
          amount,
          stage: "quoting",
          recipient: to,
          sponsor: to,
          startedAt: Date.now(),
          note: "Pricing the route out of Miden",
        },
      ]);

      try {
        const quote = await getCrossChainQuote(
          sdkMiden,
          {
            midenAccountId: miden.accountId,
            midenFaucetId: MIDEN_USDC.faucetId,
            evmRecipient: to,
            destinationChainId: MIRROR_CHAIN_ID,
            outputTokenAddress: EVM_USDC.address,
            outputTokenDecimals: EVM_USDC.decimals,
            minTokenOut: amount.toString(),
          },
          burner.address,
        );

        patch(id, { stage: "locking" });

        const result = await buildCrossChainIntent(sdkMiden, {
          ...quote.params,
          midenSourceAccount: miden.accountId,
          createMidenP2IDNote,
          preFetchedQuote: quote,
        });

        const solverError = readIntentError(result);
        if (solverError) throw new Error(solverError);

        const { nonce } = extractIntentIdentity(result);
        patch(id, {
          stage: "settling",
          intentNonce: nonce,
          note: `Solver is paying ${to.slice(0, 6)}…${to.slice(-4)} on Base`,
        });
      } catch (err) {
        patch(id, {
          stage: "failed",
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      } finally {
        activeNoteLegId.current = null;
        busyRef.current = false;
        setIsBusy(false);
        void miden.refresh();
      }
    },
    [sdkMiden, miden, burner.address, patch, createMidenP2IDNote],
  );

  /**
   * Inbound watcher. Mints (from the zero address) count as receipts.
   *
   * Hand-rolled `getLogs` polling rather than `watchContractEvent`: the public
   * Base Sepolia RPC rejects `eth_newFilter`, so the filter-based watcher errors
   * on every tick.
   */
  const seenTx = useRef(new Set<string>());
  const cursor = useRef<bigint | null>(null);
  useEffect(() => {
    if (!miden.accountId) return;
    let stopped = false;

    const poll = async () => {
      try {
        const latest = await burner.publicClient.getBlockNumber();
        // First tick establishes a baseline so old history is not replayed.
        if (cursor.current === null) {
          cursor.current = latest;
          return;
        }
        if (latest <= cursor.current) return;

        const logs = await burner.publicClient.getLogs({
          address: EVM_USDC.address,
          event: TRANSFER_EVENT,
          args: { to: burner.address },
          fromBlock: cursor.current + 1n,
          toBlock: latest,
        });
        cursor.current = latest;

        for (const log of logs) {
          const key = `${log.transactionHash}:${log.logIndex}`;
          if (seenTx.current.has(key)) continue;
          seenTx.current.add(key);
          // A new deposit is a fresh signal, so allow inbound to run again.
          inboundHalted.current = false;
          const value = log.args.value;
          const from = log.args.from;
          // Our own deposit legs never pay us, but be defensive anyway.
          if (!value || from?.toLowerCase() === burner.address.toLowerCase()) {
            continue;
          }
          void mirrorIn(value, log.transactionHash ?? undefined);
        }
      } catch (err) {
        console.error("[Mirror] log poll failed:", err);
      }
    };

    void poll();
    // 5s was ~1 request/sec sustained once every loop is counted, which the
    // public Base RPC starts rate-limiting over a long session.
    const timer = setInterval(() => {
      if (!stopped) void poll();
    }, 8_000);

    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [burner.publicClient, burner.address, miden.accountId, mirrorIn]);

  /**
   * Idle sweep, so "anything that lands on Base ends up on Miden" is true
   * without qualification.
   *
   * The log watcher alone leaves two holes. It baselines its cursor at the
   * current block, so anything that arrived before the page was open is never
   * seen; and a transfer detected while another mirror is in flight is dropped
   * rather than queued. Both leave a balance sitting on Base with no further
   * event coming to shift it. This catches those.
   */
  useEffect(() => {
    if (!miden.accountId || !sdkEvm) return;
    let stopped = false;

    const sweep = async () => {
      if (busyRef.current || inboundHalted.current) return;
      try {
        const balance = await readUsdcBalance(
          burner.publicClient,
          burner.address,
        );
        // Above the dust left behind by a normal leg, so this does not spin on
        // the remainder every tick.
        if (balance >= IDLE_SWEEP_MIN && !stopped) await mirrorIn(balance);
      } catch (err) {
        console.error("[Mirror] idle sweep failed:", err);
      }
    };

    const timer = setInterval(() => {
      if (!stopped) void sweep();
    }, 15_000);
    void sweep();

    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [miden.accountId, sdkEvm, burner, mirrorIn]);

  /**
   * Claim loop. A filled inbound intent leaves a note addressed to us, and the
   * Miden balance does not move until that note is consumed, so the bridge
   * looks broken while having actually worked.
   */
  useEffect(() => {
    if (!accountId) return;
    let stopped = false;

    const claim = async () => {
      try {
        const { consumed, balance } = await claimIncomingNotes(
          accountId,
          MIDEN_USDC.faucetId,
          (message) => {
            // Progress is worth showing even while unmounting; a stale line is
            // harmless, a frozen panel is not.
            setMidenStatus(message);
          },
        );
        if (consumed > 0) {
          // Publish the balance the claim already read. The polling query can
          // be queued behind a slow Miden call, and waiting on it is what made
          // the panel look stale until a manual reload.
          if (balance !== null) applyBalance(balance);
          toast.success(
            `Claimed ${consumed} incoming note${consumed === 1 ? "" : "s"} on Miden`,
          );
          // Deliberately NOT gated on `stopped`. This effect used to depend on
          // the whole `miden` object, which is a new reference every render, so
          // any render during the await flipped `stopped` and the refresh was
          // skipped: the note was consumed and the balance stayed stale until a
          // manual reload. The deps are primitives now, but skipping the one
          // call that reflects the claim is never the right move.
          await refreshMiden();
        }
      } catch (err) {
        console.error("[Mirror] note claim failed:", err);
        setMidenStatus(null);
      }
    };

    void claim();
    const timer = setInterval(() => {
      if (!stopped) void claim();
    }, 20_000);

    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [accountId, refreshMiden, applyBalance]);

  /**
   * Close out legs that have no nonce to poll.
   *
   * When the client errors after the deposit is committed we never get an intent
   * nonce, so the status feed cannot tell us anything. The Miden balance going
   * up is the ground truth that the solver filled, so use that instead.
   */
  const lastBalance = useRef<bigint | null>(null);
  useEffect(() => {
    const previous = lastBalance.current;
    lastBalance.current = miden.balance;
    if (previous === null || miden.balance <= previous) return;

    setLegs((prev) =>
      prev.map((leg) =>
        leg.stage === "settling" && !leg.intentNonce && leg.direction === "in"
          ? { ...leg, stage: "settled", note: "Credit landed on Miden" }
          : leg,
      ),
    );
  }, [miden.balance]);

  const markSettled = useCallback(
    (id: string, hashes: SettlementHashes = {}) => {
      // Never clobber the inbound transfer hash with the destination hash: for
      // an inbound leg the destination is Miden, and writing that into
      // `evmTxHash` produced "base tx" links that 404 on Basescan.
      patch(id, {
        stage: "settled",
        note: "Settled",
        ...(hashes.evmTxHash ? { evmTxHash: hashes.evmTxHash } : {}),
        ...(hashes.midenTxId ? { midenTxId: hashes.midenTxId } : {}),
      });
      void refreshMiden();
    },
    [patch, refreshMiden],
  );

  const activeLeg =
    [...legs]
      .reverse()
      .find((l) => l.stage !== "settled" && l.stage !== "failed") ?? null;

  return { legs, activeLeg, isBusy, midenStatus, sendOut, markSettled };
}
