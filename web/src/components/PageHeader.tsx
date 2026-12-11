import { Group, Text, Title } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { TourButton } from "../onboarding/TourButton";
import type { TourId } from "../onboarding/tours";
import { type PhoneBarSpec, usePhoneBar } from "./phoneBarSpec";
import { PrivacyButton } from "./PrivacyButton";
import { TopBarMore } from "./TopBar";
import { useTopBarSlots } from "./topBarSlots";

// The one page header in the app: what the page is called, its tools and its
// main action, all in the bar over the content (#811), and optionally a line
// under the bar saying what the page is for.
//
// It exists because the alternative had grown into sixteen slightly different
// headers, and a reader moving between pages pays for every difference without
// ever being told why. The bar takes that further: the bell, the privacy eye
// (#626), the page's "?" (#421) and its main action sit in the same place on
// every page, so nothing moves when the page changes.
//
// The bar holds, left to right: the title, the search, the bell, the eye and
// the "?", the page's other buttons, a rule and the main action. When the bar
// is too narrow for the other buttons beside the whole title, they fold into a
// "⋯". On a phone the bar keeps only the title and the bell: the main action,
// the page's buttons, the eye and the "?" are in the bottom bar (#825), which
// the page fills through `bar`.
export function PageHeader({
  title,
  hint,
  actions,
  main,
  tour,
  beside,
  bar,
}: {
  /** Usually the page's name; the register passes a control, because there the
      name of the account *is* the title and switching it is one click. */
  title: ReactNode;
  /** One line on what the page is for, under the bar. Skip it when the title
      already says. */
  hint?: ReactNode;
  /** The page's other buttons, before the rule. */
  actions?: ReactNode;
  /** The page's main action, after the rule: a filled button with an icon, which
      is all a phone shows of it. */
  main?: ReactNode;
  /** The page's tour, run from the bar's "?" (#421). */
  tour?: TourId;
  /** Beside the title, in the bar: a fact about what the title names (the
      register's bank line, #535; on a phone, what it has to review, #921). */
  beside?: ReactNode;
  /** The phone's bottom bar: the page's main action, search, filters and
      More (#825). The tour goes in More by itself. */
  bar?: PhoneBarSpec;
}) {
  const slots = useTopBarSlots();
  const phone = useMediaQuery("(max-width: 47.99em)") ?? false;
  usePhoneBar({ tour, ...bar });
  // A bar under 700px (a tablet beside the sidebar) is laid out as a phone's:
  // the eye and the "?" go in the "⋯" too, and the main action shows its icon.
  const narrow = useBarNarrow(slots.title) || phone;
  const fold = useFold(slots.title, slots.tools, !narrow && !!actions);

  const icons = (
    <>
      <PrivacyButton size={40} />
      {tour && <TourButton id={tour} size={40} />}
    </>
  );
  const tools = phone ? null : narrow ? (
    <TopBarMore>
      <Group gap="xs" wrap="nowrap">
        {icons}
      </Group>
      {actions}
    </TopBarMore>
  ) : (
    <>
      {icons}
      {actions && (fold ? <TopBarMore>{actions}</TopBarMore> : actions)}
    </>
  );

  return (
    <>
      {slots.title &&
        createPortal(
          // A phone page with something beside its name spreads the two
          // across the bar (#921); every other title stays as it was.
          <Group
            gap={phone && beside ? 2 : "md"}
            wrap="nowrap"
            align="center"
            justify={phone && beside ? "space-between" : undefined}
            style={{ minWidth: 0, flex: phone && beside ? 1 : undefined }}
          >
            {/* On a phone a long name ends in "…" on purpose: the bar keeps
                its buttons and the page says the rest. */}
            <Title order={1} className="cb-topbar-h1" data-truncate-ok={phone || undefined}>
              {title}
            </Title>
            {beside}
          </Group>,
          slots.title,
        )}
      {slots.tools && tools && createPortal(tools, slots.tools)}
      {slots.main && main && !phone && createPortal(main, slots.main)}
      {hint && (
        <Text c="dimmed" size="sm" maw={680} className="cb-page-hint">
          {hint}
        </Text>
      )}
    </>
  );
}

/** Whether the bar is under 700px wide, measured on the bar itself. */
function useBarNarrow(titlePlace: HTMLElement | null) {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const bar = titlePlace?.parentElement;
    if (!bar) return;
    const watch = new ResizeObserver(() => setNarrow(bar.clientWidth < 700));
    watch.observe(bar);
    return () => watch.disconnect();
  }, [titlePlace]);
  return narrow;
}

/** Narrower than this, the title place counts as too small. */
const MIN_TITLE = 120;

/**
 * Whether the page's other buttons go into the "⋯": the bar's own width
 * decides, not the window's, since the sidebar (open or a rail) takes its
 * share. They fold when the title is cut short, and come back when the title
 * place has room for the width the fold saved, so a title that was cut only
 * while the page loaded gets them back.
 */
function useFold(titlePlace: HTMLElement | null, tools: HTMLElement | null, enabled: boolean) {
  const [fold, setFold] = useState(false);
  const unfolded = useRef(0);
  useEffect(() => {
    const bar = titlePlace?.parentElement;
    if (!enabled || !titlePlace || !tools || !bar) return;
    const check = () => {
      const h1 = titlePlace.querySelector<HTMLElement>(".cb-topbar-h1");
      if (!h1) return;
      const short = Math.max(h1.scrollWidth - h1.clientWidth, MIN_TITLE - titlePlace.clientWidth);
      // The title with what stands beside it (the register's bank line).
      const group = titlePlace.firstElementChild as HTMLElement | null;
      const used = group ? group.offsetWidth : h1.scrollWidth;
      const free = titlePlace.clientWidth - Math.max(used, MIN_TITLE);
      setFold((was) => {
        if (!was && short > 1) {
          unfolded.current = tools.clientWidth;
          return true;
        }
        return was && free < unfolded.current - tools.clientWidth + 16;
      });
    };
    const watch = new ResizeObserver(check);
    watch.observe(bar);
    watch.observe(titlePlace);
    return () => watch.disconnect();
  }, [titlePlace, tools, enabled]);
  return enabled && fold;
}
