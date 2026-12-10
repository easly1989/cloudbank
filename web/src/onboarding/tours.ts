// Every page's tour, by id. `target` is the value of a `data-tour` attribute the
// page renders. A step without one is shown centred: that is a choice, made for
// a step that explains rather than points.
//
// A target that is not in the page at all is skipped when the tour runs — a
// register with no account has no first line to point at — and
// e2e/tests/zq-page-tours.spec.ts walks every tour on a seeded wallet to prove
// none is missing there. A renamed element would otherwise leave its step
// quietly pointing at nothing. A target that exists but has no size (the
// sidebar inside a closed phone drawer) is shown centred, as before.
export interface TourStep {
  target?: string;
  titleKey: string;
  bodyKey: string;
}

const step = (tour: string, name: string, target?: string): TourStep => ({
  target,
  titleKey: `tours.${tour}.${name}.title`,
  bodyKey: `tours.${tour}.${name}.body`,
});

export const TOURS = {
  // The first tour anyone saw, and still the overview's own: it introduces the
  // shell around every page as much as the page itself.
  dashboard: [
    { titleKey: "tour.welcome.title", bodyKey: "tour.welcome.body" },
    { target: "nav", titleKey: "tour.nav.title", bodyKey: "tour.nav.body" },
    { target: "wallet", titleKey: "tour.wallet.title", bodyKey: "tour.wallet.body" },
    { target: "quick-add", titleKey: "tour.quickAdd.title", bodyKey: "tour.quickAdd.body" },
    { target: "dashboard-figures", titleKey: "tour.figures.title", bodyKey: "tour.figures.body" },
    { target: "settings", titleKey: "tour.settings.title", bodyKey: "tour.settings.body" },
  ],
  register: [
    step("register", "account", "register-account"),
    step("register", "toolbar", "register-toolbar"),
    step("register", "newEntry", "register-new"),
    step("register", "more", "register-more"),
  ],
  accounts: [
    step("accounts", "add", "accounts-add"),
    step("accounts", "figures", "accounts-table"),
  ],
  budget: [
    step("budget", "figures", "budget-figures"),
    step("budget", "period", "budget-period"),
    step("budget", "table", "budget-table"),
  ],
  reports: [
    step("reports", "period", "reports-period"),
    step("reports", "tabs", "reports-tabs"),
    step("reports", "more", "reports-more"),
  ],
  schedules: [
    step("schedules", "views", "schedules-views"),
    step("schedules", "needs", "schedules-needs"),
    step("schedules", "add", "schedules-add"),
  ],
  goals: [
    step("goals", "figures", "goals-figures"),
    step("goals", "table", "goals-table"),
    step("goals", "add", "goals-add"),
  ],
  vehicles: [
    step("vehicles", "table", "vehicles-table"),
    step("vehicles", "memo", "vehicles-memo"),
    step("vehicles", "add", "vehicles-add"),
  ],
  payees: [
    step("payees", "find", "list-find"),
    step("payees", "category"),
    step("payees", "add", "list-add"),
  ],
  categories: [
    step("categories", "find", "list-find"),
    step("categories", "groups"),
    step("categories", "add", "list-add"),
  ],
  tags: [
    step("tags", "find", "list-find"),
    step("tags", "use"),
    step("tags", "add", "list-add"),
  ],
  templates: [
    step("templates", "find", "list-find"),
    step("templates", "use"),
    step("templates", "add", "list-add"),
  ],
  assignments: [
    step("assignments", "order"),
    step("assignments", "find", "list-find"),
    step("assignments", "add", "list-add"),
  ],
  bankSync: [
    step("bankSync", "providers", "banksync-providers"),
    step("bankSync", "connections", "banksync-connections"),
  ],
  review: [
    // Shown only while some rows from bank mails wait (#660): skipped otherwise.
    step("review", "unconfirmed", "review-unconfirmed"),
    step("review", "categories", "review-categories"),
    step("review", "duplicates", "review-duplicates"),
  ],
  settings: [
    step("settings", "sections", "settings-rail"),
    step("settings", "entry", "entry-fields"),
    step("settings", "back", "settings-back"),
  ],
  data: [step("data", "import", "data-import"), step("data", "backup", "data-backup")],
  // Bank mails (#677). The mailbox comes first on purpose: a tour is offered
  // once its first target is on the page, so a page with no mailbox yet offers
  // nothing, and its ? shows only the last step, how to connect one.
  mail: [
    step("mail", "mailbox", "mail-mailbox"),
    // Each source's folder, mode and patterns sit inside its band, closed at
    // first (#794): the tour points at the bands.
    step("mail", "sources", "mail-sources"),
    step("mail", "history", "mail-history"),
    step("mail", "connect", "mail-connect"),
  ],
  // The pattern editor's (#678): not a page's, so not offered by the corner
  // card, which sits below dialogs. The sheet offers it itself, at its top,
  // the first time a pattern is made; its ? plays it again. The second step
  // points at the hint under the mail, where the field toolbar appears once
  // text is selected: both carry its target.
  patternEditor: [
    step("patternEditor", "mail", "pattern-sample"),
    step("patternEditor", "pick", "pattern-pick"),
    step("patternEditor", "fields", "pattern-fields"),
    step("patternEditor", "when", "pattern-when"),
    step("patternEditor", "account", "pattern-account"),
    step("patternEditor", "test", "pattern-test"),
    step("patternEditor", "advanced", "pattern-advanced"),
  ],
} satisfies Record<string, TourStep[]>;

export type TourId = keyof typeof TOURS;
