import { Group, Menu, Stack, Text, UnstyledButton } from "@mantine/core";
import { IconPlus, IconSelector, IconWallet } from "@tabler/icons-react";
import { useMediaQuery } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { dashboardBalancesQuery } from "./dashboard/dashboardQueries";
import { formatMinor } from "../money";
import { useWallet } from "../wallet/WalletProvider";
import { GlobalSearch } from "./GlobalSearch";
import { Logo } from "./Logo";
import { TotalsBreakdown } from "./TotalsBreakdown";
import { accountsLabel } from "./totalsCount";
import { BRAND, WALLET_CARD } from "./shellTheme";

// The head of the sidebar: the product, the wallet you are in, and the way to
// find something in it.
//
// The wallet is not a global control: it is the subject of every page listed
// underneath it, so it belongs at the head of that list. The search moved from
// here into the bar over the content (#811), and stays here on a phone only.
//
// The card carries the wallet's balance, because "which wallet am I in" and
// "how much is in it" are the same question asked twice. That balance is the
// sum of the wallet's accounts, so the label says how many, and the menu the
// card opens shows them one by one (#579).
export function SidebarHead({
  railMode,
  onNavigate,
}: {
  railMode: boolean;
  onNavigate?: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { wallets, currentWallet, setCurrentWalletId } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  const phone = useMediaQuery("(max-width: 47.99em)") ?? false;

  // The same query the overview runs, so on the overview this costs nothing and
  // elsewhere it is one cached request per wallet.
  const summary = useQuery({
    ...dashboardBalancesQuery(walletId),
    // Part of the shell: its failure must not take the page down (queryClient.ts).
    throwOnError: false,
  });
  const base = summary.data?.baseCurrency;
  const balance = summary.data?.totals.today;
  const accounts = summary.data?.accounts ?? [];

  if (railMode) {
    return (
      <Stack gap="xs" align="center" mb="xs">
        <Logo size={26} />
      </Stack>
    );
  }

  return (
    <Stack gap="xs">
      {/* Nothing shares this row. The tile gives the product a 22px mark, a
          16px/700 name and nine pixels between them, and it reads as roomy
          precisely because nothing else competes for the width — the collapse
          control lives at the foot of the sidebar with the other chrome. */}
      <Group gap={BRAND.gap} wrap="nowrap" h={BRAND.mark} px={BRAND.inset} style={{ minWidth: 0 }}>
        <Logo size={BRAND.mark} />
        <Text fz={BRAND.fz} fw={BRAND.fw} truncate>
          {t("app.name")}
        </Text>
      </Group>

      {currentWallet && (
        <Menu
          position="bottom-start"
          withinPortal
          width="target"
          styles={{ dropdown: { minWidth: 260 } }}
        >
          <Menu.Target>
            <UnstyledButton
              aria-description={t("wallet.switch")}
              className="cb-wallet-card"
              data-tour="wallet"
              h={WALLET_CARD.height}
            >
              <Stack gap={WALLET_CARD.gap}>
                <Text fz={WALLET_CARD.label.fz} c="dimmed" lh={1.2}>
                  {accounts.length > 0
                    ? `${t("wallet.label")} · ${accountsLabel(t, accounts)}`
                    : t("wallet.label")}
                </Text>
                <Group justify="space-between" wrap="nowrap" gap="xs" align="baseline">
                  <Group gap={4} wrap="nowrap" style={{ minWidth: 0 }}>
                    <Text fz={WALLET_CARD.name.fz} fw={WALLET_CARD.name.fw} lh={1.2} truncate>
                      {currentWallet.title}
                    </Text>
                    <IconSelector size={14} opacity={0.6} />
                  </Group>
                  {base && balance != null && (
                    <Text
                      data-cb-sensitive
                      fz={WALLET_CARD.balance.fz}
                      c="dimmed"
                      lh={1.2}
                      ff="monospace"
                      style={{ whiteSpace: "nowrap" }}
                    >
                      {formatMinor(balance, base)}
                    </Text>
                  )}
                </Group>
              </Stack>
            </UnstyledButton>
          </Menu.Target>
          <Menu.Dropdown>
            {base && balance != null && accounts.length > 0 && (
              <>
                <div style={{ padding: "6px 12px 4px" }}>
                  <TotalsBreakdown
                    accounts={accounts}
                    balance="today"
                    total={balance}
                    base={base}
                  />
                </div>
                <Menu.Divider />
              </>
            )}
            <Menu.Label>{t("wallet.switch")}</Menu.Label>
            {wallets.map((w) => (
              <Menu.Item
                key={w.id}
                onClick={() => {
                  setCurrentWalletId(w.id);
                  onNavigate?.();
                }}
                leftSection={<IconWallet size={16} />}
                fw={w.id === currentWallet.id ? 700 : 400}
              >
                {w.title}
              </Menu.Item>
            ))}
            <Menu.Divider />
            <Menu.Item leftSection={<IconPlus size={16} />} onClick={() => navigate("/wallet/new")}>
              {t("wallet.create")}
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      )}

      {/* From the tablet up the search is in the bar over the content (#811),
          which leaves the whole menu room at 900px; a phone has no room there. */}
      {currentWallet && phone && <GlobalSearch walletId={currentWallet.id} variant="sidebar" />}
    </Stack>
  );
}
