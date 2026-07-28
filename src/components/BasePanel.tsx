import { useState } from "react";
import { formatUnits, isAddress, parseUnits } from "viem";
import { toast } from "sonner";
import { EVM_USDC, MIDEN_TO_EVM } from "../constants/mirror";
import { getEvmBurner, mintUsdc } from "../lib/burner-evm";
import { FAUCET_ENABLED, dripUsdc, hasClaimed } from "../lib/faucet";
import { money, shortAddress } from "./format";

interface Props {
  address: `0x${string}`;
  /** Real ERC-20 balance sitting on Base. Undefined until a read succeeds. */
  onChainUsdc?: bigint;
  /** Undefined means unknown, which is not the same as empty. */
  gas?: bigint;
  balanceError: string | null;
  /** Miden-side balance, in Miden base units. */
  mirroredBalance: bigint;
  isBusy: boolean;
  onSend: (to: string, amount: string) => Promise<void>;
  onFunded: () => void;
}

export function BasePanel({
  address,
  onChainUsdc,
  gas,
  balanceError,
  mirroredBalance,
  isBusy,
  onSend,
  onFunded,
}: Props) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [isMinting, setIsMinting] = useState(false);

  // What the user thinks of as their balance. It lives on Miden.
  const spendable = MIDEN_TO_EVM(mirroredBalance);

  const parsed = /^\d*\.?\d*$/.test(amount) && amount !== "" && amount !== ".";
  const amountValid =
    parsed &&
    parseUnits(amount, EVM_USDC.decimals) > 0n &&
    parseUnits(amount, EVM_USDC.decimals) <= spendable;
  const canSend = isAddress(to) && amountValid && !isBusy;

  // A new visitor has no ETH, so they cannot mint for themselves. When a
  // treasury is configured it mints on their behalf; otherwise fall back to
  // self-minting, which needs gas.
  const useFaucet = FAUCET_ENABLED && gas === 0n;

  const handleMint = async () => {
    setIsMinting(true);
    try {
      if (useFaucet) {
        await dripUsdc(address);
        toast.success("Sent 25 test USDC. Watch it route to Miden.");
      } else {
        await mintUsdc(getEvmBurner(), parseUnits("25", EVM_USDC.decimals));
        toast.success("Minted 25 test USDC");
      }
      onFunded();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message.slice(0, 140) : "Faucet failed",
      );
    } finally {
      setIsMinting(false);
    }
  };

  const handleSend = async () => {
    try {
      await onSend(to, amount);
      setTo("");
      setAmount("");
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message.slice(0, 160) : "Send failed",
      );
    }
  };

  return (
    <section className="box">
      <div className="box-head">
        <span>Base Sepolia</span>
        <button
          onClick={() => {
            void navigator.clipboard.writeText(address);
            toast.success("Copied");
          }}
          className="text-[11px] text-neutral-500 hover:text-black"
        >
          {shortAddress(address)}
        </button>
      </div>

      <div className="row">
        <div className="label">Balance</div>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="text-4xl tabular-nums">
            {money(spendable, EVM_USDC.decimals)}
          </span>
          <span className="text-neutral-500">USDC</span>
        </div>
      </div>

      <div className="row flex justify-between text-[11px] text-neutral-500">
        <span>on Base</span>
        <span className="tabular-nums text-black">
          {onChainUsdc === undefined
            ? "…"
            : `${money(onChainUsdc, EVM_USDC.decimals)} USDC`}
        </span>
      </div>
      <div className="row flex justify-between text-[11px] text-neutral-500">
        <span>gas</span>
        <span className="tabular-nums text-black">
          {gas === undefined
            ? "…"
            : `${Number(formatUnits(gas, 18)).toFixed(4)} ETH`}
        </span>
      </div>
      {balanceError && (
        <div className="row text-[11px] text-red-600">
          balance read failed: {balanceError.slice(0, 90)}
        </div>
      )}

      <div className="row space-y-2">
        <input
          value={to}
          onChange={(e) => setTo(e.target.value)}
          placeholder="recipient address"
          spellCheck={false}
          className="field"
        />
        <div className="flex gap-2">
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="amount"
            inputMode="decimal"
            className="field"
          />
          <button
            onClick={() => setAmount(formatUnits(spendable, EVM_USDC.decimals))}
            className="btn-ghost shrink-0"
          >
            max
          </button>
        </div>
        <button
          onClick={() => void handleSend()}
          disabled={!canSend}
          className="btn-primary w-full"
        >
          {isBusy ? "routing" : "Send"}
        </button>
        <button
          onClick={() => void handleMint()}
          disabled={isMinting || (gas === 0n && !FAUCET_ENABLED)}
          className="btn-ghost w-full"
        >
          {isMinting
            ? useFaucet
              ? "sending"
              : "minting"
            : gas === 0n && !FAUCET_ENABLED
              ? "needs Base Sepolia ETH"
              : "Receive 25 test USDC"}
        </button>
        {useFaucet && hasClaimed(address) && !isMinting && (
          <p className="text-[11px] text-neutral-400">
            already claimed once in this browser
          </p>
        )}
        {gas === undefined && (
          <p className="text-[11px] text-neutral-400">
            checking gas. the button stays live, so you can try anyway.
          </p>
        )}
      </div>
    </section>
  );
}
