import { MantineProvider } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, expect, it, vi } from "vitest";

import { changePassword, listPhones, renamePhone, unlinkPhone, type Phone } from "../api/client";
import i18n from "../i18n";
import { ConfirmProvider } from "./confirm";
import { PasswordCard } from "./PasswordCard";
import { PhonesCard } from "./PhonesCard";

vi.mock("../api/client", async (orig) => ({
  ...(await orig<typeof import("../api/client")>()),
  changePassword: vi.fn(),
  listPhones: vi.fn(),
  renamePhone: vi.fn(),
  unlinkPhone: vi.fn(),
}));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: null }) }));

beforeAll(() => i18n.changeLanguage("en"));

function renderCard(card = <PhonesCard />) {
  render(
    <MantineProvider env="test">
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ConfirmProvider>
          <MemoryRouter>{card}</MemoryRouter>
        </ConfirmProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
}

it("lists, renames and unlinks the phones", async () => {
  const now = Date.now();
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
  let phones: Phone[] = [
    { id: 1, name: "Pixel 8", createdAt: ago(20), lastSeenAt: ago(0) },
    { id: 2, name: "Tablet", createdAt: ago(20), lastSeenAt: ago(12) },
  ];
  vi.mocked(listPhones).mockImplementation(async () => phones);
  vi.mocked(renamePhone).mockImplementation(async (id, name) => {
    phones = phones.map((p) => (p.id === id ? { ...p, name } : p));
  });
  vi.mocked(unlinkPhone).mockImplementation(async (id) => {
    phones = phones.filter((p) => p.id !== id);
  });
  renderCard();

  expect(await screen.findByText("2 linked")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
  const list = await screen.findByRole("dialog", { name: "Linked phones" });
  expect(within(list).getByText(/, updated today at /)).toBeInTheDocument();
  expect(within(list).getByText(/, updated 12 days ago$/)).toBeInTheDocument();

  // Escape closes the name's field and nothing else.
  const pencil = within(list).getByRole("button", { name: "Rename Tablet" });
  fireEvent.click(pencil);
  fireEvent.keyDown(within(list).getByRole("textbox"), { key: "Escape" });
  expect(within(list).queryByRole("textbox")).toBeNull();
  expect(renamePhone).not.toHaveBeenCalled();
  expect(pencil).toHaveFocus();
  expect(list).toBeInTheDocument();

  fireEvent.click(pencil);
  const field = within(list).getByRole("textbox", { name: "Phone name" });
  fireEvent.change(field, { target: { value: "Home tablet" } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(await within(list).findByText("Home tablet")).toBeInTheDocument();
  expect(renamePhone).toHaveBeenCalledWith(2, "Home tablet");
  expect(pencil).toHaveFocus();

  // Going to another phone's name saves this one and leaves that one open.
  fireEvent.click(pencil);
  const first = within(list).getByRole("textbox");
  fireEvent.change(first, { target: { value: "Kitchen tablet" } });
  fireEvent.blur(first);
  fireEvent.click(within(list).getByRole("button", { name: "Rename Pixel 8" }));
  expect(await within(list).findByText("Kitchen tablet")).toBeInTheDocument();
  expect(within(list).getByRole("textbox")).toHaveValue("Pixel 8");
  fireEvent.keyDown(within(list).getByRole("textbox"), { key: "Escape" });

  // Escape on the question answers it, and the list stays.
  fireEvent.click(within(list).getByRole("button", { name: "Unlink Pixel 8" }));
  const no = await screen.findByRole("dialog", { name: "Unlink “Pixel 8”?" });
  fireEvent.keyDown(within(no).getByRole("button", { name: "Unlink" }), { key: "Escape" });
  await waitFor(() => expect(no).not.toBeInTheDocument());
  expect(list).toBeInTheDocument();
  expect(unlinkPhone).not.toHaveBeenCalled();

  fireEvent.click(within(list).getByRole("button", { name: "Unlink Pixel 8" }));
  const ask = await screen.findByRole("dialog", { name: "Unlink “Pixel 8”?" });
  expect(ask).toHaveTextContent(/deletes its copy, changes not sent yet included/);
  expect(unlinkPhone).not.toHaveBeenCalled();
  fireEvent.click(within(ask).getByRole("button", { name: "Unlink" }));
  await waitFor(() => expect(within(list).queryByText("Pixel 8")).toBeNull());
  expect(vi.mocked(unlinkPhone).mock.calls[0][0]).toBe(1);

  // The last one: the list says how to link another, and takes the row with it.
  fireEvent.click(within(list).getByRole("button", { name: "Unlink Kitchen tablet" }));
  const last = await screen.findByRole("dialog", { name: "Unlink “Kitchen tablet”?" });
  fireEvent.click(within(last).getByRole("button", { name: "Unlink" }));
  expect(await within(list).findByText(/^To link a phone/)).toBeInTheDocument();
  await waitFor(() => expect(list).toContainElement(document.activeElement as HTMLElement));
  fireEvent.keyDown(list, { key: "Escape" });
  await waitFor(() => expect(screen.queryByTestId("phones")).toBeNull());
});

it("says so when the list does not load", async () => {
  vi.mocked(listPhones).mockRejectedValue(new Error("no list today"));
  renderCard();
  expect(await screen.findByRole("alert")).toHaveTextContent("no list today");
  expect(screen.getByText("Linked phones")).toBeInTheDocument();
});

it("says that a password change leaves the phones linked, to those who have one", async () => {
  const at = new Date().toISOString();
  vi.mocked(listPhones).mockResolvedValue([
    { id: 1, name: "Pixel 8", createdAt: at, lastSeenAt: at },
  ]);
  vi.mocked(changePassword).mockResolvedValue(undefined);
  const show = vi.spyOn(notifications, "show");
  renderCard(<PasswordCard />);

  expect(await screen.findByText(/Phones stay linked until you unlink them\.$/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Change/ }));
  for (const [label, value] of [
    ["Current password", "old-secret"],
    ["New password", "new-secret"],
    ["Repeat the new password", "new-secret"],
  ])
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));
  await waitFor(() =>
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/Phones stay linked/) }),
    ),
  );
});
