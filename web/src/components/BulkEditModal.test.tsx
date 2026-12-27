import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import "../i18n";
import { BulkEditModal } from "./BulkEditModal";
import { ConfirmingContext } from "./confirmContext";

it.each([false, true])("closes on Escape unless a question is asked: %s", (asking) => {
  const onClose = vi.fn();
  render(
    <MantineProvider>
      <ConfirmingContext.Provider value={asking}>
        <BulkEditModal
          opened
          onClose={onClose}
          count={2}
          payees={[]}
          categories={[]}
          tags={[]}
          loading={false}
          onApply={() => {}}
          onApplyTags={() => {}}
        />
      </ConfirmingContext.Provider>
    </MantineProvider>,
  );
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(asking ? 0 : 1);
});
