import { Alert, Button, Card, Center, Select, Stack, Text, TextInput, Title } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { createWallet, getCurrencyCatalog } from "../api/client";
import { AuthCard } from "../components/AuthCard";
import { ErrorMessage } from "../components/ErrorMessage";

// Creates a wallet. Used both as the first-run gate (firstRun) and from the
// in-app "new wallet" route. In the Android app the first one can come from a
// backup instead: restore has the person choose it.
export function CreateWalletPage({
  firstRun = false,
  restore,
}: {
  firstRun?: boolean;
  restore?: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [baseCurrency, setBaseCurrency] = useState<string | null>("EUR");
  const phone = useMediaQuery("(max-width: 47.99em)", false, { getInitialValueInEffect: false });

  const catalog = useQuery({ queryKey: ["currency-catalog"], queryFn: getCurrencyCatalog });
  const currencyOptions = (catalog.data ?? []).map((c) => ({
    value: c.code,
    label: `${c.code} — ${c.name}`,
  }));

  const mutation = useMutation({
    mutationFn: () => createWallet({ title, ownerName, baseCurrency: baseCurrency ?? "EUR" }),
    onSuccess: async (wallet) => {
      await qc.invalidateQueries({ queryKey: ["wallets"] });
      localStorage.setItem("cb.currentWalletId", String(wallet.id));
      if (!firstRun) navigate("/");
    },
  });

  const form = (
    <>
      {mutation.error && (
        <Alert color="red">
          <ErrorMessage error={mutation.error} />
        </Alert>
      )}
      <TextInput
        label={t("wallet.title")}
        required
        value={title}
        onChange={(e) => setTitle(e.currentTarget.value)}
      />
      <TextInput
        label={t("wallet.ownerName")}
        value={ownerName}
        onChange={(e) => setOwnerName(e.currentTarget.value)}
      />
      <Select
        label={t("wallet.baseCurrency")}
        searchable
        data={currencyOptions}
        value={baseCurrency}
        onChange={setBaseCurrency}
        // A wallet always has one: on a phone it is marked as the name is (#926).
        withAsterisk={phone}
      />
      <Button
        onClick={() => mutation.mutate()}
        loading={mutation.isPending}
        disabled={!title.trim()}
      >
        {t("wallet.create")}
      </Button>
      {restore && (
        <Button
          variant="subtle"
          onClick={restore}
          disabled={mutation.isPending || mutation.isSuccess}
        >
          {t("inApp.restore.have")}
        </Button>
      )}
    </>
  );

  // The first wallet is a screen before the app (#926): on a phone it has the
  // top bar with its name and no bar at the bottom, as there is no page yet.
  if (firstRun) {
    return (
      <AuthCard title={t("wallet.firstTitle")} subtitle={t("wallet.subtitle")} w={420} bar>
        {form}
      </AuthCard>
    );
  }
  return (
    <Center mih="60vh">
      <Card withBorder w={420} p="lg">
        <Stack>
          <div>
            <Title order={3}>{t("wallet.createTitle")}</Title>
            <Text c="dimmed" size="sm">
              {t("wallet.subtitle")}
            </Text>
          </div>
          {form}
        </Stack>
      </Card>
    </Center>
  );
}
