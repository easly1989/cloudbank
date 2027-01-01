import { expect, it } from "vitest";

import manifest from "../package.json";

// The licences file (server/cmd/licences) has the "dependencies" and what they need.
it("the app imports only packages that the licences file knows", () => {
  const code = import.meta.glob<string>(["./**/*.{ts,tsx}", "!./**/*.test.*", "!./test/**"], {
    query: "?raw",
    import: "default",
    eager: true,
  });
  const imported = Object.values(code).flatMap((text) =>
    [...text.matchAll(/(?:(?:^import|from) |import\()"([^"./][^"]*)"(?:;$|\))/gm)].map((m) => m[1]),
  );
  const names = new Set(imported.map((path) => /^(@[^/]+\/)?[^/]+/.exec(path)![0]));
  expect(names).toContain("react");
  expect([...names].filter((name) => !(name in manifest.dependencies))).toEqual([]);
});
