import { api } from "./core";

// The morning reminder, for the server inside the Android app only.

/** The person has seen the bell up to this entry: no reminder repeats it. */
export const seenReminders = (upTo: number) =>
  api.post<void>("/api/v1/app/reminders/seen", { upTo });
