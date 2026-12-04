import { ActionIcon, Button, Popover, Stack } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconDots } from "@tabler/icons-react";
import { type ReactNode, type Ref, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useWallet } from "../wallet/WalletProvider";
import { GlobalSearch } from "./GlobalSearch";
import { NotificationBell } from "./NotificationBell";
import { InTopBarMore } from "./topBarSlots";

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
 * A "⋯" holding what the bar has no room for: the page's other buttons when
 * the bar is too narrow for them beside the title, and on a phone the privacy
 * eye and the "?" too. `quiet` is the phone's borderless look, like the bell
 * beside it. Focus moves in when it opens and back to the "⋯" when it closes.
 * A click on a button inside closes it; one that opens a menu or a dialog of
 * its own does not, and neither does a click inside that menu or dialog.
 */
export function TopBarMore({ children, quiet = false }: { children: ReactNode; quiet?: boolean }) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  const target = useRef<HTMLButtonElement>(null);
  const dropdown = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!opened) return;
    const onDown = (e: MouseEvent) => {
      const el = e.target as Element | null;
      if (!el || target.current?.contains(el) || dropdown.current?.contains(el)) return;
      // A menu, list or dialog opened from a button inside it.
      if (el.closest(".mantine-Menu-dropdown, .mantine-Combobox-dropdown, .mantine-Modal-root"))
        return;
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
      trapFocus
      returnFocus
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
        ref={dropdown}
        onClickCapture={(e) => {
          const hit = (e.target as Element).closest("button, a");
          if (hit && !hit.hasAttribute("aria-haspopup")) setTimeout(() => setOpened(false), 0);
        }}
      >
        <InTopBarMore.Provider value>
          <Stack gap="xs" align="stretch" className="cb-topbar-more">
            {children}
          </Stack>
        </InTopBarMore.Provider>
      </Popover.Dropdown>
    </Popover>
  );
}

/**
 * The icon button a page's own menu opens from. Folded into the "⋯", a second
 * bare "⋯" would say nothing, so there it shows its name (#811).
 */
export function TopBarMenuButton({
  label,
  ref,
  ...rest
}: { label: string; ref?: Ref<HTMLButtonElement> } & Record<string, unknown>) {
  const inMore = useContext(InTopBarMore);
  return inMore ? (
    <Button ref={ref} variant="default" leftSection={<IconDots size={16} />} {...rest}>
      {label}
    </Button>
  ) : (
    <ActionIcon ref={ref} variant="default" size={40} aria-label={label} {...rest}>
      <IconDots size={18} />
    </ActionIcon>
  );
}
