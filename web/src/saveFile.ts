/**
 * What the Android app puts into the window of its own pages (Files.kt). It is
 * not there in a browser, nor in a page of the app that is not CloudBank's.
 */
interface Shell {
  postMessage: (message: string) => void;
  addEventListener: (type: "message", hear: (e: MessageEvent<string>) => void) => void;
  removeEventListener: (type: "message", hear: (e: MessageEvent<string>) => void) => void;
}

const shell = () => (window as { cloudbankApp?: Shell }).cloudbankApp;

let last = 0;

const request = <T>(app: Shell, wish: object) =>
  new Promise<T>((resolve) => {
    const id = ++last;
    const hear = (e: MessageEvent<string>) => {
      const answer = JSON.parse(e.data) as { id: number } & T;
      if (answer.id !== id) return;
      app.removeEventListener("message", hear);
      resolve(answer);
    };
    app.addEventListener("message", hear);
    app.postMessage(JSON.stringify({ id, ...wish }));
  });

// Resolves once the file is written, or not: then the shell has told the person.
const ask = async (app: Shell, wish: { name: string; path?: string; data?: string }) =>
  (await request<{ saved: boolean }>(app, { do: "save", ...wish })).saved;

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/**
 * Saves what the page made itself, a blob or a data: address: a list, a picture
 * of a chart. In the Android app the phone's "Save as" opens, and the answer is
 * false when nothing was saved. A browser does not tell: there it is true.
 */
export async function saveFile(content: Blob | string, name: string): Promise<boolean> {
  const app = shell();
  if (app) {
    const url = typeof content === "string" ? content : await dataUrl(content);
    return ask(app, { name, data: url.slice(url.indexOf(",") + 1) });
  }
  const url = typeof content === "string" ? content : URL.createObjectURL(content);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (typeof content !== "string") setTimeout(() => URL.revokeObjectURL(url), 0);
  return true;
}

/**
 * In the Android app, has the shell get the server's file at `path` by itself:
 * a large one never passes through the page. Undefined in a browser.
 */
export function saveFromServer(path: string, name: string): Promise<boolean> | undefined {
  const app = shell();
  return app && ask(app, { name, path });
}

/** In the Android app, opens the server's file at `path` in one of the phone's apps. False in a browser. */
export function openInPhone(path: string, name: string): boolean {
  const app = shell();
  app?.postMessage(JSON.stringify({ do: "open", name, path }));
  return !!app;
}

/** In the Android app, opens CloudBank's page in the phone's store. The shell says so when there is none. */
export function openStore() {
  shell()?.postMessage(JSON.stringify({ do: "store" }));
}

/** How the app's automatic backup stands (Backup.kt). */
export interface PhoneBackup {
  on: boolean;
  /** The folder that the person has chosen. Without it, Download/CloudBank. */
  folder?: string;
  /** One that the person has asked for is being made. */
  running: boolean;
  /** When the last good one was made, and when the person sent a copy: in milliseconds. */
  last?: number;
  sent?: number;
  /** Attachments that the last one has not, because the phone has lost them. */
  missing: number;
  /** Why the newest try did not work. */
  trouble?: "full" | "gone" | "access" | "card" | "folderFull" | "busy" | "failed";
  /** No app on the phone takes the file. */
  nobody: boolean;
  /** Whether Google may have the newest backup, or why not. Whether it has one nobody can know. */
  google: "on" | "off" | "noLock" | "tooLarge";
  /** Of the newest backup, in bytes. */
  size: number;
  /** Google has brought a backup to this new phone, and the person has not decided yet. */
  brought: boolean;
  /** Backups that Android has put back and that did not go to Download/CloudBank, the newest first. */
  stuck: {
    /** When it was made, in milliseconds. */
    at: number;
    /** The free bytes that it takes to move it. */
    needs: number;
    /** The phone has less. Otherwise nobody knows why. */
    full: boolean;
  }[];
}

/** Whether the page is in the Android app, which then tells how its backup stands. */
export const inShell = () => !!shell();

/** In the Android app, has the server look at what Google has brought. The answer is the server's own. */
export const checkBrought = () =>
  request<{ status: number; said: string }>(shell()!, { do: "google" });

/** Asks the Android app for something about its backup. The answer comes through watchBackup. */
export function changeBackup(
  what: "on" | "off" | "now" | "folder" | "usual" | "send" | "aside" | "state",
) {
  shell()?.postMessage(JSON.stringify({ do: "backup", what }));
}

/** Asks the Android app, and tells each thing that it says under this name until the answer is called. */
function watch<T>(name: string, ask: () => void, tell: (said: T) => void): () => void {
  const app = shell();
  const hear = (e: MessageEvent<string>) => {
    const said = (JSON.parse(e.data) as Record<string, T | undefined>)[name];
    if (said !== undefined) tell(said);
  };
  app?.addEventListener("message", hear);
  ask();
  return () => app?.removeEventListener("message", hear);
}

/** Tells how the backup stands, now and at each change, until the answer is called. Silent in a browser. */
export const watchBackup = (tell: (backup: PhoneBackup) => void) =>
  watch("backup", () => changeBackup("state"), tell);

/** How the app's morning reminder stands (Reminders.kt). */
export interface PhoneReminders {
  /** What the person wants, also while the phone blocks it. */
  on: boolean;
  /** Android asks the person just now whether CloudBank may send notifications. */
  asking: boolean;
  blocked: boolean;
  /** Whether the next one comes today: there was none yet. */
  today: boolean;
}

/** Asks the Android app for something about its reminder. The answer comes through watchReminders. */
export function changeReminders(what: "on" | "off" | "settings" | "state") {
  shell()?.postMessage(JSON.stringify({ do: "reminders", what }));
}

/** Tells how the reminder stands, like watchBackup. */
export const watchReminders = (tell: (reminders: PhoneReminders) => void) =>
  watch("reminders", () => changeReminders("state"), tell);

/** Tells which entry of the bell a tapped reminder is about, or 0 for several, until the answer is called. */
export const watchTaps = (tell: (entry: number) => void) =>
  watch("tapped", () => shell()?.postMessage(JSON.stringify({ do: "bell" })), tell);
