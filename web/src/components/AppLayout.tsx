import {
  AppShell,
  Box,
  Burger,
  Center,
  Group,
  Indicator,
  Loader,
  ScrollArea,
  Stack,
  Text,
  useMantineColorScheme,
} from "@mantine/core";
import { useDisclosure, useHotkeys, useMediaQuery } from "@mantine/hooks";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Outlet, useLocation } from "react-router-dom";

import { savePreferences } from "../api/client";
import { DemoChrome } from "../demo/DemoChrome";
import { useAuth } from "../auth/AuthProvider";
import { loadFallbackLanguage } from "../i18n";
import { togglePrivacy } from "../privacy";
import { useWallet } from "../wallet/WalletProvider";
import { AppFooter } from "./AppFooter";
import {
  SIDEBAR_BLOCK_GAP,
  SIDEBAR_PAD_X,
  SIDEBAR_PAD_Y,
  SIDEBAR_RAIL_WIDTH,
  SIDEBAR_WIDTH,
} from "./shellTheme";
import { Logo } from "./Logo";
import { NewNavPagesNotice } from "./NewNavPagesNotice";
import { NotificationBell } from "./NotificationBell";
import { PageErrorBoundary } from "./PageErrorBoundary";
import { SidebarFoot } from "./SidebarFoot";
import { SidebarHead } from "./SidebarHead";
import { UpdateCard } from "./updates/UpdateCard";
import { useUpdateCard } from "./updates/updateModel";
import { SidebarNav } from "./SidebarNav";

export function AppLayout() {
  const [opened, { toggle, close }] = useDisclosure();
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { currentWallet } = useWallet();
  const qc = useQueryClient();
  const { setColorScheme } = useMantineColorScheme();
  const location = useLocation();
  const updateCard = useUpdateCard();
  // Privacy mode on and off from anywhere (#626); not while typing in a field.
  useHotkeys([["shift+H", togglePrivacy]]);

  // Desktop sidebar collapse to an icon-only rail, remembered per user. The rail
  // only applies on desktop; the mobile drawer always shows full labels.
  const [collapsed, setCollapsed] = useState(() => user?.preferences?.sidebarCollapsed ?? false);
  const isDesktop = useMediaQuery("(min-width: 48em)");
  const railMode = collapsed && !!isDesktop;
  // On a touch screen the footer leaves the fixed bar for the end of the page.
  // Its links need 44px for a finger (#465), and five of them wrap to two lines
  // on a phone — 88px of permanent bar, where 36 was already cutting the second
  // line off. At the end of the page it costs nothing until it is reached.
  const touch = useMediaQuery("(pointer: coarse)");
  // The reader can turn the footer off (Settings › Appearance, #513); what it
  // carries is also in Settings › About, so nothing becomes unreachable.
  const showFooter = user?.preferences?.showFooter ?? true;
  const persistCollapsed = useMutation({
    mutationFn: (next: boolean) => savePreferences(qc, { sidebarCollapsed: next }),
  });
  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    persistCollapsed.mutate(next);
  };

  // The frame is drawn: English, the fallback, can download now (i18n) (#835).
  useEffect(() => {
    void loadFallbackLanguage();
  }, []);

  // Apply the user's server-persisted language and theme on load (and whenever
  // they change them in Preferences). The header toggles still work locally.
  useEffect(() => {
    if (user?.locale && user.locale !== i18n.resolvedLanguage) {
      void i18n.changeLanguage(user.locale);
    }
    if (user?.theme) {
      setColorScheme(user.theme as "auto" | "light" | "dark");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.locale, user?.theme]);

  return (
    <AppShell
      // No bar across the top: the style tile puts the product, the wallet and
      // the search at the head of the sidebar, and the page's own actions in
      // its header. A phone still needs somewhere to open the drawer from, so
      // the bar survives there and only there.
      header={{ height: 48, collapsed: !!isDesktop }}
      navbar={{
        width: railMode ? SIDEBAR_RAIL_WIDTH : SIDEBAR_WIDTH,
        breakpoint: "sm",
        collapsed: { mobile: !opened },
      }}
      footer={{ height: 36, collapsed: !!touch || !showFooter }}
      padding="md"
    >
      <AppShell.Header hiddenFrom="sm">
        <Group h="100%" px="md" gap="xs" wrap="nowrap">
          {/* On a phone the menu hides the update card, so its button says
              there is something in it (#582). */}
          <Indicator inline disabled={!updateCard.visible || opened} size={8} offset={12}>
            <Burger
              opened={opened}
              onClick={toggle}
              size="sm"
              aria-label={t("nav.toggleSidebar")}
            />
          </Indicator>
          <Logo size={22} />
          <Text fw={700} truncate>
            {currentWallet?.title ?? t("app.name")}
          </Text>
          {/* The bell's place on a phone (#685): the page header has no room. */}
          <Box ml="auto">
            <NotificationBell size={36} variant="subtle" />
          </Box>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar
        className="cb-sidebar"
        data-tour="nav"
        style={{ padding: `${SIDEBAR_PAD_Y}px ${SIDEBAR_PAD_X}px` }}
      >
        {/* The nav scrolls; the foot does not. Settings is the one
              destination reachable from anywhere, so it must not depend on how
              far down a long list of pages the reader has scrolled. */}
        <Stack h="100%" gap={SIDEBAR_BLOCK_GAP} justify="space-between">
          <SidebarHead railMode={railMode} onNavigate={close} />
          <ScrollArea style={{ flex: 1, minHeight: 0 }} type="scroll">
            <SidebarNav railMode={railMode} onNavigate={close} />
          </ScrollArea>
          {/* Pages added since a customised menu was saved (#537). */}
          {!railMode && <NewNavPagesNotice />}
          {/* A newer CloudBank is out, for admins (#582). */}
          {!railMode && <UpdateCard />}
          <SidebarFoot railMode={railMode} onNavigate={close} onToggleCollapse={toggleCollapsed} />
        </Stack>
      </AppShell.Navbar>

      <AppShell.Main>
        {__DEMO__ && <DemoChrome />}
        {/* Each page is a lazy chunk; show a loader in the content area (the
              shell stays put) while it loads. A page that throws is replaced
              by a message, the shell stays usable, and any navigation (the
              location key changes on every one) clears it (#518). */}
        <PageErrorBoundary resetKey={location.key}>
          <Suspense
            fallback={
              <Center mih="60vh">
                <Loader />
              </Center>
            }
          >
            <Outlet />
          </Suspense>
        </PageErrorBoundary>
        {touch && showFooter && (
          <Box component="footer" mt="xl" className="cb-footer-inline">
            <AppFooter compact />
          </Box>
        )}
      </AppShell.Main>

      {!touch && showFooter && (
        <AppShell.Footer>
          <AppFooter />
        </AppShell.Footer>
      )}
    </AppShell>
  );
}
