import { EVM_USDC, MIRROR_CHAIN_ID } from "../constants/mirror";
import { MIDENSCAN_BASE, explorerTxUrl, midenscanNoteUrl } from "../lib/explorers";
import type { MirrorLeg } from "../hooks/useMirrorEngine";
import { money, shortAddress } from "./format";

interface Props {
  legs: MirrorLeg[];
}

function ago(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  return `${Math.round(h / 24)}d ago`;
}

const DONE = "bg-black";
const FAILED = "bg-red-600";
const PENDING = "bg-neutral-400 blink";

/**
 * One statement across both chains.
 *
 * The whole premise is that the user has a single balance, so they should have
 * a single history too. Which chain each leg touched is a detail, demoted to
 * the route column and the explorer links.
 */
export function ActivityTable({ legs }: Props) {
  const rows = [...legs].reverse();

  return (
    <section className="box mt-5">
      <div className="box-head">
        <span>Activity</span>
        <span className="text-[11px] text-neutral-500">
          {rows.length === 0 ? "" : `${rows.length}`}
        </span>
      </div>

      {rows.length === 0 ? (
        <div className="row text-[11px] text-neutral-400">
          nothing yet. receive or send to move value across.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[36rem] border-collapse">
            <thead>
              <tr className="border-b border-neutral-200 text-left text-[11px] text-neutral-500">
                <th className="px-4 py-2 font-normal">Action</th>
                <th className="px-4 py-2 font-normal">Value</th>
                <th className="px-4 py-2 font-normal">Route</th>
                <th className="px-4 py-2 font-normal">Time</th>
                <th className="px-4 py-2 text-right font-normal">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((leg) => {
                const out = leg.direction === "out";
                return (
                  <tr
                    key={leg.id}
                    className="border-b border-neutral-200 align-top last:border-b-0"
                  >
                    <td className="px-4 py-3">
                      {out ? "Sent" : "Received"}
                      {leg.recipient && (
                        <div className="text-[11px] text-neutral-500">
                          to {shortAddress(leg.recipient)}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 tabular-nums">
                      {money(leg.amount, EVM_USDC.decimals)} USDC
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-[11px] text-neutral-500">
                        {out ? "Miden → Base" : "Base → Miden"}
                      </div>
                      <div className="mt-0.5 flex flex-wrap gap-x-3 text-[11px]">
                        {leg.midenNoteId && (
                          <a
                            href={midenscanNoteUrl(leg.midenNoteId)}
                            target="_blank"
                            rel="noreferrer"
                            className="underline underline-offset-2 hover:text-black"
                          >
                            note
                          </a>
                        )}
                        {leg.evmTxHash && (
                          <a
                            href={
                              explorerTxUrl(MIRROR_CHAIN_ID, leg.evmTxHash) ??
                              undefined
                            }
                            target="_blank"
                            rel="noreferrer"
                            className="underline underline-offset-2 hover:text-black"
                          >
                            base tx
                          </a>
                        )}
                        {leg.midenTxId && (
                          <a
                            href={`${MIDENSCAN_BASE}/tx/${leg.midenTxId}`}
                            target="_blank"
                            rel="noreferrer"
                            className="underline underline-offset-2 hover:text-black"
                          >
                            miden tx
                          </a>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-[11px] text-neutral-500">
                      {ago(leg.startedAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span className="inline-flex items-center gap-2">
                        <span className="text-[11px] text-neutral-500">
                          {leg.stage}
                        </span>
                        <span
                          className={`inline-block h-1.5 w-1.5 rounded-full ${
                            leg.stage === "settled"
                              ? DONE
                              : leg.stage === "failed"
                                ? FAILED
                                : PENDING
                          }`}
                        />
                      </span>
                      {leg.error && (
                        <div className="mt-1 max-w-[16rem] break-words text-[11px] leading-relaxed text-red-600">
                          {leg.error.slice(0, 140)}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
