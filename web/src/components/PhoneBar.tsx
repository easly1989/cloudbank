import { Drawer, Stack, UnstyledButton } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import {
  IconArrowLeft,
  IconDots,
  IconEye,
  IconEyeOff,
  IconHelp,
  IconMenu2,
  IconPlus,
  IconSearch,
} from "@tabler/icons-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { useTour } from "../onboarding/tourContext";
import { togglePrivacy, usePrivacy } from "../privacy";
import { useWallet } from "../wallet/WalletProvider";
import { useQuickEntry } from "./dashboard/useQuickEntry";
import { GlobalSearch } from "./GlobalSearch";
import { NewNavPagesNotice } from "./NewNavPagesNotice";
import { type BarAction, type PhoneBarSpec, mergeBar, usePhoneBarSpec } from "./phoneBarSpec";
import { SHEET_Z } from "./phoneSheet";
import { SidebarFoot } from "./SidebarFoot";
import { SidebarHead } from "./SidebarHead";
import { SidebarNav } from "./SidebarNav";
import { UpdateCard } from "./updates/UpdateCard";
import { useUpdateCard } from "./updates/updateModel";
import classes from "./PhoneBar.module.css";

// The phone's frame (#825, the #824 mockup): under 768px every page has the
// same bar at the bottom, where the thumb is. Menu opens the navigation the
// sidebar holds on a wider screen, Search the wallet's search, the raised
// middle button the page's main action, the Filters slot what the page puts
// there, and More the page's other actions, then Hide amounts and the tour.
// Menu and More open as sheets over the page, above the bar, which stays in
// view with the open one marked.

const PHONE = "(max-width: 47.99em)";
const usePhone = () => useMediaQuery(PHONE, false, { getInitialValueInEffect: false });

/** The bar of the app's pages: Add transaction and the search unless the page says otherwise. */
export function AppPhoneBar() {
  const phone = usePhone();
  return phone ? <AppBar /> : null;
}

function AppBar() {
  const { t } = useTranslation();
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  const quick = useQuickEntry(walletId);
  const [searching, setSearching] = useState(false);
  const base: PhoneBarSpec = {
    main: {
      label: t("transactions.add"),
      short: t("transactions.addShort"),
      icon: IconPlus,
      // The overview's tour points at its Add transaction.
      tour: "quick-add",
      // With no account yet, the register says how to make one.
      ...(quick.account ? { onClick: quick.open } : { to: "/transactions" }),
    },
    search: {
      label: t("search.open"),
      short: t("search.short"),
      icon: IconSearch,
      onClick: () => setSearching(true),
    },
  };
  return (
    <>
      <Bar base={base} privacy />
      {quick.form}
      {currentWallet && (
        <GlobalSearch
          walletId={walletId}
          opened={searching}
          onOpen={() => setSearching(true)}
          onClose={() => setSearching(false)}
        />
      )}
    </>
  );
}

/**
 * Settings' bar: Find a setting, nothing in the middle unless the section has
 * an action, and More with the section's tour and the way back. Settings has
 * no eye (#626), so More has no Hide amounts.
 */
export function SettingsPhoneBar({ base }: { base: PhoneBarSpec }) {
  const { t } = useTranslation();
  const phone = usePhone();
  if (!phone) return null;
  // The settings tour's last step points at the way back: here, More.
  const back: BarAction = {
    label: t("settings.back"),
    icon: IconArrowLeft,
    to: "/",
    tour: "settings-back",
  };
  return <Bar base={{ main: null, ...base }} end={[back]} />;
}

type Sheet = "menu" | "more" | null;

const SHEET_ID = "phone-bar-sheet";

