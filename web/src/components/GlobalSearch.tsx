import {
  ActionIcon,
  Badge,
  Group,
  Kbd,
  Loader,
  Modal,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from "@mantine/core";
import { useDebouncedValue, useDisclosure, useHotkeys } from "@mantine/hooks";
import { IconSearch } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { type Account, type SearchRow, listAccounts, searchTransactions } from "../api/client";
import { useDateFormat } from "../dates";
import { type MoneyFormat, formatMinor } from "../money";
import { amountColor, errorColor } from "../amountTone";

const MIN_CHARS = 2;

// The shortcut is shown, so it has to read the way that platform writes it.
const modKey =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

function accountFormat(a?: Account): MoneyFormat | undefined {
  if (!a) return undefined;
  return {
    fracDigits: a.currencyFracDigits,
    decimalChar: a.currencyDecimalChar,
    groupChar: a.currencyGroupChar,
    symbol: a.currencySymbol,
    symbolPrefix: a.currencySymbolPrefix,
  };
}

// GlobalSearch searches the whole wallet's register — memo, info, payee,
// category and tags — via the server endpoint. Selecting a hit opens that
// account's register with the query pre-applied, so the row lands in its ledger
// context. ⌘/Ctrl-K opens it from anywhere.
//
// The "sidebar" and "bar" variants are a row rather than an icon: a lone
// magnifying glass would be an unlabelled control, and a keyboard shortcut
// nobody is told about is not a feature. The row sits in the bar over the
// content (#811). On a phone the bottom bar's Search opens it (#825): given
// `opened`, it draws no button of its own and the bar holds it open.
export function GlobalSearch({
  walletId,
  variant = "icon",
  opened: held,
  onOpen,
  onClose,
}: {
  walletId: number;
  variant?: "icon" | "sidebar" | "bar";
  opened?: boolean;
  onOpen?: () => void;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const fmtDate = useDateFormat();
  const [own, ownHandlers] = useDisclosure(false);
  const opened = held ?? own;
  const open = onOpen ?? ownHandlers.open;
  const close = onClose ?? ownHandlers.close;
  const [text, setText] = useState("");
  const [debounced] = useDebouncedValue(text, 250);
  const q = debounced.trim();

  useHotkeys([["mod+K", () => open()]]);

  const accountsQuery = useQuery({
    // Part of the shell: its failure must not take the page down (queryClient.ts).
    throwOnError: false,
    queryKey: ["accounts", walletId],
    queryFn: () => listAccounts(walletId),
    enabled: walletId > 0 && opened,
  });
  const fmtByAccount = useMemo(() => {
    const m = new Map<number, MoneyFormat>();
    for (const a of accountsQuery.data ?? []) {
      const f = accountFormat(a);
      if (f) m.set(a.id, f);
    }
    return m;
  }, [accountsQuery.data]);

  const searchQuery = useQuery({
    // Shows its own error, so a failure does not replace the page (queryClient.ts).
    throwOnError: false,
    queryKey: ["search", walletId, q],
    queryFn: () => searchTransactions(walletId, q, { limit: 50 }),
    enabled: walletId > 0 && opened && q.length >= MIN_CHARS,
  });
  const result = searchQuery.data;

  const go = (row: SearchRow) => {
    close();
    const params = new URLSearchParams({ account: String(row.accountId), q });
    navigate(`/transactions?${params.toString()}`);
  };

  const primaryText = (r: SearchRow) =>
    r.payeeName || r.memo || r.info || r.categoryName || t("search.untitled");
  // The second line: the memo, hidden in privacy mode (#626), then the
  // category, which is not.
  const secondaryBits = (r: SearchRow) => ({
    memo: r.memo && r.memo !== r.payeeName ? r.memo : "",
    category: r.categoryName && r.categoryName !== r.payeeName ? r.categoryName : "",
  });

  return (
    <>
      {held !== undefined ? null : variant !== "icon" ? (
        <UnstyledButton
          onClick={open}
          aria-keyshortcuts="Control+K Meta+K"
          className={variant === "bar" ? "cb-search-row cb-search-bar" : "cb-search-row"}
        >
          <Group gap={6} wrap="nowrap">
            <IconSearch size={15} opacity={0.7} />
            <Text size="sm" c="dimmed" truncate style={{ flex: 1 }}>
              {t("search.short")}
            </Text>
            <Kbd size="xs" aria-hidden>
              {modKey}K
            </Kbd>
          </Group>
        </UnstyledButton>
      ) : (
        <ActionIcon variant="subtle" color="gray" aria-label={t("search.open")} onClick={open}>
          <IconSearch size={20} />
        </ActionIcon>
      )}
      <Modal opened={opened} onClose={close} title={t("search.title")} size="lg">
        <Stack gap="sm">
          <TextInput
            data-autofocus
            autoFocus
            leftSection={<IconSearch size={16} />}
            rightSection={searchQuery.isFetching ? <Loader size="xs" /> : undefined}
            placeholder={t("search.placeholder")}
            value={text}
            onChange={(e) => setText(e.currentTarget.value)}
          />

          {q.length < MIN_CHARS ? (
            <Text c="dimmed" size="sm">
              {t("search.hint", { n: MIN_CHARS })}
            </Text>
          ) : searchQuery.isError ? (
            <Text c={errorColor} size="sm">
              {t("search.error")}
            </Text>
          ) : result && result.rows.length === 0 ? (
            <Text c="dimmed" size="sm">
              {t("search.empty", { q })}
            </Text>
          ) : (
            result && (
              <>
                <Text c="dimmed" size="xs">
                  {t("search.count", { count: result.total })}
                </Text>
                <Stack gap={4} mah={440} style={{ overflowY: "auto" }}>
                  {result.rows.map((r) => {
                    const fmt = fmtByAccount.get(r.accountId);
                    return (
                      <UnstyledButton
                        key={`${r.accountId}:${r.id}`}
                        onClick={() => go(r)}
                        p="xs"
                        style={{ borderRadius: 8 }}
                        className="cb-search-hit"
                      >
                        <Group justify="space-between" wrap="nowrap" gap="sm">
                          <div style={{ minWidth: 0 }}>
                            <Group gap={6} wrap="nowrap">
                              <Text
                                size="sm"
                                fw={500}
                                truncate
                                data-cb-sensitive={!!(r.payeeName || r.memo || r.info) || undefined}
                              >
                                {primaryText(r)}
                              </Text>
                              <Badge size="xs" variant="light" color="gray">
                                {r.accountName}
                              </Badge>
                            </Group>
                            <Text size="xs" c="dimmed" truncate>
                              {fmtDate(r.date)}
                              {secondaryBits(r).memo && (
                                <>
                                  {" · "}
                                  <span data-cb-sensitive>{secondaryBits(r).memo}</span>
                                </>
                              )}
                              {secondaryBits(r).category && ` · ${secondaryBits(r).category}`}
                            </Text>
                          </div>
                          <Text data-cb-sensitive size="sm" fw={500} c={amountColor(r.amount)}>
                            {fmt ? formatMinor(r.amount, fmt) : r.amount}
                          </Text>
                        </Group>
                      </UnstyledButton>
                    );
                  })}
                </Stack>
                {result.total > result.rows.length && (
                  <Text c="dimmed" size="xs">
                    {t("search.more", { count: result.total - result.rows.length })}
                  </Text>
                )}
              </>
            )
          )}
        </Stack>
      </Modal>
    </>
  );
}
