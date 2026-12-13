import { useTranslation } from "react-i18next";

import classes from "./AddedSections.module.css";
import type { SectionProps } from "./BaseDashboard";
import { Section, SectionEmpty } from "./Section";
import { noteText } from "./sections";

/** Note (#902): a text of the user's own, written in the drawer. */
export function NoteSection({ config }: SectionProps) {
  const { t } = useTranslation();
  const text = noteText(config).trim();
  return (
    <Section title={t("dashboard.base.note.title")} testId="base-note">
      {text ? (
        // A note on the dashboard is in plain sight: hidden in privacy mode (#626).
        <p className={classes.note} data-cb-sensitive>
          {text}
        </p>
      ) : (
        <SectionEmpty>{t("dashboard.base.note.empty")}</SectionEmpty>
      )}
    </Section>
  );
}
