import {
  Alert,
  Button,
  Card,
  FileInput,
  List,
  Stack,
  Table,
  Tabs,
  Text,
  Title,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconFileImport,
  IconFileSpreadsheet,
  IconUpload,
} from "@tabler/icons-react";
import { useMediaQuery } from "@mantine/hooks";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { importXHB, type ImportResult } from "../api/client";
import { usePhoneBar } from "../components/phoneBarSpec";
import { useWallet } from "../wallet/WalletProvider";
import { ExportPanel } from "./ExportPanel";
import { ImportWizard } from "./ImportWizard";
import { ErrorMessage } from "../components/ErrorMessage";

function XhbImportPanel() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { setCurrentWalletId } = useWallet();
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<unknown>(null);

  const mutation = useMutation({
    mutationFn: (f: File) => importXHB(f),
    onSuccess: async (res) => {
      setError(null);
      setResult(res);
      await qc.invalidateQueries({ queryKey: ["wallets"] });
      setCurrentWalletId(res.walletId);
    },
    onError: (err: unknown) => {
      setResult(null);
      setError(err);
    },
  });

  return (
    <Stack>
      <Text c="dimmed">{t("import.description")}</Text>

      <Card withBorder>
        <Stack>
          <FileInput
            label={t("import.fileLabel")}
            placeholder={t("import.filePlaceholder")}
            accept=".xhb,application/xml,text/xml"
            leftSection={<IconFileImport size={16} />}
            data-import-file="xhb"
            value={file}
            onChange={setFile}
            clearable
          />
          <Button
            leftSection={<IconUpload size={16} />}
            disabled={!file}
            loading={mutation.isPending}
            onClick={() => file && mutation.mutate(file)}
          >
            {t("import.submit")}
          </Button>
        </Stack>
      </Card>

      {error != null && (
        <Alert color="red" icon={<IconAlertTriangle size={16} />} title={t("import.failed")}>
          <ErrorMessage error={error} />
        </Alert>
      )}

      {result && (
        <Card withBorder>
          <Stack>
            <Title order={4}>{t("import.success")}</Title>
            <Table>
              <Table.Tbody>
                {Object.entries(result.counts)
                  .filter(([, n]) => n > 0)
                  .map(([key, n]) => (
                    <Table.Tr key={key}>
                      <Table.Td>{t(`import.entities.${key}`, key)}</Table.Td>
                      <Table.Td ta="right">{n}</Table.Td>
                    </Table.Tr>
                  ))}
              </Table.Tbody>
            </Table>

            {result.warnings.length > 0 && (
              <Alert
                color="yellow"
                icon={<IconAlertTriangle size={16} />}
                title={t("import.warnings")}
              >
                <List size="sm">
                  {result.warnings.map((wmsg, i) => (
                    <List.Item key={i}>{wmsg}</List.Item>
                  ))}
                </List>
              </Alert>
            )}

            <Button variant="light" onClick={() => navigate("/")}>
              {t("import.goToDashboard")}
            </Button>
          </Stack>
        </Card>
      )}
    </Stack>
  );
}

// ImportExport is the wallet's import UI (HomeBank .xhb, CSV/QIF/OFX) or its
// CSV export, each a page under Settings › Wallet (#800): Import is
// wallet-scoped, so it lives there rather than in the main nav.
export function ImportExport({ part }: { part: "import" | "export" }) {
  if (part === "export") return <ExportPanel />;
  return <ImportTabs />;
}

type ImportTab = "xhb" | "csv";

// A phone (#925, Import of #824) has the bank statements first, as what it is
// mostly for, and the bar's middle button picks the file.
function ImportTabs() {
  const { t } = useTranslation();
  const phone = useMediaQuery("(max-width: 47.99em)", false, { getInitialValueInEffect: false });
  const [tab, setTab] = useState<ImportTab>(phone ? "csv" : "xhb");
  const [csvReady, setCsvReady] = useState(true);
  const ready = tab === "xhb" || csvReady;
  usePhoneBar({
    main: ready
      ? {
          label: t("importCsv.chooseFile"),
          short: t("importCsv.fileShort"),
          icon: IconUpload,
          onClick: () =>
            document.querySelector<HTMLElement>(`[data-import-file="${tab}"]`)?.click(),
        }
      : null,
  });

  const xhbTab = (
    <Tabs.Tab key="xhb" value="xhb" leftSection={<IconFileImport size={16} />}>
      {t("import.tabs.xhb")}
    </Tabs.Tab>
  );
  const csvTab = (
    <Tabs.Tab key="csv" value="csv" leftSection={<IconFileSpreadsheet size={16} />}>
      {t("import.tabs.csv")}
    </Tabs.Tab>
  );
  return (
    <Tabs value={tab} onChange={(v) => v && setTab(v as ImportTab)}>
      <Tabs.List>{phone ? [csvTab, xhbTab] : [xhbTab, csvTab]}</Tabs.List>

      <Tabs.Panel value="xhb" pt="md">
        <XhbImportPanel />
      </Tabs.Panel>
      <Tabs.Panel value="csv" pt="md">
        <ImportWizard onFileReady={setCsvReady} />
      </Tabs.Panel>
    </Tabs>
  );
}
