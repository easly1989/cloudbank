import {
  AppShell,
  Box,
  Center,
  Loader,
  ScrollArea,
  Stack,
  useMantineColorScheme,
} from "@mantine/core";
import { useHotkeys, useMediaQuery } from "@mantine/hooks";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Outlet, useLocation } from "react-router-dom";

import { savePreferences } from "../api/client";
import { DemoChrome } from "../demo/DemoChrome";
import { useAuth } from "../auth/AuthProvider";
import { loadFallbackLanguage } from "../i18n";
import { togglePrivacy } from "../privacy";
import { AppFooter } from "./AppFooter";
import {
  SIDEBAR_BLOCK_GAP,
  SIDEBAR_PAD_X,
  SIDEBAR_PAD_Y,
  SIDEBAR_RAIL_WIDTH,
  SIDEBAR_WIDTH,
} from "./shellTheme";
import { NewNavPagesNotice } from "./NewNavPagesNotice";
import { PageErrorBoundary } from "./PageErrorBoundary";
import { AppPhoneBar } from "./PhoneBar";
import { SidebarFoot } from "./SidebarFoot";
import { SidebarHead } from "./SidebarHead";
import { UpdateCard } from "./updates/UpdateCard";
import { SidebarNav } from "./SidebarNav";
import { TopBar } from "./TopBar";
import { TOP_BAR_HEIGHT, TopBarSlotsContext } from "./topBarSlots";

export function AppLayout() {
  const { i18n } = useTranslation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const { setColorScheme } = useMantineColorScheme();
  const location = useLocation();
  // The bar's three places, filled by each page's PageHeader (#811).
  const [titleEl, setTitleEl] = useState<HTMLElement | null>(null);
  const [toolsEl, setToolsEl] = useState<HTMLElement | null>(null);
  const [mainEl, setMainEl] = useState<HTMLElement | null>(null);
  const slots = useMemo(
    () => ({ title: titleEl, tools: toolsEl, main: mainEl }),
    [titleEl, toolsEl, mainEl],
  );
  // Privacy mode on and off from anywhere (#626); not while typing in a field.
  useHotkeys([["shift+H", togglePrivacy]]);

  // Desktop sidebar collapse to an icon-only rail, remembered per user. The rail
  // only applies on desktop; the mobile drawer always shows full labels.
  const [collapsed, setCollapsed] = useState(() => user?.preferences?.sidebarCollapsed ?? false);
  const isDesktop = useMediaQuery("(min-width: 48em)");
  const railMode = collapsed && !!isDesktop;
  // The footer leaves the fixed bar for the end of the page on a touch screen,
  // on a phone, and in a window too narrow for its one line. A finger needs
  // 44px links (#465), five of which wrap to two lines: 88px of permanent bar.
  // A phone's bottom bar (#825) takes the bottom edge. And the 36px bar holds
  // one line only: the longest locale's (French) needs a 1280px window beside
  // the full sidebar, 1120px beside the rail; narrower, its last links were cut
  // off (#912). At the end of the page it costs nothing until it is reached.
  // Read on the first render, so a narrow window never flashes the fixed bar.
  const fitsBar = useMediaQuery(railMode ? "(min-width: 70em)" : "(min-width: 80em)", false, {
    getInitialValueInEffect: false,
  });
  const coarse = useMediaQuery("(pointer: coarse)", false, { getInitialValueInEffect: false });
  const inlineFooter = coarse || isDesktop === false || !fitsBar;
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
    <TopBarSlotsContext.Provider value={slots}>
      <AppShell
        // The bar over the content (#811, A1 of the #810 mockup): the page's
        // title, tools and main action. "alt" keeps it beside the sidebar, which
        // keeps the window's full height with the brand and the wallet at its
        // head; the search moved from there into the bar.
        layout="alt"
        header={{ height: TOP_BAR_HEIGHT }}
        navbar={{
          width: railMode ? SIDEBAR_RAIL_WIDTH : SIDEBAR_WIDTH,
          breakpoint: "sm",
          // On a phone the navigation is the bottom bar's Menu (#825).
          collapsed: { mobile: true },
        }}
        footer={{ height: 36, collapsed: !!inlineFooter || !showFooter }}
        padding="md"
      >
        <AppShell.Header>
          <TopBar setTitle={setTitleEl} setTools={setToolsEl} setMain={setMainEl} />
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
            <SidebarHead railMode={railMode} />
            <ScrollArea style={{ flex: 1, minHeight: 0 }} type="scroll">
              <SidebarNav railMode={railMode} />
            </ScrollArea>
            {/* Pages added since a customised menu was saved (#537). */}
            {!railMode && <NewNavPagesNotice />}
            {/* A newer CloudBank is out, for admins (#582). */}
            {!railMode && <UpdateCard />}
            <SidebarFoot railMode={railMode} onToggleCollapse={toggleCollapsed} />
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
          {inlineFooter && showFooter && (
            <Box component="footer" mt="xl" className="cb-footer-inline">
              <AppFooter compact />
            </Box>
          )}
        </AppShell.Main>

        {!inlineFooter && showFooter && (
          <AppShell.Footer>
            <AppFooter />
          </AppShell.Footer>
        )}
      </AppShell>
      <AppPhoneBar />
    </TopBarSlotsContext.Provider>
  );
}
