import { checkBrought } from "../saveFile";
import { api, ApiError } from "./core";
import type { components } from "./schema";

// The restore of a phone's backup, for the server inside the Android app only (#1043).

export type AppBackup = components["schemas"]["AppBackup"];

export interface AppRestore {
  /** done and undone stay until the person has seen them: see discardAppRestore. */
  outcome: "none" | "waiting" | "done" | "undone";
  retype: string[];
  /** What was in the backup. Only with done. */
  restored?: AppBackup;
}

export const getAppRestore = () => api.get<AppRestore>("/api/v1/app/restore");

/** Sends the file, which the page never holds in memory, and says what is in it. Changes nothing yet. */
export const checkAppRestore = (file: File, signal: AbortSignal) =>
  api.putFile<AppBackup>("/api/v1/app/restore", file, "application/zip", signal);

/** The same for the backup that Google has brought to this phone, which the app sends by itself. */
export async function checkGoogleCopy(): Promise<AppBackup> {
  const { status, said } = await checkBrought();
  if (status === 200) return JSON.parse(said) as AppBackup;
  const { error } = JSON.parse(said || "{}") as { error?: { code: string; message: string } };
  throw new ApiError(status, error?.message ?? "", error?.code);
}

/** Forgets the checked file, or how the last restore ended. */
export const discardAppRestore = () => api.del<void>("/api/v1/app/restore");

/** Puts the checked backup in place, unless there are wallets here. Then the server starts again. */
export const applyAppRestore = () => api.post<void>("/api/v1/app/restore/apply?ifEmpty=true");
