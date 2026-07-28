# Mirror Wallet

A Base Sepolia USDC wallet whose money never sits on Base.

Every receipt routes to Miden. Every payment is filled out of a Miden note. There is no
bridge screen anywhere, and the two balances always read the same number, because they
are the same number.

**Live: https://miden-mirror-roan.vercel.app** — testnet only.

Built on the [Epoch intents SDK](https://www.npmjs.com/package/@epoch-protocol/epoch-intents-sdk)
and [Miden](https://miden.xyz).

## What actually happens

Nothing is bridged in the usual sense. There is no lock-and-mint, no wrapped token, no
message passing. It is a swap with a market maker holding inventory on both chains, which
is why the amounts never match to the cent.

**Receiving** — you get USDC on Base, the app quotes a route with Epoch's allocator,
deposits into The Compact, and a solver pays you on Miden by creating a note addressed to
your account. Miden works like cash: the note has to be consumed before your balance moves,
which the app does for you.

**Sending** — the app mints a recallable P2IDE note on Miden addressed to the allocator,
then signs an intent. A solver pays your recipient on Base with its own funds and its own
gas, and takes the note as payment. If nobody fills it, the note is recallable.

A visitor needs **no ETH**. Sending never required gas, and receiving goes through Epoch's
EIP-7702 relay, so SIO pays. The only step that needs gas is minting test tokens, which a
throwaway faucet key does on the visitor's behalf.

## Running it

```bash
pnpm install
cp .env.example .env
pnpm dev
```

Each browser profile generates its own EVM burner and its own Miden account, both stored
locally.

## Things that cost real time to find

Documented at the call site in the code, collected here because they are not written down
anywhere else.

**Miden's WASM client hangs silently without cross-origin isolation.** No error, no
rejection, no network call. It looks exactly like a network problem and is not one. See
`vite.config.ts` and `vercel.json` for the COOP/COEP headers.

**`@miden-sdk/react` 0.15.1 is on a deprecated path.** It drives the low-level
`WasmWebClient`, which the SDK's own `d.ts` marks `@internal` with "Use MidenClient
instead", and whose `newWallet()` never settles — it also wedges every queued call behind
it. `MidenClient.accounts.create()` does the same job in under a second. Standalone repro:
[`../miden-newwallet-repro`](../miden-newwallet-repro).

**Epoch's `recallBlocks` is relative; Miden's `reclaimAfter` is absolute.** Pass the value
straight through and the collateral note is reclaimable the moment it exists, so the
allocator rejects it. Anchor to the chain tip. See `useLocalP2IDNoteFactory.ts`.

**The Epoch SDK hardcodes `sendTransactionSync({ timeout: 180_000 })`.** Base Sepolia's
public RPC caps sync timeouts at 6s and rejects anything larger outright, so every deposit
fails before broadcast. `burner-evm.ts` shims the method.

**`accounts.getBalance()` can wedge after consuming a note**, throwing
`storage error: merkle store error` in ~1ms on every subsequent call for the life of the
client. Only rebuilding the client clears it. `miden-client.ts` retries, syncs, then
rebuilds.

**The Compact deposit is broadcast before the intent is accepted.** A rejected intent
leaves funds deposited with nothing attached, so a client-side error after the deposit says
nothing about whether the solver will fill. The engine checks whether the balance actually
moved before calling a leg failed.

## Layout

| Path | What |
| --- | --- |
| `src/lib/miden-client.ts` | Miden client, note claiming, the serialization lock |
| `src/lib/epoch-sdk.ts` | Epoch SDK setup, including the virtual-chain override |
| `src/lib/burner-evm.ts` | In-browser EVM wallet, RPC fallbacks, the sync-send shim |
| `src/hooks/useMirrorEngine.ts` | Both directions, the watcher, the claim loop |
| `src/services/epoch-bridge.ts` | Intent construction, lifted from Epoch's example |

## Caveats

Testnet only, and only Epoch's mock USDC (`0x2BB4FfD7…`, 18 decimals) — not Circle's.
Burner keys live in `localStorage` with no export, so clearing site data loses the wallet.
The collateral notes are public, because recall requires it; nothing here is private.