function Bar({
  base,
  privacy = false,
  end = [],
}: {
  base: PhoneBarSpec;
  /** More ends with Hide amounts. */
  privacy?: boolean;
  /** Rows after the tour, at the very end of More. */
  end?: BarAction[];
}) {
  const { t } = useTranslation();
  const { start } = useTour();
  const privateOn = usePrivacy();
  const update = useUpdateCard();
  const spec = mergeBar(base, usePhoneBarSpec());
  const [sheet, setSheet] = useState<Sheet>(null);
  // What the sheet holds, kept while it slides away.
  const [shown, setShown] = useState<Exclude<Sheet, null>>("more");
  // A row's action runs once More has closed and given the focus back, so a
  // dialog it opens keeps the focus.
  const [pending, setPending] = useState<(() => void) | null>(null);
  const toggle = (s: Exclude<Sheet, null>) => {
    // A row picked just before is dropped, not run when this sheet closes.
    setPending(null);
    setShown(s);
    setSheet((o) => (o === s ? null : s));
    // Menu to More or back swaps what the open sheet holds: the focus, which
    // was in what has gone, goes to the sheet's close button.
    if (sheet !== null && sheet !== s)
      document.querySelector<HTMLElement>(`#${SHEET_ID} button`)?.focus();
  };
  const close = () => setSheet(null);

  const tour = spec.tour;
  const more: BarAction[] = [
    ...(spec.more ?? []).filter((a): a is BarAction => !!a),
    ...(privacy
      ? [
          {
            label: t(privateOn ? "privacy.show" : "privacy.hide"),
            icon: privateOn ? IconEyeOff : IconEye,
            onClick: togglePrivacy,
          },
        ]
      : []),
    ...(tour ? [{ label: t("tours.replay"), icon: IconHelp, onClick: () => start(tour) }] : []),
    ...end,
  ];
  const pageRows = (spec.more ?? []).filter(Boolean).length;
  // A tour step that pointed at a header button now in More points at More.
  const moreTours = more.flatMap((a) => (a.tour ? [a.tour] : [])).join(" ");

  return (
    <>
      <nav className={classes.bar} aria-label={t("phoneBar.label")} data-phone-bar>
        <Slot
          // The overview's tour points at the navigation: here, the Menu.
          action={{ label: t("phoneBar.menu"), icon: IconMenu2, tour: "nav" }}
          open={sheet === "menu"}
          controls={SHEET_ID}
          onClick={() => toggle("menu")}
          // A newer CloudBank is out: its card is in the menu (#582).
          dot={update.visible && sheet !== "menu"}
        />
        <Slot action={spec.search} />
        {spec.main ? <Main action={spec.main} /> : <span aria-hidden />}
        <Slot action={spec.filters} open={spec.filters?.open} />
        <Slot
          action={{ label: t("topbar.more"), icon: IconDots, tour: moreTours || undefined }}
          open={sheet === "more"}
          controls={SHEET_ID}
          onClick={() => toggle("more")}
        />
      </nav>
      <Drawer
        opened={sheet !== null}
        onClose={close}
        position="bottom"
        size="auto"
        zIndex={SHEET_Z}
        attributes={{ content: { id: SHEET_ID } }}
        title={shown === "menu" ? t("phoneBar.menu") : t("topbar.more")}
        closeButtonProps={{ "aria-label": t("common.close") }}
        classNames={{
          overlay: classes.above,
          inner: classes.above,
          content: classes.sheet,
          header: classes.sheetHead,
          title: classes.sheetTitle,
          body: shown === "menu" ? `${classes.sheetBody} cb-sidebar` : classes.sheetBody,
        }}
        onExitTransitionEnd={() => {
          setPending(null);
          pending?.();
        }}
      >
        {shown === "menu" && <MenuBody onNavigate={close} />}
        {shown === "more" &&
          more.map((a, i) => (
            <MoreRow
              key={`${a.label}-${i}`}
              action={a}
              rule={i === pageRows && pageRows > 0}
              pressed={a.onClick === togglePrivacy ? privateOn : undefined}
              onPick={() => {
                if (a.onClick) setPending(() => a.onClick ?? null);
                close();
              }}
            />
          ))}
      </Drawer>
    </>
  );
}

/** The navigation, as the sidebar holds it on a wider screen. */
function MenuBody({ onNavigate }: { onNavigate: () => void }) {
  return (
    <Stack gap="md">
      <SidebarHead railMode={false} onNavigate={onNavigate} />
      <SidebarNav railMode={false} onNavigate={onNavigate} />
      <NewNavPagesNotice />
      <UpdateCard />
      <SidebarFoot railMode={false} onNavigate={onNavigate} onToggleCollapse={() => {}} />
    </Stack>
  );
}

