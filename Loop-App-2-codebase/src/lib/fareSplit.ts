/**
 * Exact fare allocation.
 *
 * The previous display used Math.ceil(total / members) for everyone, which
 * over-collects: ₹100 split 3 ways showed ₹34 each = ₹102. This splits the
 * total into whole-rupee shares that sum EXACTLY to the total: everyone
 * pays the base share, and the first `remainder` people pay one extra rupee.
 *
 * This is display math only — Loop does not track who paid whom or settle
 * payments. Riders settle between themselves (UPI/cash, coordinated in chat).
 */
export function splitFare(totalFare: number, memberCount: number): number[] {
  const count = Math.max(1, Math.floor(memberCount) || 1);
  const total = Math.max(0, Math.round(totalFare) || 0);
  const base = Math.floor(total / count);
  const remainder = total - base * count;
  return Array.from({ length: count }, (_, i) => (i < remainder ? base + 1 : base));
}

/**
 * Human-readable per-person summary, e.g.
 *   splitFareLabel(100, 3) -> "₹34 + ₹33 × 2"
 *   splitFareLabel(99, 3)  -> "₹33 each"
 *   splitFareLabel(100, 1) -> "₹100"
 */
export function splitFareLabel(totalFare: number, memberCount: number): string {
  const shares = splitFare(totalFare, memberCount);
  if (shares.length === 1) return `₹${shares[0]}`;
  const [first, ...rest] = shares;
  if (rest.every((s) => s === first)) return `₹${first} each`;
  const higherCount = shares.filter((s) => s === first).length;
  const lower = shares[shares.length - 1];
  const lowerCount = shares.length - higherCount;
  const lowerPart = lowerCount === 1 ? `₹${lower}` : `₹${lower} × ${lowerCount}`;
  const higherPart = higherCount === 1 ? `₹${first}` : `₹${first} × ${higherCount}`;
  return `${higherPart} + ${lowerPart}`;
}
