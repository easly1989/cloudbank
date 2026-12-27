import { Group, Menu, Text, UnstyledButton, VisuallyHidden } from "@mantine/core";
import { IconChevronDown, IconSelector } from "@tabler/icons-react";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { Account } from "../api/client";
import { usePersistentBool } from "../usePersistentBool";
import classes from "./RegisterAccountMenu.module.css";
import { closestAccount } from "./registerAccountFind";
import phoneClasses from "./RegisterPhone.module.css";

/** A pause this long, in ms, and the next letter starts a new search. */
const TYPING_PAUSE = 1000;

/**
 * The register's title, which is also its account picker. The list never
 * outgrows the window, and leaves closed accounts out until they are asked
 * for; the one being viewed is always there. Typing jumps to the closest one.
 */
export function RegisterAccountMenu({
  accounts,
  accountId,
  onPick,
  phone,
  bankLine,
}: {
  accounts: Account[];
  accountId: string | null;
  onPick: (id: string) => void;
  phone: boolean;
  /** On the phone, the account's bank under its name. */
  bankLine?: ReactNode;
}) {
  const { t } = useTranslation();
  const [showClosed, setShowClosed] = usePersistentBool("cb.reg.showClosedAccounts", false);
  const isOpenHere = (a: Account) => String(a.id) === accountId;
  const closedCount = accounts.filter((a) => a.closed).length;
  const shown = accounts.filter((a) => showClosed || !a.closed || isOpenHere(a));

  // Typing jumps to the closest account. Mantine's own jump knows only how a
  // name starts, and lets the letter through to the page, where N opens a new
  // transaction.
  const typed = useRef({ text: "", at: 0 });
  const jump = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const before = e.timeStamp - typed.current.at < TYPING_PAUSE ? typed.current.text : "";
    const letter = e.key.length === 1 && (e.key !== " " || before !== "");
    if (!letter && !(e.key === "Backspace" && before)) {
      typed.current.text = before;
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const text = letter ? before + e.key : before.slice(0, -1);
    typed.current = { text, at: e.timeStamp };
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-account]")];
    const current = items.find((i) => i === document.activeElement)?.dataset.account;
    const found = closestAccount(shown, text, current ? Number(current) : null);
    items.find((i) => i.dataset.account === String(found?.id))?.focus();
  };
  // An arrow key ends the search. Caught on the way in: a row keeps its arrows.
  const move = (e: KeyboardEvent) => {
    if (e.key.startsWith("Arrow")) typed.current.text = "";
  };
  // Firefox clicks a button when Space is let go, whatever its keydown did.
  const release = (e: KeyboardEvent) => {
    if (e.key === " " && typed.current.text) e.preventDefault();
  };

  return (
    <Menu
      position="bottom-start"
      withinPortal
      onOpen={() => {
        typed.current = { text: "", at: 0 };
      }}
      classNames={{ dropdown: classes.dropdown }}
      middlewares={{
        // Always below the title: at the top of the page there is no room above.
        flip: false,
        size: {
          padding: 8,
          apply: ({ availableHeight, elements }) => {
            elements.floating.style.maxHeight = `${availableHeight}px`;
          },
        },
      }}
    >
      <Menu.Target>
        <UnstyledButton
          className={phone ? `cb-title-switch ${phoneClasses.picker}` : "cb-title-switch"}
          data-tour="register-account"
          disabled={accounts.length < 2}
        >
          <Group gap={phone ? 4 : 6} wrap="nowrap">
            <Text inherit truncate={phone}>
              <VisuallyHidden>{t("transactions.account")}: </VisuallyHidden>
              {accounts.find(isOpenHere)?.name ?? t("transactions.title")}
            </Text>
            {accounts.length > 1 &&
              (phone ? (
                <IconChevronDown size={18} stroke={2} style={{ flexShrink: 0 }} />
              ) : (
                <IconSelector size={20} opacity={0.5} />
              ))}
          </Group>
          {/* The account's bank under its name, as the mockup's bar. */}
          {bankLine && <span className={phoneClasses.bankLine}>{bankLine}</span>}
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown onKeyDown={jump} onKeyUp={release}>
        <div className={classes.accounts} onKeyDownCapture={move}>
          {shown.map((a) => (
            <Menu.Item
              key={a.id}
              data-account={a.id}
              onClick={() => onPick(String(a.id))}
              fw={isOpenHere(a) ? 700 : 400}
            >
              {a.name}
              {a.closed && (
                <>
                  {" "}
                  <span className={classes.closed}>{t("accounts.closedLower")}</span>
                </>
              )}
            </Menu.Item>
          ))}
        </div>
        {closedCount > 0 && (
          <>
            <Menu.Divider />
            <Menu.CheckboxItem
              checked={showClosed}
              onChange={setShowClosed}
              closeMenuOnClick={false}
              classNames={{ itemIndicator: classes.box }}
            >
              {t("transactions.showClosed", { n: closedCount })}
            </Menu.CheckboxItem>
          </>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}
