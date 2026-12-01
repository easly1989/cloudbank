/**
 * The translation file to start downloading with the shell (#835): the
 * language i18next is going to pick. English, the fallback, waits for the app
 * frame (i18n/index.ts), unless it is the reader's language. i18next takes
 * the language saved in localStorage, else the browser's first one CloudBank
 * speaks, each read like normalizeLanguage (languages.ts), else English. A
 * wrong guess costs a download and nothing else: i18next still decides.
 *
 * The build writes this function's source into a script of its own
 * (vite.config.ts), so it must use nothing from outside its body.
 */
export function earlyLocales(
  files: Record<string, string>,
  saved: string | null | undefined,
  browser: readonly string[],
): string[] {
  const codes = Object.keys(files);
  const find = (code: string) => codes.find((c) => c.toLowerCase() === code.toLowerCase());
  const read = (tag: string | null | undefined) => {
    const clean = (tag ?? "").trim().replace(/_/g, "-");
    if (!clean) return undefined;
    const primary = clean.split("-")[0].toLowerCase();
    return find(clean) ?? find(primary === "pt" ? "pt-BR" : primary);
  };
  let lng = "en";
  for (const tag of [saved, ...browser]) {
    const code = read(tag);
    if (code) {
      lng = code;
      break;
    }
  }
  return [files[lng]].filter(Boolean);
}
