import { Group, Menu, Text, UnstyledButton, VisuallyHidden } from "@mantine/core";
import { IconChevronDown, IconSelector } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { Account } from "../api/client";
import { usePersistentBool } from "../usePersistentBool";
import classes from "./RegisterAccountMenu.module.css";
import phoneClasses from "./RegisterPhone.module.css";

/**
 * The register's title, which is also its account picker. The list never
 * outgrows the window, and leaves closed accounts out until they are asked
 * for; the one being viewed is always there.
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

  return (
    <Menu
      position="bottom-start"
      withinPortal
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
      <Menu.Dropdown>
        <div className={classes.accounts}>
          {shown.map((a) => (
            <Menu.Item
              key={a.id}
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
