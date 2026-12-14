import { Menu, Text } from "@mantine/core";

import type { PinTarget } from "./pins";
import { usePin } from "./usePin";

/**
 * "Pin to dashboard" in an item's ⋯ menu: an account, a budget line, a goal.
 * With six pinned it is off, and a line under it says why.
 */
export function PinMenuItem({ target }: { target: PinTarget }) {
  const pin = usePin(target);
  return (
    <Menu.Item
      leftSection={<pin.Icon size={16} />}
      disabled={!pin.ready || pin.full}
      onClick={pin.toggle}
      data-testid="pin-toggle"
    >
      {pin.label}
      {pin.full && (
        <Text size="xs" c="dimmed">
          {pin.fullHint}
        </Text>
      )}
    </Menu.Item>
  );
}
