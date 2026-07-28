import type { MirrorLeg } from "../hooks/useMirrorEngine";

const STAGE_COPY: Record<string, string> = {
  detected: "seen on Base",
  quoting: "pricing route",
  locking: "minting note",
  depositing: "locking collateral",
  settling: "solver filling",
  settled: "settled",
  failed: "failed",
};

interface Props {
  leg: MirrorLeg | null;
}

/**
 * Value crossing the gap, in the direction the current intent moves it.
 *
 * CSS gradient rather than an SVG line: the channel is horizontal on mobile and
 * vertical on desktop, and one element with responsive classes handles both.
 */
export function RouteChannel({ leg }: Props) {
  const active = !!leg && leg.stage !== "settled" && leg.stage !== "failed";
  const outbound = leg?.direction === "out";
  const failed = leg?.stage === "failed";

  const line = [
    "route-track",
    active ? (outbound ? "route-reverse" : "route-forward") : "route-still",
    failed ? "route-failed" : "",
  ].join(" ");

  return (
    <div className="flex flex-row items-center justify-center gap-3 py-2 lg:h-64 lg:flex-col lg:py-0">
      <div className={`${line} h-px w-32 lg:h-32 lg:w-px`} />
      <div className="w-36 text-center text-[11px] leading-relaxed lg:w-24">
        {leg ? (
          <>
            <div className={failed ? "text-red-600" : "text-black"}>
              {outbound ? "Miden → Base" : "Base → Miden"}
            </div>
            <div className="mt-0.5 text-neutral-500">
              {failed ? "failed" : STAGE_COPY[leg.stage]}
            </div>
          </>
        ) : (
          <div className="text-neutral-400">idle</div>
        )}
      </div>
      <div className={`${line} h-px w-32 lg:h-32 lg:w-px`} />
    </div>
  );
}
