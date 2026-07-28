import { useEffect } from "react";
import { MIDEN_VIRTUAL_CHAIN_ID } from "@epoch-protocol/epoch-intents-sdk";
import { useMidenBurner } from "./hooks/useMidenBurner";
import { useMirrorEngine } from "./hooks/useMirrorEngine";
import { useEvmBalances } from "./hooks/useEvmBalances";
import { useIntentFlowStatus } from "./hooks/useIntentFlowStatus";
import { BasePanel } from "./components/BasePanel";
import { MidenPanel } from "./components/MidenPanel";
import { RouteChannel } from "./components/RouteChannel";
import { ActivityTable } from "./components/ActivityTable";
import { MIRROR_CHAIN_ID } from "./constants/mirror";
import { IS_PINNED_BURNER } from "./lib/burner-evm";

export default function App() {
  const miden = useMidenBurner();
  const engine = useMirrorEngine(miden);
  const evm = useEvmBalances();

  const active = engine.activeLeg;
  // Keyed on the leg's sponsor, not ours. Outbound intents are sponsored by the
  // recipient, so polling with the burner address returns someone else's rows.
  const { status } = useIntentFlowStatus(
    active?.sponsor ?? evm.address,
    active?.stage === "settling" ? active.intentNonce : undefined,
    active?.direction === "out" ? MIRROR_CHAIN_ID : MIDEN_VIRTUAL_CHAIN_ID,
  );

  // Settlement lands asynchronously, so the status poll is what closes a leg.
  const activeId = active?.id;
  const activeDirection = active?.direction;
  const isSettling = active?.stage === "settling";
  const evmCompleted = status?.evmCompleted ?? false;
  const settledHash = status?.evmTransactionHash;
  const midenSettled = status?.midenStatus?.toLowerCase() === "success";
  const { markSettled } = engine;
  const { refetch: refetchEvm } = evm;

  useEffect(() => {
    if (!activeId || !isSettling) return;
    const done =
      activeDirection === "out"
        ? evmCompleted
        : midenSettled || (evmCompleted && !!settledHash);
    if (!done) return;
    // For an outbound leg the destination is Base, so this is an EVM tx. For an
    // inbound leg the destination is Miden, so the very same field holds a
    // Miden tx id.
    markSettled(
      activeId,
      activeDirection === "out"
        ? { evmTxHash: settledHash }
        : { midenTxId: settledHash },
    );
    void refetchEvm();
  }, [
    activeId,
    activeDirection,
    isSettling,
    evmCompleted,
    midenSettled,
    settledHash,
    markSettled,
    refetchEvm,
  ]);

  return (
    <main className="mx-auto max-w-4xl px-5 py-12">
      <header className="mb-8 border-b border-black pb-4">
        <h1>One balance, two chains</h1>
        <p className="mt-1 max-w-xl text-[12px] leading-relaxed text-neutral-500">
          A Base Sepolia USDC wallet whose money never sits on Base. Receipts
          route to Miden, payments are filled out of a Miden note, and there is
          no bridge screen anywhere. Built on the Epoch intents SDK.
        </p>
      </header>

      {IS_PINNED_BURNER && (
        <div className="mb-5 border border-black px-4 py-2 text-[11px]">
          Pinned burner key. Every client that opens this app shares it and each
          mirrors independently, so run exactly one at a time or they will race
          for the same deposit.
        </div>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-[1fr_auto_1fr]">
        <BasePanel
          address={evm.address}
          onChainUsdc={evm.usdc}
          gas={evm.gas}
          balanceError={evm.error}
          mirroredBalance={miden.balance}
          isBusy={engine.isBusy || !miden.isReady}
          onSend={engine.sendOut}
          onFunded={() => void evm.refetch()}
        />

        <RouteChannel leg={active} />

        <MidenPanel
          accountId={miden.accountId}
          balance={miden.balance}
          status={engine.midenStatus}
          lastReadAt={miden.lastReadAt}
          isReading={miden.isReading}
        />
      </div>

      <ActivityTable legs={engine.legs} />

      <footer className="mt-8 flex flex-wrap gap-x-4 gap-y-1 border-t border-neutral-200 pt-4 text-[11px] text-neutral-400">
        <span>testnet only</span>
      </footer>
    </main>
  );
}
