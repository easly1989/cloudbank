import { IconPlus } from "@tabler/icons-react";
import { act, render } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { describe, expect, it } from "vitest";

import {
  type PhoneBarSpec,
  clearPhoneBar,
  mergeBar,
  setPhoneBar,
  usePhoneBar,
  usePhoneBarSpec,
} from "./phoneBarSpec";

const add = { label: "Add account", icon: IconPlus };

function Page({ spec }: { spec: PhoneBarSpec }) {
  usePhoneBar(spec);
  return null;
}

let seen: PhoneBarSpec | null = null;
function Bar() {
  const spec = usePhoneBarSpec();
  useLayoutEffect(() => {
    seen = spec;
  });
  return null;
}

describe("the phone bar's registration", () => {
  it("shows what the page on screen asked for, and nothing once it has gone", () => {
    const { rerender } = render(
      <>
        <Page spec={{ main: add, tour: "accounts" }} />
        <Bar />
      </>,
    );
    expect(seen).toEqual({ main: add, tour: "accounts" });

    // A new render brings the page's latest spec, handlers and all.
    const onClick = () => {};
    rerender(
      <>
        <Page spec={{ main: { ...add, onClick } }} />
        <Bar />
      </>,
    );
    expect(seen?.main?.onClick).toBe(onClick);

    rerender(<Bar />);
    expect(seen).toBeNull();
  });

  it("keeps the next page's spec when the last one leaves after it arrived", () => {
    render(<Bar />);
    const last = {};
    const next = {};
    act(() => setPhoneBar(last, { tour: "accounts" }));
    act(() => setPhoneBar(next, { tour: "budget" }));
    // The page that left clears only its own spec.
    act(() => clearPhoneBar(last));
    expect(seen).toEqual({ tour: "budget" });
    act(() => clearPhoneBar(next));
    expect(seen).toBeNull();
  });

  it("lets a page leave a slot to the frame, or empty it", () => {
    const base: PhoneBarSpec = { main: add, search: { label: "Search", icon: IconPlus } };
    expect(mergeBar(base, null)).toEqual(base);
    expect(mergeBar(base, { main: undefined, search: null })).toEqual({ main: add, search: null });
  });
});
