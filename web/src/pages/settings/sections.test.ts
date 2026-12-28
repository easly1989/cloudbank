import { describe, expect, it } from "vitest";

import { legacyTarget } from "./legacy";
import { rowVisible, searchRows, SETTING_ROWS, visibleSections, type RowContext } from "./sections";

const user: RowContext = {
  isAdmin: false,
  demo: false,
  app: false,
  ssoOnly: false,
  passkeys: true,
  phones: false,
  isOwner: true,
  phone: false,
};
const ids = (c: RowContext) => visibleSections(c).map((s) => s.id);

describe("settings map", () => {
  it("shows Administration to an administrator only, and AI never in the demo", () => {
    expect(ids(user)).not.toContain("admin");
    expect(ids({ ...user, isAdmin: true })).toContain("admin");
    expect(ids({ ...user, demo: true })).not.toContain("ai");
  });

  it("shows Backup & maintenance to a wallet's owner or an administrator, never in the demo", () => {
    expect(ids(user)).toContain("maintenance");
    expect(ids({ ...user, isOwner: false })).not.toContain("maintenance");
    expect(ids({ ...user, isOwner: false, isAdmin: true })).toContain("maintenance");
    expect(ids({ ...user, isAdmin: true, demo: true })).not.toContain("maintenance");
  });

  it("finds rows by their words, accents and case aside, and only rows the reader has", () => {
    const words = (r: { id: string }) =>
      r.id === "integrity" ? "Controllo di integrità" : r.id === "sso" ? "Single sign-on" : "";
    expect(searchRows("INTEGRITA", user, words).map((r) => r.id)).toEqual(["integrity"]);
    expect(searchRows("sign-on", user, words)).toEqual([]);
    expect(searchRows("sign-on", { ...user, isAdmin: true }, words).map((r) => r.id)).toEqual([
      "sso",
    ]);
    expect(searchRows("  ", user, words)).toEqual([]);
  });

  it("has the linked phones only for who linked one", () => {
    const words = (r: { id: string }) => (r.id === "phones" ? "Linked phones" : "");
    expect(searchRows("phones", user, words)).toEqual([]);
    expect(searchRows("phones", { ...user, phones: true }, words)).toHaveLength(1);
  });

  // What a server that is not the Android app shows (#1012), taken before the
  // app's rules existed: a change here is a change for every server.
  it("shows a server that is not the app the same sections and settings as before", () => {
    const readers: Record<string, RowContext> = {
      user,
      admin: { ...user, isAdmin: true },
      ssoOnly: { ...user, ssoOnly: true },
      member: { ...user, isOwner: false },
      demo: { ...user, demo: true },
    };
    const shown = Object.entries(readers).map(
      ([name, c]) =>
        `${name}: ${ids(c).join(" ")}\n  ${SETTING_ROWS.filter((r) => rowVisible(r, c))
          .map((r) => r.id)
          .join(" ")}`,
    );
    expect(shown.join("\n")).toMatchInlineSnapshot(`
      "user: home account personalization wallet connections notifications ai maintenance
        language date-format start-screen smart-amount password two-factor passkeys api-tokens theme accent dashboard footer sidebar-accounts balances register-tip register-tip-wait register-tip-keys navigation entry-fields wallet-name default-account schedules import export backup integrity wallet-backup restore delete-wallet bank-sync mail notif-inapp notif-push notif-email notif-matrix notif-telegram notif-discord notif-slack notif-ntfy notif-gotify notif-webhook notif-money notif-timing digest quiet-hours review-days ai-enable ai-base-url ai-model ai-temperature ai-key ai-reports ai-ask ai-budgets ai-subscriptions ai-savings ai-goals ai-unusual ai-rules ai-payees ai-import ai-suggest ai-entry ai-receipts ai-mail ai-wallets ai-motion ai-limit wallet-schedule wallet-kept
      admin: home account personalization wallet connections notifications ai maintenance admin
        language date-format start-screen smart-amount password two-factor passkeys api-tokens theme accent dashboard footer sidebar-accounts balances register-tip register-tip-wait register-tip-keys navigation entry-fields wallet-name default-account schedules import export backup integrity wallet-backup restore delete-wallet bank-sync mail notif-inapp notif-push notif-email notif-matrix notif-telegram notif-discord notif-slack notif-ntfy notif-gotify notif-webhook notif-money notif-timing digest quiet-hours review-days ai-enable ai-base-url ai-model ai-temperature ai-key ai-reports ai-ask ai-budgets ai-subscriptions ai-savings ai-goals ai-unusual ai-rules ai-payees ai-import ai-suggest ai-entry ai-receipts ai-mail ai-wallets ai-motion ai-limit db-schedule db-kept all-integrity wallet-schedule wallet-kept people sso updates update-check database
      ssoOnly: home account personalization wallet connections notifications ai maintenance
        language date-format start-screen smart-amount recovery-codes api-tokens theme accent dashboard footer sidebar-accounts balances register-tip register-tip-wait register-tip-keys navigation entry-fields wallet-name default-account schedules import export backup integrity wallet-backup restore delete-wallet bank-sync mail notif-inapp notif-push notif-email notif-matrix notif-telegram notif-discord notif-slack notif-ntfy notif-gotify notif-webhook notif-money notif-timing digest quiet-hours review-days ai-enable ai-base-url ai-model ai-temperature ai-key ai-reports ai-ask ai-budgets ai-subscriptions ai-savings ai-goals ai-unusual ai-rules ai-payees ai-import ai-suggest ai-entry ai-receipts ai-mail ai-wallets ai-motion ai-limit wallet-schedule wallet-kept
      member: home account personalization wallet connections notifications ai
        language date-format start-screen smart-amount password two-factor passkeys api-tokens theme accent dashboard footer sidebar-accounts balances register-tip register-tip-wait register-tip-keys navigation entry-fields wallet-name default-account schedules import export backup integrity wallet-backup restore bank-sync mail notif-inapp notif-push notif-email notif-matrix notif-telegram notif-discord notif-slack notif-ntfy notif-gotify notif-webhook notif-money notif-timing digest quiet-hours review-days ai-enable ai-base-url ai-model ai-temperature ai-key ai-reports ai-ask ai-budgets ai-subscriptions ai-savings ai-goals ai-unusual ai-rules ai-payees ai-import ai-suggest ai-entry ai-receipts ai-mail ai-wallets ai-motion ai-limit
      demo: home account personalization wallet connections notifications
        language date-format start-screen smart-amount theme accent dashboard footer sidebar-accounts balances register-tip register-tip-wait register-tip-keys navigation entry-fields wallet-name default-account schedules import export backup integrity wallet-backup delete-wallet bank-sync notif-inapp notif-money"
    `);
  });

  it("leaves out in the app what a phone alone cannot do, search included", () => {
    const phone: RowContext = { ...user, app: true, phones: true, passkeys: true };
    const rows = SETTING_ROWS.filter((r) => rowVisible(r, phone)).map((r) => r.id);
    for (const id of [
      "password",
      "two-factor",
      "passkeys",
      "api-tokens",
      "phones",
      "mail",
      "ai-mail",
      "notif-push",
      "notif-email",
      "notif-webhook",
      "notif-timing",
      "digest",
      "quiet-hours",
      "wallet-schedule",
      "wallet-kept",
    ]) {
      expect(rows).not.toContain(id);
      expect(searchRows("x", phone, (r) => (r.id === id ? "x" : ""))).toEqual([]);
    }
    for (const id of ["language", "integrity", "wallet-backup", "bank-sync", "notif-inapp"]) {
      expect(rows).toContain(id);
    }
    expect(ids(phone)).toContain("maintenance");
    expect(ids(phone)).not.toContain("admin");
  });

  it("has the App page only in the app, where the search finds its rows", () => {
    const words = (r: { id: string }) => (r.id === "app-version" ? "Version" : "");
    expect(ids({ ...user, app: true })).toContain("app");
    expect(searchRows("version", { ...user, app: true }, words)).toHaveLength(1);
    expect(ids({ ...user, isAdmin: true })).not.toContain("app");
    expect(searchRows("version", { ...user, isAdmin: true }, words)).toEqual([]);
  });

  it("lands old addresses where their content went, query and row kept", () => {
    expect(legacyTarget("general", "", "#entry-fields")).toEqual({
      pathname: "/settings/personalization",
      search: "",
      hash: "#entry-fields",
    });
    expect(legacyTarget("security", "?passkeys=add", "")).toEqual({
      pathname: "/settings/account",
      search: "?passkeys=add",
      hash: "",
    });
    expect(legacyTarget("security", "", "#sso").pathname).toBe("/settings/admin");
    expect(legacyTarget(undefined, "?tab=wallet&section=import", "").pathname).toBe(
      "/settings/wallet/import",
    );
    expect(legacyTarget(undefined, "?tab=nav", "").hash).toBe("#navigation");
    expect(legacyTarget(undefined, "", "").pathname).toBe("/settings/home");
  });
});
