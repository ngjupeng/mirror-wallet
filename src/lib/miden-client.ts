import { MidenClient, TransactionProver } from "@miden-sdk/miden-sdk";

const ACCOUNT_STORAGE_KEY = "miden-mirror:miden-account";

let clientPromise: Promise<MidenClient> | null = null;

/**
 * One client for the whole app.
 *
 * Deliberately NOT `@miden-sdk/react`. That package drives the low-level
 * `WasmWebClient`, which the SDK's own d.ts marks `@internal` with "Use
 * MidenClient instead", and whose `newWallet()` never settles on 0.15.2 —
 * no error, no rejection, no network call, and it wedges every queued call
 * behind it. `MidenClient.accounts.create()` does the same job in under a
 * second. See the repro in ../../miden-newwallet-repro.
 */
export function getMidenClient(): Promise<MidenClient> {
  clientPromise ??= MidenClient.createTestnet();
  return clientPromise;
}

/**
 * Drop the cached client so the next call builds a fresh one.
 *
 * This is the programmatic version of reloading the page, which is the only
 * thing that reliably cleared a corrupted store view.
 */
export function resetMidenClient(): void {
  clientPromise = null;
}

/**
 * In-browser prover, used when the hosted one fails.
 *
 * `createTestnet()` points at `tx-prover.testnet.miden.io`, which currently
 * answers HTTP 464 and times out mid-proof with "Deadline expired before
 * operation could complete". Proving locally is slower but depends on nothing.
 */
let localProver: TransactionProver | null = null;
export function getLocalProver(): TransactionProver {
  localProver ??= TransactionProver.newLocalProver();
  return localProver;
}

/** True for the hosted prover giving up, which is worth retrying locally. */
export function isProverFailure(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return /prove transaction|deadline expired|prover/i.test(text);
}

let midenQueue: Promise<unknown> = Promise.resolve();

/**
 * Serialize everything this app asks the Miden client to do.
 *
 * The client serializes individual WASM calls internally, but a multi-call
 * sequence is not atomic, so two overlapping sequences interleave and the WASM
 * panics with `RefCell already borrowed` at platform.rs:81 — which kills the
 * client, not just the call. The background note-claim loop colliding with a
 * deliberate send is exactly how that happens.
 */
const LOCK_TIMEOUT_MS = 90_000;

export function withMidenLock<T>(
  fn: () => Promise<T>,
  label = "miden",
  callTimeoutMs = LOCK_TIMEOUT_MS,
): Promise<T> {
  const run = midenQueue.then(fn, fn);

  // The QUEUE link times out even though `run` does not. Without this, a single
  // Miden call that never settles — and they do; `newWallet` hangs outright on
  // this SDK version — blocks every later call for the life of the page. The
  // balance read then sits behind it forever and the panel shows a stale number
  // until a reload resets this module. Overlapping WASM calls risk a panic, so
  // the window is far longer than any healthy operation needs.
  let settled = false;
  const done = run.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );

  let timer: ReturnType<typeof setTimeout>;
  const expiry = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      // Guard on `settled`. Racing a bare setTimeout still runs its callback
      // after the winner resolves, so an unguarded warn fired 90s after EVERY
      // call, healthy or not, and made a working app look permanently wedged.
      if (!settled) {
        console.warn(
          `[Miden] "${label}" exceeded ${LOCK_TIMEOUT_MS}ms; releasing the lock so later calls are not blocked`,
        );
      }
      resolve();
    }, LOCK_TIMEOUT_MS);
  });

  midenQueue = Promise.race([done, expiry]).finally(() => clearTimeout(timer));

  // The CALLER also gets a deadline. Releasing the queue is not enough: a call
  // that waits forever for its turn leaves react-query stuck on `isFetching`
  // with no error to retry from, which is what pinned the panel to a stale
  // balance while the client itself was healthy. Rejecting lets the next poll
  // recover on its own.
  return Promise.race([
    run,
    new Promise<never>((_, reject) =>
      setTimeout(
        () =>
          reject(
            new Error(`[Miden] "${label}" timed out after ${callTimeoutMs}ms`),
          ),
        callTimeoutMs,
      ),
    ),
  ]);
}

/** Reuse the remembered wallet, else adopt whatever is in the store, else make one. */
export async function ensureBurnerAccount(): Promise<string> {
  const client = await getMidenClient();

  const known = (await client.accounts.list()).map((a) => a.id().toString());
  const remembered = localStorage.getItem(ACCOUNT_STORAGE_KEY);

  if (remembered && known.includes(remembered)) return remembered;

  // Adopting an orphaned account beats minting a second one and stranding
  // whatever the first was holding.
  const id =
    known[0] ??
    (
      await client.accounts.create({ storage: "private", auth: "falcon" })
    ).id().toString();

  localStorage.setItem(ACCOUNT_STORAGE_KEY, id);
  return id;
}

