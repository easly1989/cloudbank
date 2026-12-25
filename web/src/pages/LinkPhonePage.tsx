import { Alert, Anchor, Button, Card, Group, Stack, Text, TextInput } from "@mantine/core";
import { IconDownload, IconPencil, IconUnlink, IconUser, type Icon } from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";

import { createPhoneCode } from "../api/client";
import { useAuth, useLogout } from "../auth/AuthProvider";
import { useStoredLook } from "../auth/useStoredLook";
import { AuthCard } from "../components/AuthCard";
import { ErrorMessage } from "../components/ErrorMessage";
import { appLink, parseLink, type LinkRequest } from "../linkPhone";

// LinkPhonePage asks the user whether the Android app may link this phone to
// their account (#980), and hands the answer to the app.
export function LinkPhonePage() {
  const { t } = useTranslation();
  const request = parseLink(useLocation().search);
  useStoredLook();

  if (!request) {
    return (
      <AuthCard title={t("phones.link.badTitle")} w={420} plain>
        <Text size="sm" c="dimmed">
          {t("phones.link.badBody")}
        </Text>
      </AuthCard>
    );
  }
  return <Ask request={request} />;
}

function Ask({ request }: { request: LinkRequest }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [name, setName] = useState(request.name);
  // The address the browser was sent to. The page stays behind it, with a
  // button to it: a browser may not open an app without a tap.
  const [sent, setSent] = useState<{ link: string; linked: boolean } | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (sent) title.current?.focus();
  }, [sent]);
  // Signed out, the app goes to sign-in and comes back here (App's ToLogin).
  const logout = useLogout();
  const send = (link: string, linked: boolean) => {
    setSent({ link, linked });
    window.location.assign(link);
  };
  const link = useMutation({
    mutationFn: () => createPhoneCode(name.trim(), request.challenge),
    onSuccess: ({ code }) => send(appLink(request.state, { code }), true),
  });
  // One at a time: a code asked for before signing out would still be sent.
  const busy = link.isPending || logout.isPending;

  if (sent) {
    return (
      <AuthCard
        title={t(sent.linked ? "phones.link.doneTitle" : "phones.link.cancelledTitle")}
        w={420}
        plain
        titleRef={title}
      >
        <Text size="sm" c="dimmed">
          {t(sent.linked ? "phones.link.doneBody" : "phones.link.cancelledBody")}
        </Text>
        <Button component="a" href={sent.link} h={48} mt="auto" fullWidth>
          {t("phones.link.openApp")}
        </Button>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={t("phones.link.title")} w={420} plain titleRef={title}>
      <Stack
        component="form"
        gap={16}
        flex={1}
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && !busy) link.mutate();
        }}
      >
        <Card withBorder>
          <Fact
            icon={IconUser}
            title={user?.username ?? ""}
            text={t("phones.link.account", { host: window.location.host })}
          />
          <Anchor
            component="button"
            type="button"
            fz={13.5}
            ml={36}
            mt={4}
            mb={-6}
            py={6}
            ta="left"
            disabled={busy}
            onClick={() => logout.mutate()}
          >
            {t("phones.link.notYou")}
          </Anchor>
        </Card>
        <TextInput
          label={t("phones.name")}
          description={t("phones.link.nameHint")}
          inputWrapperOrder={["label", "input", "error", "description"]}
          error={name.trim() ? undefined : t("phones.link.nameMissing")}
          styles={{ error: { color: "var(--cb-negative)" } }}
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <Card withBorder>
          <Stack gap={14}>
            <Fact
              icon={IconDownload}
              title={t("phones.link.copy")}
              text={t("phones.link.copyHint")}
            />
            <Fact
              icon={IconPencil}
              title={t("phones.link.change")}
              text={t("phones.link.changeHint")}
            />
            <Fact
              icon={IconUnlink}
              title={t("phones.link.undo")}
              text={t("phones.link.undoHint")}
            />
          </Stack>
        </Card>
        {(link.error ?? logout.error) && (
          <Alert color="red">
            <ErrorMessage error={link.error ?? logout.error} />
          </Alert>
        )}
        <Stack gap={10} mt="auto">
          <Button
            h={48}
            mt={0}
            type="submit"
            loading={link.isPending}
            disabled={busy || !name.trim()}
          >
            {t("phones.link.submit")}
          </Button>
          <Button
            variant="default"
            h={48}
            disabled={busy}
            onClick={() => send(appLink(request.state, { error: "cancelled" }), false)}
          >
            {t("common.cancel")}
          </Button>
        </Stack>
      </Stack>
    </AuthCard>
  );
}

function Fact({ icon: FactIcon, title, text }: { icon: Icon; title: string; text: string }) {
  return (
    <Group wrap="nowrap" gap={14}>
      <FactIcon size={22} stroke={1.6} style={{ flexShrink: 0 }} aria-hidden />
      <div style={{ minWidth: 0 }}>
        <Text fz={15} fw={600} lh={1.4} style={{ overflowWrap: "anywhere" }}>
          {title}
        </Text>
        <Text fz={13.5} lh={1.45} c="dimmed" style={{ overflowWrap: "anywhere" }}>
          {text}
        </Text>
      </div>
    </Group>
  );
}
