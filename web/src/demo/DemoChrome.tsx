import { ActionIcon, Anchor, Box, Button, Group, Modal, Stack, Text } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconInfoCircle } from "@tabler/icons-react";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";

/**
 * What the demo build shows on every screen: a one-line band at the top saying
 * the data is made up, and the notice that says what that means, opened from
 * the band (#821). The resets are spelled out on the front door, before anyone
 * gets in, and in the notice; the band only names the demo, so it costs one
 * line of a phone's first screen.
 */
export function DemoChrome() {
  const { t } = useTranslation();
  const phone = useMediaQuery("(max-width: 47.99em)", false, {
    getInitialValueInEffect: false,
  });
  const [opened, setOpened] = useState(false);

  return (
    <>
      <Box className="cb-demo-banner" role="note" data-demo-banner>
        <Group gap="xs" wrap="nowrap">
          <Text span fz="sm" fw={500} c="dimmed" className="cb-demo-banner-label">
            {t("demo.bannerLabel")}
          </Text>
          <Text fz="sm" truncate style={{ flex: 1 }}>
            {t("demo.banner")}
          </Text>
          {phone ? (
            <ActionIcon
              variant="subtle"
              color="gray"
              size={44}
              aria-label={t("demo.whatsDifferent")}
              className="cb-demo-banner-link"
              onClick={() => setOpened(true)}
            >
              <IconInfoCircle size={18} aria-hidden />
            </ActionIcon>
          ) : (
            <Anchor
              component="button"
              type="button"
              fz="sm"
              className="cb-demo-banner-link"
              onClick={() => setOpened(true)}
            >
              {t("demo.whatsDifferent")}
            </Anchor>
          )}
        </Group>
      </Box>
      <Modal
        opened={opened}
        onClose={() => setOpened(false)}
        title={t("demo.noticeTitle")}
        size="lg"
        centered
        data-demo-notice
      >
        <Stack>
          {(["Fake", "Yours", "Reset", "Off"] as const).map((k) => (
            <div key={k}>
              <Text fw={500}>{t(`demo.notice${k}Lead`)}</Text>
              <Text size="sm" c="dimmed">
                <Trans
                  i18nKey={`demo.notice${k}`}
                  components={{ mono: <Text span ff="monospace" fz="sm" /> }}
                />
              </Text>
            </div>
          ))}
          <Group justify="flex-end">
            <Button onClick={() => setOpened(false)} data-autofocus>
              {t("demo.gotIt")}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
