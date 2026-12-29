import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";

import { type BrowserContext, expect } from "@playwright/test";

export interface PhoneServer {
  url: string;
  secret: string;
  /** Resolves with the exit code when the server ends, by itself or by stop. */
  ended: Promise<number | null>;
  stop: () => Promise<number | null>;
}

const random = () => randomBytes(32).toString("base64url");

/** Starts the server as the Android app does, with the variables it gets there and a new secret. */
export async function startPhone(
  dir: string,
  address = "127.0.0.1:0",
  key = random(),
): Promise<PhoneServer> {
  const secret = random();
  const server: ChildProcess = spawn(process.env.E2E_PHONE_BINARY!, {
    env: {
      CB_ADDR: address,
      CB_DATA_DIR: dir,
      CB_APP_SECRET: secret,
      CB_SECRET_KEY: key,
      TMPDIR: dir,
      TZ: "Europe/Rome",
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const ended = new Promise<number | null>((resolve) =>
    server.once("exit", resolve),
  );
  const line = await new Promise<string>((resolve, reject) => {
    createInterface({ input: server.stdout! }).once("line", resolve);
    server.once("error", reject);
    server.once("exit", (code) => reject(new Error(`exit ${code}`)));
  });
  expect(line).toMatch(/^CLOUDBANK_READY http:\/\/127\.0\.0\.1:\d+$/);
  return {
    url: line.split(" ")[1],
    secret,
    ended,
    // Closing its stdin is how the app stops it.
    stop: () => {
      server.stdin!.end();
      return ended;
    },
  };
}

/** Gives the page the app's cookie, as the app does for each new server. */
export const letIn = (context: BrowserContext, { url, secret }: PhoneServer) =>
  context.addCookies([
    { name: "cb_app", value: secret, url, httpOnly: true, sameSite: "Strict" },
  ]);
