import { describe, expect, it, vi } from "vitest";

import { makeQueryClient } from "./queryClient";

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

// The Android app's server is on the phone (#1012): airplane mode stops nothing.
// In its own file: making the client never pause lasts as long as the page.
describe("a write after the browser went offline", () => {
  it.each([
    ["waits on a normal server", false],
    ["goes out in the app", true],
  ])("%s", async (_, app) => {
    const qc = makeQueryClient();
    qc.mount();
    qc.setQueryData(["setup-status"], { needsSetup: false, ...(app && { app }) });
    // The cache tells its subscribers a tick later.
    await tick();
    window.dispatchEvent(new Event("offline"));
    const write = vi.fn(async () => null);
    const mutation = qc.getMutationCache().build(qc, { mutationFn: write });
    const done = mutation.execute(undefined);
    await tick();
    expect(mutation.state.isPaused).toBe(!app);
    expect(write).toHaveBeenCalledTimes(app ? 1 : 0);
    window.dispatchEvent(new Event("online"));
    await done;
    qc.unmount();
  });
});
