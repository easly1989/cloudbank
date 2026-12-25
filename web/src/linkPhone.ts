// Linking a phone (#980). The Android app opens
//
//   /link-phone?challenge=<S256 of its verifier, base64url>&state=<opaque>&name=<suggested>
//
// in the phone's browser, and gets its answer at an address of its own:
//
//   io.github.easly1989.cloudbank://linked?code=<one-time code>&state=<the same>
//   io.github.easly1989.cloudbank://linked?error=cancelled&state=<the same>
//
// On Android the same address is written as an intent that names the package:
// any app can claim a scheme, only ours has its package name. A phone's browser
// showing the desktop site says Linux and not Android.

import { AFTER_LOGIN } from "./afterLogin";

export const LINK_PATH = "/link-phone";

/** Always this one: nothing in the page's address can change where a code goes. */
const APP = "io.github.easly1989.cloudbank";

export interface LinkRequest {
  challenge: string;
  state: string;
  name: string;
}

/** The app's request, or null when a parameter is missing or wrong. */
export function parseLink(search: string): LinkRequest | null {
  const params = new URLSearchParams(search);
  const challenge = params.get("challenge") ?? "";
  const state = params.get("state") ?? "";
  if (!/^[\w-]{43}$/.test(challenge) || !/^[\w.~-]{1,512}$/.test(state)) return null;
  return { challenge, state, name: (params.get("name") ?? "").trim().slice(0, 60) };
}

/** The address that opens the app with the answer. The query is escaped, so
 *  nothing in it can end it and add to the intent. */
export function appLink(state: string, answer: { code: string } | { error: "cancelled" }) {
  const to = `linked?${new URLSearchParams({ ...answer, state }).toString()}`;
  return /Android|Linux/.test(navigator.userAgent)
    ? `intent://${to}#Intent;scheme=${APP};package=${APP};end`
    : `${APP}://${to}`;
}

/** Signed out on the way in: sign-in comes back here, its parameters kept. */
export function keepLink(pathname: string, search: string) {
  if (pathname !== LINK_PATH) return;
  sessionStorage.setItem(AFTER_LOGIN, JSON.stringify({ path: pathname + search, at: Date.now() }));
}
