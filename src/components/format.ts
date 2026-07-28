import { formatUnits } from "viem";

/** Money, not scientific notation. Two decimals unless the value is dust. */
export function money(amount: bigint, decimals: number): string {
  const raw = Number(formatUnits(amount, decimals));
  if (raw === 0) return "0.00";
  if (raw < 0.01) return raw.toPrecision(2);
  return raw.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export const shortAddress = (value: string, head = 6, tail = 4): string =>
  value.length <= head + tail + 1
    ? value
    : `${value.slice(0, head)}…${value.slice(-tail)}`;
