/** The size of a file as a phone shows it: 3.2 MB. */
export function fileSize(lang: string, bytes: number) {
  const [unit, by] =
    bytes < 1e6 ? ["kilobyte", 1e3] : bytes < 1e9 ? ["megabyte", 1e6] : ["gigabyte", 1e9];
  return new Intl.NumberFormat(lang, {
    style: "unit",
    unit: unit as string,
    maximumFractionDigits: 1,
  }).format(bytes / (by as number));
}
