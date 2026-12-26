import {
  ActionIcon,
  Group,
  Loader,
  TextInput,
  Title,
  UnstyledButton,
  VisuallyHidden,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconArrowLeft, IconChevronDown, IconSearch, IconX } from "@tabler/icons-react";
import { Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";

import { useAuth } from "../../auth/AuthProvider";
import { useStoredLook } from "../../auth/useStoredLook";
import { NotificationBell } from "../../components/NotificationBell";
import { PageErrorBoundary } from "../../components/PageErrorBoundary";
import { SettingsPhoneBar } from "../../components/PhoneBar";
import { PhoneChoiceSheet } from "../../components/PhoneChoiceSheet";
import { focusField } from "../../components/phoneBarSpec";
import { DemoChrome } from "../../demo/DemoChrome";
import { loadFallbackLanguage } from "../../i18n";
import { TourButton } from "../../onboarding/TourButton";
import type { TourId } from "../../onboarding/tours";
import { useWallet } from "../../wallet/WalletProvider";
import { useInApp } from "../../bootQueries";
import { HINT_VALUES, useRowContext } from "./rowContext";
import { SettingRow, SettingsGroup } from "./SettingRow";
import {
  SETTING_ROWS,
  SETTINGS_SECTIONS,
  rowHref,
  rowVisible,
  hintKey,
  searchRows,
  visibleSections,
  type SettingRowDef,
  type SettingsSection,
} from "./sections";
import classes from "./Settings.module.css";

// The pages with a tour of their own (#421), by their path under /settings/.
// The screen's own tour sits on Personalisation, the one page that has all
// three of its targets (the nav, the entry sheet's fields and the way back).
const PAGE_TOURS: Partial<Record<string, TourId>> = {
  personalization: "settings",
  wallet: "data",
  "connections/bank-sync": "bankSync",
  "connections/mail": "mail",
};

const FIND_ID = "settings-find";

/**
 * Settings is its own screen, not a page inside the app (#800, after Windows
 * 11 Settings): the app's navigation is replaced by the settings nav, with
 * who you are, a search over every setting and the eight sections, and the
 * only way back is one link at its top. Settings is somewhere you go, do a
 * thing and leave.
 *
 * Sections and their sub-pages are routes, so each one is a link you can send
 * someone, and `#row` scrolls to a row and marks it.
 */
export function SettingsLayout() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { currentWallet } = useWallet();
  const { pathname, hash, key } = useLocation();

  // The frame is drawn: English, the fallback, can download now, as in the
  // app's layout (#835).
  useEffect(() => {
    void loadFallbackLanguage();
  }, []);

  useStoredLook();
  const ctx = useRowContext();
  const sections = visibleSections(ctx);
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const phone = useMediaQuery("(max-width: 47.99em)", false, { getInitialValueInEffect: false });
  // The phone's section picker (#926), a sheet from the top bar's title.
  const [picking, setPicking] = useState(false);
  // On a phone the find field is out of sight until the bar's Find focuses
  // it; once found it stays, so the page does not jump under the finger.
  const [findShown, setFindShown] = useState(false);

  const path = pathname.replace(/^\/settings\/?/, "").replace(/\/$/, "");
  const current = sections.find((s) => path === s.id || path.startsWith(`${s.id}/`));
  const sub = current && path !== current.id ? SETTING_ROWS.find((r) => r.to === path) : undefined;
  // In the app, the address of what is not there leads home. The Bank sync page
  // is there, with nothing for its tour to point at.
  const gone =
    ctx.app &&
    (SETTINGS_SECTIONS.some((s) => s.id === path.split("/")[0] && !sections.includes(s)) ||
      SETTING_ROWS.some((r) => r.to === path && !rowVisible(r, ctx)));
  const tour = ctx.app && path === "connections/bank-sync" ? undefined : PAGE_TOURS[path];

  // A new page closes the search.
  const [seenPath, setSeenPath] = useState(pathname);
  if (pathname !== seenPath) {
    setSeenPath(pathname);
    setQuery("");
    setFindShown(false);
  }

  // `#row`: scroll to the row once its page has drawn it, and mark it.
  useEffect(() => {
    if (!hash) return;
    const id = decodeURIComponent(hash.slice(1));
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const find = () => {
      const el = document.getElementById(id);
      if (!el) {
        if (++tries < 60) timer = setTimeout(find, 50);
        return;
      }
      // An opened expander taller than half the screen shows from its top.
      el.scrollIntoView({ block: el.offsetHeight > window.innerHeight / 2 ? "start" : "center" });
      el.classList.add(classes.flash);
      timer = setTimeout(() => el.classList.remove(classes.flash), 1600);
    };
    find();
    return () => clearTimeout(timer);
  }, [pathname, hash, key]);

  const label = (s: SettingsSection) => t(s.labelKey);
  const title = sub
    ? t(sub.titleKey)
    : current?.id === "wallet" && currentWallet
      ? `${label(current)} · ${currentWallet.title}`
      : current
        ? label(current)
        : "";
  const searching = query.trim() !== "";
  const found = searching
    ? searchRows(query, ctx, (r) => `${t(r.titleKey)} ${t(hintKey(r, ctx.app), HINT_VALUES)}`)
    : [];

  const find = (
    <TextInput
      id={FIND_ID}
      className={phone ? `${classes.search} ${classes.phoneFind}` : classes.search}
      classNames={{ input: classes.searchInput }}
      wrapperProps={{ "data-shown": phone && !findShown && !query ? "no" : undefined }}
      type="search"
      value={query}
      onFocus={() => setFindShown(true)}
      onChange={(e) => setQuery(e.currentTarget.value)}
      onKeyDown={(e) => e.key === "Escape" && setQuery("")}
      placeholder={t("settings.search")}
      aria-label={t("settings.search")}
      rightSection={
        searching ? (
          <UnstyledButton
            aria-label={t("settings.searchClear")}
            onClick={() => setQuery("")}
            style={{ display: "flex" }}
          >
            <IconX size={16} />
          </UnstyledButton>
        ) : (
          <IconSearch size={16} />
        )
      }
    />
  );

  return (
    <div className={classes.screen}>
      {phone ? (
        // A phone (#926, the #824 mockup): the app's top bar, its title the
        // section you are in, which opens the others; a sub-page has a way
        // back to its section instead. The way out is in the bar's More.
        <header className={classes.top}>
          {sub && current && (
            <ActionIcon
              component={Link}
              to={`/settings/${current.id}`}
              variant="subtle"
              color="gray"
              size={44}
              className={classes.topBack}
              aria-label={t("settings.backToSection", { section: label(current) })}
            >
              <IconArrowLeft size={22} />
            </ActionIcon>
          )}
          <Title order={1} className={classes.topTitle}>
            {searching || sub ? (
              <span className={classes.topName}>
                {searching ? t("settings.searchTitle") : title}
              </span>
            ) : (
              <UnstyledButton
                className={classes.pick}
                data-tour="settings-rail"
                aria-haspopup="dialog"
                aria-expanded={picking}
                onClick={() => setPicking(true)}
              >
                <span className={classes.pickName}>
                  <span className={classes.topName}>
                    {current ? label(current) : t("settings.title")}
                  </span>
                  <IconChevronDown size={18} stroke={2} aria-hidden />
                </span>
                <span className={classes.pickSub}>
                  {/* The wallet's settings are this wallet's: its name says which. */}
                  {current?.id === "wallet" && currentWallet
                    ? currentWallet.title
                    : t("settings.phoneSub", { count: sections.length })}
                </span>
                {/* Said after what it shows, so the name keeps the words on screen. */}
                <VisuallyHidden>{t("settings.pickHint")}</VisuallyHidden>
              </UnstyledButton>
            )}
          </Title>
          <NotificationBell size={40} variant="subtle" />
        </header>
      ) : (
        <nav aria-label={t("settings.title")} className={classes.nav} data-tour="settings-rail">
          {/* One way out, and it says where it goes. */}
          <Link to="/" className={classes.back} data-tour="settings-back">
            <IconArrowLeft size={14} />
            {t("settings.back")}
          </Link>
          {/* The app's one person has no name to show. */}
          {!ctx.app && (
            <div className={classes.me}>
              <span className={classes.avatar} aria-hidden>
                {(user?.username ?? "?").slice(0, 1).toUpperCase()}
              </span>
              <div style={{ minWidth: 0 }}>
                <div className={classes.meName}>{user?.username}</div>
                <div className={classes.meRole}>
                  {[
                    user?.isAdmin ? t("settings.roleAdmin") : t("settings.roleUser"),
                    currentWallet?.title,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              </div>
            </div>
          )}
          {find}
          <div className={classes.sections}>
            {sections.map((s) => (
              <NavLink
                key={s.id}
                to={`/settings/${s.id}`}
                className={classes.navItem}
                aria-current={current?.id === s.id ? "page" : undefined}
                onClick={() => setQuery("")}
              >
                <s.icon size={18} />
                <span style={{ flex: 1, minWidth: 0 }}>{label(s)}</span>
              </NavLink>
            ))}
          </div>
        </nav>
      )}

      <main className={classes.main}>
        {phone && find}
        <div className={classes.inner}>
          {__DEMO__ && (
            <div className="cb-demo-inline">
              <DemoChrome />
            </div>
          )}
          {/* On a phone the title and the bell are in the top bar. */}
          {!phone && (
            <div className={classes.head}>
              <div className={classes.titleLine}>
                {/* A sub-page names its section first, a link back to it. */}
                {!searching && sub && current && (
                  <nav aria-label={t("settings.breadcrumb")} className={classes.crumbs}>
                    <Link to={`/settings/${current.id}`} className={classes.crumb}>
                      {label(current)}
                    </Link>
                    <span className={classes.crumb} aria-hidden>
                      ›
                    </span>
                  </nav>
                )}
                <h1 className={classes.h1}>{searching ? t("settings.searchTitle") : title}</h1>
              </div>
              {/* Settings has its own header, so the bell is here too (#685). */}
              <Group gap="xs" wrap="nowrap">
                <NotificationBell size={40} />
                {/* On a phone the tour is in the bottom bar's More (#825). */}
                {tour && !searching && <TourButton id={tour} size={40} />}
              </Group>
            </div>
          )}
          {searching ? (
            <SearchResults query={query} found={found} onPick={() => setQuery("")} />
          ) : (
            // A page that throws leaves the nav in place (#518).
            <PageErrorBoundary resetKey={key}>
              <Suspense fallback={<Loader />}>
                {gone ? <Navigate to="/settings/home" replace /> : <Outlet />}
              </Suspense>
            </PageErrorBoundary>
          )}
          {/* Said aloud as the results change; the list itself is not. After
              the page, so the page's first card is the first thing in it. */}
          <VisuallyHidden aria-live="polite">
            {searching && found.length > 0
              ? t("settings.searchCount", { count: found.length })
              : ""}
          </VisuallyHidden>
        </div>
      </main>
      <SettingsPhoneBar
        base={{
          search: {
            label: t("settings.search"),
            short: t("phoneBar.find"),
            icon: IconSearch,
            onClick: () => focusField(`#${FIND_ID}`),
          },
          tour: searching ? undefined : tour,
        }}
      />
      {phone && (
        <PhoneChoiceSheet
          opened={picking}
          onClose={() => setPicking(false)}
          title={t("settings.title")}
          options={sections.map((s) => ({ value: s.id, label: label(s) }))}
          value={current?.id ?? ""}
          onChange={(id) => {
            setQuery("");
            navigate(`/settings/${id}`);
          }}
        />
      )}
    </div>
  );
}

/** Every row whose name or description matches, by section. */
function SearchResults({
  query,
  found,
  onPick,
}: {
  query: string;
  found: SettingRowDef[];
  onPick: () => void;
}) {
  const { t } = useTranslation();
  const app = useInApp();
  if (found.length === 0) {
    return (
      <p role="status" className={classes.groupHint} style={{ fontSize: 14 }}>
        {t("settings.searchNone", { query: query.trim() })}
      </p>
    );
  }
  return (
    <>
      {SETTINGS_SECTIONS.map((s) => {
        const rows = found.filter((r) => r.section === s.id);
        if (rows.length === 0) return null;
        return (
          <SettingsGroup key={s.id} title={t(s.labelKey)}>
            {rows.map((r) => (
              <SettingRow
                key={r.id}
                icon={r.icon}
                title={t(r.titleKey)}
                description={t(hintKey(r, app), HINT_VALUES)}
                to={rowHref(r)}
                onClick={onPick}
              />
            ))}
          </SettingsGroup>
        );
      })}
    </>
  );
}
