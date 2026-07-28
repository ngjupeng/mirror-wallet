import { useCallback } from "react";
import type { SolveIntentParams } from "@epoch-protocol/epoch-intents-sdk";
import {
  getLocalProver,
  getMidenClient,
  isProverFailure,
  withMidenLock,
} from "../lib/miden-client";

interface Options {
  midenAccountId: string | null;
  onStatus: (message: string) => void;
  onNoteCreated: (noteId: string) => void;
}

/**
 * Mints the recallable P2IDE collateral note the Epoch SDK asks for, from the
 * in-browser client. No approval dialog, which is what makes an automatic
 * mirror possible at all.
 *
 * THE UNIT TRAP: the SDK passes `recallBlocks`, which is RELATIVE
 * (`computeMidenRecallBlocks` returns the allocator's reclaim minimum plus a
 * 1000-block buffer, so ~2000). `reclaimAfter` is an ABSOLUTE block height,
 * handed straight to the kernel's `recall_height`. Passing the relative value
 * through unconverted puts the recall height in the distant past, so the note
 * is reclaimable the moment it exists and the allocator's reclaim-window check
 * rejects it. The wallet-adapter path hides this because the extension does the
 * conversion internally.
 */
export function useLocalP2IDNoteFactory({
  midenAccountId,
  onStatus,
  onNoteCreated,
}: Options): SolveIntentParams["createMidenP2IDNote"] {
  return useCallback<NonNullable<SolveIntentParams["createMidenP2IDNote"]>>(
    async (faucetId, amount, allocatorId, recallBlocks) => {
      try {
        if (!midenAccountId) throw new Error("Miden burner not ready");

        onStatus("Locking collateral: minting a recallable note on Miden");

        // One lock around the whole sequence: the background claim loop would
        // otherwise interleave with it and panic the WASM client.
        const sent = await withMidenLock(async () => {
          const client = await getMidenClient();
          // Anchor the recall window to the chain tip, not a stale height.
          await client.sync();
          const tip = await client.getSyncHeight();

          const request = {
            account: midenAccountId,
            to: allocatorId,
            token: faucetId,
            amount: BigInt(amount),
            // Public, because recall requires it. Nothing here is private.
            type: "public" as const,
            reclaimAfter: tip + recallBlocks,
          };

          try {
            return await client.transactions.send(request);
          } catch (err) {
            if (!isProverFailure(err)) throw err;
            // The hosted prover timed out. Prove in-browser instead: slower,
            // but it does not depend on a service that is currently unhealthy.
            console.warn("[Miden] hosted prover failed, proving locally:", err);
            onStatus("Hosted prover timed out. Proving locally, this is slower.");
            return await client.transactions.send({
              ...request,
              prover: getLocalProver(),
            });
          }
        }, "createMidenP2IDNote", 300_000);

        // `send` returns `note: null` for public notes, so the id has to come
        // off the executed transaction instead.
        const outputs = sent.result.executedTransaction().outputNotes();
        if (outputs.isEmpty()) {
          throw new Error("Send produced no output note");
        }
        const noteId = outputs.getNote(0).id().toString();

        onStatus("Collateral locked. Waiting for the solver to fill on Base.");
        onNoteCreated(noteId);
        return { success: true, noteId };
      } catch (err) {
        console.error("[Miden] P2IDE mint failed:", err);
        return {
          success: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    [midenAccountId, onStatus, onNoteCreated],
  );
}
