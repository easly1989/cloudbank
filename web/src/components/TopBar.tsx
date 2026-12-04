import { ActionIcon, Popover, Stack } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconDots } from "@tabler/icons-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useWallet } from "../wallet/WalletProvider";
import { GlobalSearch } from "./GlobalSearch";
import { NotificationBell } from "./NotificationBell";

// The bar over the content (#811, A1 of the #810 mockup): the page's title on
// the left; on the right the search, the bell, the page's own icons and
// buttons, a rule, and the page's main action, always in the same place. It
// covers the content only: the sidebar keeps the window's full height, with the
// brand and the wallet at its head. A page fills the bar through PageHeader,
// which renders into these three places (AppLayout provides them).

/** The bar's content. `start` is the phone's menu button. */
export function TopBar({
  start,
  setTitle,
  setTools,
  setMain,
}: {
  start?: ReactNode;
  /** Ref setters for the three places PageHeader fills (AppLayout holds them). */
  setTitle: (el: HTMLElement | null) => void;
  setTools: (el: HTMLElement | null) => void;
  setMain: (el: HTMLElement | null) => void;
}) {
  const { currentWallet } = useWallet();
  const phone = useMediaQuery("(max-width: 47.99em)") ?? false;
  return (
    <div className="cb-topbar">
      {start}
      <div className="cb-topbar-title" ref={setTitle} />
      {/* The search moved here from the head of the sidebar (#810): without
          it, the whole menu fits at 900px. On a phone it stays in the menu. */}
      {!phone && currentWallet && <GlobalSearch walletId={currentWallet.id} variant="bar" />}
      <NotificationBell size={40} variant={phone ? "subtle" : undefined} />
      <div className="cb-topbar-tools" ref={setTools} />
      <div className="cb-topbar-main" ref={setMain} />
    </div>
  );
}

/**
 * A "⋯" holding what the bar has no room for: the page's other buttons under
 * 1200px, and on a phone the privacy eye and the "?" too. `quiet` is the
 * phone's borderless look, like the bell beside it. A click on a button
 * inside closes it; one that opens a menu or a dialog of its own does not, and
 * neither does a click inside that menu or dialog.
 */
export function TopBarMore({ children, quiet = false }: { children: ReactNode; quiet?: boolean }) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  const target = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!opened) return;
    const onDown = (e: MouseEvent) => {
      const el = e.target as Element | null;
      if (!el || target.current?.contains(el) || el.closest("[data-portal]")) return;
      setOpened(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [opened]);

  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      closeOnClickOutside={false}
      position="bottom-end"
      shadow="md"
      withinPortal
    >
      <Popover.Target>
        <ActionIcon
          ref={target}
          variant={quiet ? "subtle" : "default"}
          color={quiet ? "gray" : undefined}
          size={40}
          aria-label={t("topbar.more")}
          aria-expanded={opened}
          onClick={() => setOpened((o) => !o)}
        >
          <IconDots size={18} />
        </ActionIcon>
      </Popover.Target>
      <Popover.Dropdown
        onClickCapture={(e) => {
          const hit = (e.target as Element).closest("button, a");
          if (hit && !hit.hasAttribute("aria-haspopup")) setTimeout(() => setOpened(false), 0);
        }}
      >
        <Stack gap="xs" align="stretch" className="cb-topbar-more">
          {children}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