/**
 * Read the balance. Deliberately does NOT sync.
 *
 * Syncing here too, on an 8s poll, put two sync-heavy operations through one
 * lock faster than they could drain. The claim loop owns the recurring sync;
 * this stays a cheap local read.
 *
 * Note `autoSync: true` is a one-shot sync at construction, NOT a timer, so
 * something has to sync periodically or new notes are never discovered.
 */
let pendingRead: Promise<bigint> | null = null;

export function readMidenBalance(
  accountId: string,
  faucetId: string,
): Promise<bigint> {
  // Coalesce. This is the fix that matters: the poll fires every 8s, and a
  // timed-out CALLER does not cancel the queued work, so unbounded enqueueing
  // made the lock queue grow faster than it drained. Every read then waited
  // minutes behind the backlog while the client itself answered in ~1ms, which
  // is exactly the "stale until you reload" symptom — a reload discards the
  // backlog. At most one read is ever queued now.
  if (pendingRead) return pendingRead;

  pendingRead = withMidenLock(
    async () => {
      const client = await getMidenClient();
      try {
        return await client.accounts.getBalance(accountId, faucetId);
      } catch (first) {
        // `accounts.getBalance` reads through `accountReader`, and after a note
        // is consumed that view can throw "storage error: merkle store error"
        // on every call, in ~1ms, indefinitely. The client is wedged, not busy.
        // A sync sometimes repairs it; when it does not, only a fresh client
        // does, which is why reloading the page was the only known cure.
        console.warn("[Miden] balance read failed, syncing to repair:", first);
        try {
          await client.sync();
          return await client.accounts.getBalance(accountId, faucetId);
        } catch (second) {
          console.warn("[Miden] still wedged, rebuilding the client:", second);
          resetMidenClient();
          const fresh = await getMidenClient();
          return await fresh.accounts.getBalance(accountId, faucetId);
        }
      }
    },
    "readMidenBalance",
    60_000,
  ).finally(() => {
    pendingRead = null;
  });

  return pendingRead;
}

/**
 * Consume whatever is waiting in the inbox.
 *
 * This is the step that makes "the money arrived" true. A solver filling into
 * Miden creates a note addressed to us; the account balance stays at zero until
 * the note is consumed, so without this the bridge looks broken while actually
 * having worked. Consuming is itself a Miden transaction.
 *
 * Returns the number of notes consumed.
 */
export interface ClaimResult {
  consumed: number;
  /** Read inside the same lock, so the caller never waits on a later poll. */
  balance: bigint | null;
}

let claimInFlight = false;

export function claimIncomingNotes(
  accountId: string,
  faucetId: string,
  onStatus?: (message: string | null) => void,
): Promise<ClaimResult> {
  // Never stack claims. A slow one used to let the next tick queue behind it,
  // and the backlog was what wedged everything.
  if (claimInFlight) return Promise.resolve({ consumed: 0, balance: null });
  claimInFlight = true;

  return withMidenLock(async () => {
    const client = await getMidenClient();

    // The app's only recurring sync. `autoSync: true` fires once when the
    // client is built and never again, so without this the inbox never sees a
    // newly filled note and the balance sits at zero forever. Safe to do here
    // because `claimInFlight` stops ticks from stacking.
    onStatus?.("syncing with Miden");
    await client.sync();

    onStatus?.("reading inbox");
    const available = await client.notes.listAvailable({ account: accountId });
    if (!available || available.length === 0) {
      onStatus?.(null);
      return { consumed: 0, balance: null };
    }

    // One at a time, tolerating failures, rather than consumeAll. A recallable
    // note we minted ourselves shows up here but the kernel rejects consuming
    // it before its recall height, and consumeAll fails the whole batch on it.
    let consumed = 0;
    for (const [i, note] of available.entries()) {
      onStatus?.(
        available.length > 1
          ? `claiming note ${i + 1} of ${available.length}`
          : "claiming note",
      );
      try {
        await client.transactions.consume({ account: accountId, notes: note });
        consumed += 1;
      } catch {
        // Not consumable yet. It will still be here next tick.
      }
    }

    let balance: bigint | null = null;
    if (consumed > 0) {
      onStatus?.("settling balance");
      try {
        // Convenience only: hand the caller a fresh number so the panel does
        // not wait on the next poll. Reading straight after a consume can hit
        // "storage error: merkle store error" while the store settles, and that
        // must not fail a claim whose notes were already consumed.
        balance = await client.accounts.getBalance(accountId, faucetId);
      } catch (err) {
        console.warn("[Miden] post-claim balance read failed:", err);
      }
    }
    onStatus?.(null);
    return { consumed, balance };
  }, "claimIncomingNotes", 120_000).finally(() => {
    claimInFlight = false;
  });
}
