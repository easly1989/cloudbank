import { Menu } from "@mantine/core";

import type { PinTarget } from "./pins";
import { usePin } from "./usePin";

/** "Pin to dashboard" in an item's ⋯ menu: an account, a budget line, a goal. */
export function PinMenuItem({ target }: { target: PinTarget }) {
  const pin = usePin(target);
  return (
    <Menu.Item
      leftSection={<pin.Icon size={16} />}
      disabled={!pin.ready}
      onClick={pin.toggle}
      data-testid="pin-toggle"
    >
      {pin.label}
    </Menu.Item>
  );
}
