import { fold } from "./categories/categoryTree";

/** How well a name matches, 0 the best: its start, a later word's, any part. */
function rank(name: string, typed: string): number {
  if (name.startsWith(typed)) return 0;
  if (name.replace(/[^\p{L}\p{N}]+/gu, " ").includes(` ${typed}`)) return 1;
  return name.includes(typed) ? 2 : 3;
}

/**
 * The account closest to what was typed, without regard to case or accents. A
 * letter typed again and again goes round its matches, from the current one on.
 */
export function closestAccount<T extends { id: number; name: string }>(
  accounts: readonly T[],
  typed: string,
  current: number | null,
): T | undefined {
  const best = (q: string) => {
    const ranked = accounts.map((a) => ({ a, r: rank(fold(a.name), q) }));
    const top = Math.min(...ranked.map((x) => x.r));
    return top > 2 ? [] : ranked.filter((x) => x.r === top).map((x) => x.a);
  };
  const q = fold(typed);
  if (!q) return undefined;
  const found = best(q);
  const again = [...q].every((c) => c === q[0]);
  if (!again || (found.length > 0 && q.length > 1)) return found[0];
  const round = best(q[0]);
  const at = accounts.findIndex((a) => a.id === current);
  return round.find((a) => accounts.indexOf(a) > at) ?? round[0];
}
