import { describe, expect, it } from "vitest";

import { earlyLocales } from "./earlyLocales";
import { languages, normalizeLanguage } from "./languages";

// The build runs the function from its source text, alone in a script of its
// own: test that copy, so a reference to anything outside it fails here.
const fromSource = new Function(`return (${earlyLocales.toString()})`)() as typeof earlyLocales;

const files = Object.fromEntries(languages.map((l) => [l.code, `/assets/locale-${l.code}.js`]));
const file = (code: string) => files[code];

describe("earlyLocales", () => {
  it("reads a tag the way normalizeLanguage does", () => {
    for (const tag of [
      "it",
      "it-CH",
      "EN",
      "en-GB",
      "pt",
      "pt_PT",
      "pt-br",
      "de-AT",
      "fr",
      "es-MX",
      "zh-TW",
      " ",
    ]) {
      const expected = normalizeLanguage(tag) ?? "en";
      expect(fromSource(files, null, [tag])[0], tag).toBe(file(expected));
    }
  });

  it("takes the saved language first, then the browser's first one it speaks", () => {
    expect(fromSource(files, "de", ["it-IT"])).toEqual([file("de")]);
    expect(fromSource(files, null, ["zh-TW", "fr-CA", "it"])).toEqual([file("fr")]);
    expect(fromSource(files, "xx", ["es"])).toEqual([file("es")]);
  });

  it("falls back to English", () => {
    expect(fromSource(files, null, ["zh-TW"])).toEqual([file("en")]);
    expect(fromSource(files, "en", [])).toEqual([file("en")]);
  });
});