/**
 * A button's name: the whole one, led by the word under the icon where the
 * whole one does not contain it ("Neu, Konto hinzufügen"), so what is read
 * out always includes what is seen (WCAG 2.5.3) in every language.
 */
function nameOf(a: BarAction) {
  const seen = a.short ?? a.label;
  return a.label.toLowerCase().includes(seen.toLowerCase()) ? a.label : `${seen}, ${a.label}`;
}

/** What a button shows of an action: the icon, a number on it, the word under it. */
function Face({ action, size }: { action: BarAction; size: number }) {
  const Icon = action.icon;
  return (
    <>
      <Icon size={size} stroke={1.75} aria-hidden />
      <span className={classes.label}>{action.short ?? action.label}</span>
      {/* After the word, though drawn on the icon: the text a speech user
          reads off the button ("Review 1") is then the start of its name
          ("Review, 1"), as WCAG 2.5.3 asks. */}
      {!!action.count && (
        <>
          {" "}
          <span className={classes.count} aria-hidden>
            {action.count}
          </span>
        </>
      )}
    </>
  );
}

/** One of the bar's four plain slots; an empty one keeps its column. */
function Slot({
  action,
  open,
  controls,
  onClick,
  dot = false,
}: {
  action: BarAction | null | undefined;
  open?: boolean;
  /** The sheet it opens. */
  controls?: string;
  onClick?: () => void;
  dot?: boolean;
}) {
  const { t } = useTranslation();
  if (!action) return <span aria-hidden />;
  const name = action.count
    ? t("phoneBar.withCount", { label: nameOf(action), n: action.count })
    : nameOf(action);
  return (
    <ActionButton
      action={action}
      className={classes.slot}
      aria-label={name}
      aria-expanded={open}
      aria-haspopup={controls ? "dialog" : undefined}
      aria-controls={controls}
      data-open={open || undefined}
      onClick={onClick}
    >
      <Face action={action} size={22} />
      {dot && <span className={classes.dot} aria-hidden />}
    </ActionButton>
  );
}

/** The raised button in the middle: the page's main action. */
function Main({ action }: { action: BarAction }) {
  const Icon = action.icon;
  return (
    <ActionButton action={action} className={classes.main} aria-label={nameOf(action)}>
      <span className={classes.disc}>
        <Icon size={26} stroke={2} aria-hidden />
      </span>
      <span className={classes.label}>{action.short ?? action.label}</span>
    </ActionButton>
  );
}

/** A row in More: the icon, the name, and a line under it when there is one. */
function MoreRow({
  action,
  rule,
  pressed,
  onPick,
}: {
  action: BarAction;
  rule: boolean;
  pressed?: boolean;
  onPick: () => void;
}) {
  const Icon = action.icon;
  return (
    <>
      {rule && <div className={classes.rule} role="separator" />}
      <ActionButton action={action} className={classes.row} aria-pressed={pressed} onClick={onPick}>
        <Icon size={22} stroke={1.75} aria-hidden />
        <span className={classes.rowText}>
          <b>{action.label}</b>
          {action.hint && <span>{action.hint}</span>}
        </span>
      </ActionButton>
    </>
  );
}

/** A button, or a link when the action goes somewhere. */
function ActionButton({
  action,
  onClick,
  children,
  ...rest
}: {
  action: BarAction;
  onClick?: () => void;
  children: ReactNode;
  className: string;
  "aria-label"?: string;
  "aria-expanded"?: boolean;
  "aria-haspopup"?: "dialog";
  "aria-controls"?: string;
  "aria-pressed"?: boolean;
  "data-open"?: boolean;
}) {
  const run = onClick ?? action.onClick;
  const common = { ...rest, "data-tour": action.tour, disabled: action.disabled };
  return action.to && !action.disabled ? (
    <UnstyledButton component={Link} to={action.to} onClick={onClick} {...common}>
      {children}
    </UnstyledButton>
  ) : (
    <UnstyledButton type="button" onClick={run} {...common}>
      {children}
    </UnstyledButton>
  );
}
