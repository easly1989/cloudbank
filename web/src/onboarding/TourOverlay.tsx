import { ActionIcon, Box, Button, Group, Paper, Text } from "@mantine/core";
import { IconChevronLeft } from "@tabler/icons-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import type { TourStep } from "./tours";

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const CARD_WIDTH = 320;
const SPOTLIGHT_PAD = 6;
const GAP = 12; // distance between the target and the card
const MARGIN = 12; // minimum distance from the viewport edge

const hasBox = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.width >= 1 && r.height >= 1;
};

// The element a step points at. More than one can carry its name: an empty
// page's own Add button and the phone bar's + (#825), whose More button also
// carries the names of the rows it holds (`data-tour="a b"`). The bar's is the
// one on a phone, then the first that is shown, then the first.
function findTarget(target?: string): HTMLElement | null {
  if (!target) return null;
  const all = [...document.querySelectorAll<HTMLElement>(`[data-tour~="${target}"]`)];
  const shown = all.filter(hasBox);
  return shown.find((el) => el.closest("[data-phone-bar]")) ?? shown[0] ?? all[0] ?? null;
}

// Locate the on-screen rectangle of a step's target, or null when it isn't
// rendered or is hidden (e.g. the sidebar inside a closed mobile drawer).
function findRect(target?: string): Rect | null {
  const el = findTarget(target);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

// Place the step card next to its target, choosing whichever side has room
// (below → above → right → left), then clamp it so the WHOLE card — and its
// buttons — always stay within the viewport and remain clickable. Centred when
// there's no target.
function cardPosition(rect: Rect | null, cardW: number, cardH: number): CSSProperties {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxLeft = Math.max(MARGIN, vw - cardW - MARGIN);
  const maxTop = Math.max(MARGIN, vh - cardH - MARGIN);

  if (!rect) {
    return {
      top: clamp((vh - cardH) / 2, MARGIN, maxTop),
      left: clamp((vw - cardW) / 2, MARGIN, maxLeft),
    };
  }

  let top: number;
  let left: number;
  if (vh - (rect.top + rect.height) >= cardH + GAP + MARGIN) {
    // below
    top = rect.top + rect.height + GAP;
    left = rect.left;
  } else if (rect.top >= cardH + GAP + MARGIN) {
    // above
    top = rect.top - GAP - cardH;
    left = rect.left;
  } else if (vw - (rect.left + rect.width) >= cardW + GAP + MARGIN) {
    // right (e.g. a full-height sidebar target)
    left = rect.left + rect.width + GAP;
    top = rect.top;
  } else if (rect.left >= cardW + GAP + MARGIN) {
    // left
    left = rect.left - GAP - cardW;
    top = rect.top;
  } else {
    // no room on any side — overlay it but keep it fully on-screen below
    top = rect.top + rect.height + GAP;
    left = rect.left;
  }

  return { top: clamp(top, MARGIN, maxTop), left: clamp(left, MARGIN, maxLeft) };
}

export default function TourOverlay({
  steps: all,
  onClose,
}: {
  steps: TourStep[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  // The steps this page can show: one whose element is not in the page at all
  // is left out rather than shown centred over nothing. Decided once, as the
  // tour starts, so the count does not change under the reader. A page with
  // none of its elements (a register with no accounts) still says its piece,
  // centred, rather than showing nothing when asked.
  const [steps] = useState(() => {
    const present = all.filter((s) => !s.target || findTarget(s.target));
    return present.length > 0 ? present : all;
  });
  const [step, setStep] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [pos, setPos] = useState<CSSProperties | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);

  const current = steps[step];
  const isFirst = step === 0;
  const isLast = step === steps.length - 1;

  const next = () => (isLast ? onClose() : setStep((s) => s + 1));
  const back = () => setStep((s) => Math.max(0, s - 1));

  // Measure the target and the card on every step change, resize and scroll,
  // then compute a position that keeps the whole card on-screen. The card is
  // measured from its own ref, so its real height drives the clamping. The
  // timeout catches layout that settles a tick after the step changes.
  useLayoutEffect(() => {
    // Bring the target into view so both the spotlight and the card land in the
    // viewport (no-op for fixed header/sidebar targets already on screen).
    const el = findTarget(current.target);
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });

    const measure = () => {
      const r = findRect(current.target);
      const card = cardRef.current;
      const cardW = card?.offsetWidth ?? CARD_WIDTH;
      const cardH = card?.offsetHeight ?? 220;
      setRect(r);
      setPos(cardPosition(r, cardW, cardH));
    };
    measure();
    const id = window.setTimeout(measure, 60);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [step, current.target]);

  // The reader is on the card now: keys go to it, not to the page under it.
  // Once it is shown, since a hidden button takes no focus.
  const shown = pos !== null;
  useEffect(() => {
    if (shown) nextRef.current?.focus({ preventScroll: true });
  }, [step, shown]);

  // Keyboard navigation (no dep array so the handlers always see fresh state).
  // Escape leaves the tour only, not a sheet it runs over (#678), which would
  // lose a draft: the sheet's own handler runs first, and skips an Escape
  // pressed on an element marked data-mantine-stop-propagation. Everything
  // the tour shows is, and takes focus when clicked, so the Escape is pressed
  // on it wherever the reader clicked last.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") back();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  return createPortal(
    <>
      {/* Click-blocker so the app underneath can't be interacted with mid-tour. */}
      <Box
        tabIndex={-1}
        data-mantine-stop-propagation
        style={{ position: "fixed", inset: 0, zIndex: 1999 }}
      />
      {rect ? (
        <Box
          data-tour-spot
          className="cb-tour-spot"
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            transform: `translate(${rect.left - SPOTLIGHT_PAD}px, ${rect.top - SPOTLIGHT_PAD}px)`,
            width: rect.width + SPOTLIGHT_PAD * 2,
            height: rect.height + SPOTLIGHT_PAD * 2,
            borderRadius: 8,
            // A neutral ring and the dim; the page keeps the accent for itself.
            boxShadow: "0 0 0 2px rgba(255, 255, 255, 0.85), 0 0 0 9999px rgba(0, 0, 0, 0.55)",
            pointerEvents: "none",
            zIndex: 2000,
          }}
        />
      ) : (
        <Box
          tabIndex={-1}
          data-mantine-stop-propagation
          style={{ position: "fixed", inset: 0, background: "rgba(0, 0, 0, 0.55)", zIndex: 2000 }}
        />
      )}
      <Paper
        ref={cardRef}
        tabIndex={-1}
        data-mantine-stop-propagation
        data-tour-step={current.target ?? ""}
        data-tour-skipped={all.length - steps.length}
        // A step that points at something but found nothing to point at: the
        // tours spec fails on it, so a renamed element cannot hide.
        data-tour-centred={(current.target && !rect) || undefined}
        shadow="md"
        p="md"
        radius="md"
        withBorder
        style={{
          position: "fixed",
          width: CARD_WIDTH,
          maxWidth: "calc(100vw - 24px)",
          maxHeight: "calc(100vh - 24px)",
          overflowY: "auto",
          zIndex: 2001,
          // Hide until the first measurement so it never flashes off-screen.
          visibility: pos ? "visible" : "hidden",
          ...(pos ?? { top: 0, left: 0 }),
        }}
      >
        <Group justify="space-between" align="baseline" wrap="nowrap" gap="sm" mb={4}>
          <Text fw={500}>{t(current.titleKey)}</Text>
          <Text size="xs" c="dimmed" ff="monospace" className="cb-tour-count">
            {step + 1} / {steps.length}
          </Text>
        </Group>
        <Text size="sm" c="dimmed">
          {t(current.bodyKey)}
        </Text>
        <Group justify="space-between" mt="md" wrap="nowrap">
          <Button
            variant="subtle"
            color="gray"
            size="sm"
            onClick={onClose}
            data-mantine-stop-propagation
          >
            {t("tour.skip")}
          </Button>
          <Group gap="xs" wrap="nowrap">
            {!isFirst && (
              <ActionIcon
                variant="subtle"
                color="gray"
                size={36}
                aria-label={t("tour.back")}
                onClick={back}
                data-mantine-stop-propagation
              >
                <IconChevronLeft size={18} aria-hidden />
              </ActionIcon>
            )}
            <Button ref={nextRef} size="sm" onClick={next} data-mantine-stop-propagation>
              {isLast ? t("tour.finish") : t("tour.next")}
            </Button>
          </Group>
        </Group>
      </Paper>
    </>,
    document.body,
  );
}
