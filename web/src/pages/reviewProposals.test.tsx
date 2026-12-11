import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

import { getAISettings, proposeCategories, type AISettings } from "../api/client";
import { useCategoryProposals } from "./reviewProposals";

vi.mock("../api/client", async (orig) => ({
  ...(await orig<typeof import("../api/client")>()),
  getAISettings: vi.fn(),
  proposeCategories: vi.fn(),
}));
// The monthly limit's question needs the confirm dialog; this one is never past it.
vi.mock("../components/aiLimit", () => ({
  useAskPastLimit: () => (call: (confirmed: boolean) => Promise<unknown>) => call(false),
}));

it("proposes, keeps the reader's edit, and starts afresh once all is confirmed", async () => {
  vi.mocked(getAISettings).mockResolvedValue({} as AISettings);
  vi.mocked(proposeCategories).mockResolvedValue({
    proposals: [{ id: 7, payeeId: 3, categoryId: 9, source: "history" }],
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const { result, rerender } = renderHook(({ left }) => useCategoryProposals(1, left), {
    wrapper,
    initialProps: { left: 1 },
  });

  act(() => result.current.propose.mutate());
  await waitFor(() => expect(result.current.proposing).toBe(true));
  expect(result.current.drafts?.get(7)).toMatchObject({ categoryId: 9, picked: true });

  act(() => result.current.setDrafts((m) => new Map(m!).set(7, { ...m!.get(7)!, categoryId: 11 })));
  expect(result.current.drafts?.get(7)?.categoryId).toBe(11);

  // Confirmed: the row leaves the list, and so does what was proposed for it.
  rerender({ left: 0 });
  expect(result.current.drafts).toBeNull();
  expect(result.current.proposing).toBe(false);
});
