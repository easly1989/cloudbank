import { notifications } from "@mantine/notifications";
import { IconPin, IconPinnedOff } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { ApiError, addDashboardPin, listDashboardPins, removeDashboardPin } from "../../api/client";
import { useWallet } from "../../wallet/WalletProvider";
import { MAX_PINS, type PinTarget, findPin, pinInput } from "./pins";

/** The signed-in user's pins in the wallet (#903); every page that pins reads the same. */
export const pinsQuery = (walletId: number) => ({
  queryKey: ["pins", walletId],
  queryFn: () => listDashboardPins(walletId),
  enabled: walletId > 0,
  // A pin is an extra: failing to read them leaves the page as it is.
  throwOnError: false,
});

/**
 * Whether an item is pinned, and the toggle that pins or unpins it. A seventh
 * pin is refused by the server, and says so. Any write to the wallet refreshes
 * the pins, so the band and the pages follow without asking.
 */
export function usePin(target: PinTarget) {
  const { t } = useTranslation();
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  const pins = useQuery(pinsQuery(walletId));
  const pin = pins.data ? findPin(pins.data, target) : undefined;
  const toggle = useMutation({
    mutationFn: async () => {
      if (pin) await removeDashboardPin(walletId, pin.id);
      else await addDashboardPin(walletId, pinInput(target));
      return !pin;
    },
    onSuccess: (pinned) =>
      notifications.show({
        color: "teal",
        message: pinned ? t("dashboard.pins.pinned") : t("dashboard.pins.unpinned"),
      }),
    onError: (err) =>
      notifications.show({
        color: "red",
        message:
          err instanceof ApiError && err.code === "pins_full"
            ? t("dashboard.pins.full", { max: MAX_PINS })
            : t("dashboard.pins.failed"),
      }),
  });
  return {
    pinned: !!pin,
    ready: pins.isSuccess && !toggle.isPending,
    toggle: () => toggle.mutate(),
    label: pin ? t("dashboard.pins.unpin") : t("dashboard.pins.pin"),
    Icon: pin ? IconPinnedOff : IconPin,
  };
}
