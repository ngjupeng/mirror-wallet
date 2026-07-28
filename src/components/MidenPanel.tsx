import { toast } from "sonner";
import { EVM_USDC, MIDEN_USDC } from "../constants/mirror";
import { money, shortAddress } from "./format";

interface Props {
  accountId: string | null;
  balance: bigint;
  /** Live claim progress, so the panel is never silent while work happens. */
  status: string | null;
  lastReadAt: number;
  isReading: boolean;
}

function readAge(lastReadAt: number): string {
  if (!lastReadAt) return "never";
  const s = Math.max(0, Math.round((Date.now() - lastReadAt) / 1000));
  return s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`;
}

export function MidenPanel({
  accountId,
  balance,
  status,
  lastReadAt,
  isReading,
}: Props) {
  return (
    <section className="box">
      <div className="box-head">
        <span>Miden testnet</span>
        {accountId && (
          <button
            onClick={() => {
              void navigator.clipboard.writeText(accountId);
              toast.success("Copied");
            }}
            className="text-[11px] text-neutral-500 hover:text-black"
          >
            {shortAddress(accountId, 8, 4)}
          </button>
        )}
      </div>

      <div className="row">
        <div className="label">Held on Miden</div>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="text-4xl tabular-nums">
            {money(balance, MIDEN_USDC.decimals)}
          </span>
          <span className="text-neutral-500">USDC</span>
        </div>
      </div>

      <div className="row flex items-center justify-between text-[11px]">
        <span className="text-neutral-500">note inbox</span>
        {status ? (
          <span className="flex items-center gap-2 text-black">
            <span className="blink inline-block h-1.5 w-1.5 rounded-full bg-black" />
            {status}
          </span>
        ) : (
          <span className="text-neutral-400">idle</span>
        )}
      </div>

      {/* Distinguishes "the balance is stale because reads stopped" from
          "reads are running and returning an old number". */}
      <div className="row flex justify-between text-[11px] text-neutral-500">
        <span>balance read</span>
        <span className={isReading ? "text-black" : ""}>
          {isReading ? "reading…" : readAge(lastReadAt)}
        </span>
      </div>

      <div className="row flex justify-between text-[11px] text-neutral-500">
        <span>decimals</span>
        <span className="text-black">
          {MIDEN_USDC.decimals} here / {EVM_USDC.decimals} on Base
        </span>
      </div>

    </section>
  );
}
