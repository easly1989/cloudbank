import { Card, Center, Stack, Text, Title } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { AppFooter } from "./AppFooter";
import { ColorSchemeToggle } from "./ColorSchemeToggle";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { Logo } from "./Logo";
import classes from "./AuthCard.module.css";

/**
 * The screens before the app: sign-in, the first setup and the first wallet.
 * On a wide screen a card in the middle. On a phone (#926, the #824 mockup)
 * the form fills the width under the name, with no bar at the bottom, as
 * there is no page to move to yet; the footer's one line keeps the licence in
 * reach. The first wallet (`bar`) has the app's top bar with its name instead.
 */
export function AuthCard({
  title,
  subtitle,
  w,
  bar = false,
  className,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  /** The card's width on a wide screen. */
  w: number;
  /** On a phone, the title in a top bar rather than under the name. */
  bar?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const phone = useMediaQuery("(max-width: 47.99em)", false, { getInitialValueInEffect: false });

  if (!phone) {
    return (
      <Center component="main" mih="100vh" px="md">
        <Card withBorder w={w} maw="100%" p="lg" className={className}>
          <Stack>
            <div>
              {/* The page's one heading, at the card's size. */}
              <Title order={1} size="h3">
                {title}
              </Title>
              {subtitle && (
                <Text c="dimmed" size="sm">
                  {subtitle}
                </Text>
              )}
            </div>
            {children}
            {!bar && (
              <Stack gap="xs" align="center">
                <LanguageSwitcher />
                <ColorSchemeToggle />
              </Stack>
            )}
          </Stack>
        </Card>
      </Center>
    );
  }

  return (
    <div className={[classes.frame, className].filter(Boolean).join(" ")}>
      {bar ? (
        <header className={classes.bar}>
          <h1 className={classes.barTitle}>{title}</h1>
        </header>
      ) : (
        <div className={classes.logo}>
          <Logo size={32} />
          {t("app.name")}
        </div>
      )}
      <main className={classes.body}>
        {bar ? (
          subtitle && <p className={classes.hint}>{subtitle}</p>
        ) : (
          <>
            <h1 className={classes.title} data-sub={subtitle ? "" : undefined}>
              {title}
            </h1>
            {subtitle && <p className={classes.sub}>{subtitle}</p>}
          </>
        )}
        <Stack gap={12}>{children}</Stack>
      </main>
      {!bar && (
        <footer className={classes.foot}>
          {/* The language and the colours, side by side over the footer's line. */}
          <div className={classes.tools}>
            <LanguageSwitcher />
            <ColorSchemeToggle />
          </div>
          <AppFooter compact />
        </footer>
      )}
    </div>
  );
}
