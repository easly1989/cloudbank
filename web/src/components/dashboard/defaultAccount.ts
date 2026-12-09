/**
 * The account the overview starts on: the default one from Settings if it is
 * still open, else the first open one. Shared by the quick-entry sheet and the
 * Base dashboard's 30-day forecast so both name the same account.
 */
export function pickDefaultAccount<T extends { id: number; closed?: boolean }>(
  accounts: readonly T[],
  preferred: number | undefined,
): T | undefined {
  const open = accounts.filter((a) => !a.closed);
  return (preferred ? open.find((a) => a.id === preferred) : undefined) ?? open[0];
}
