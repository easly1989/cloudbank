import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { CreatableSelect } from "./CreatableSelect";

function Harness({
  onCreate,
  loading = false,
}: {
  onCreate: (name: string) => Promise<string | null>;
  loading?: boolean;
}) {
  const [data, setData] = useState(loading ? [] : [{ value: "1", label: "Bar Centrale" }]);
  const [value, setValue] = useState<string | null>(null);
  return (
    <MantineProvider>
      <CreatableSelect
        label="Payee"
        loading={loading}
        data={data}
        names={data.map((o) => o.label)}
        createLabel={(name) => `Add “${name}”`}
        onCreate={async (name) => {
          const id = await onCreate(name);
          if (id) setData((d) => [...d, { value: id, label: name }]);
          return id;
        }}
        value={value}
        onChange={setValue}
      />
      <output>{value ?? "none"}</output>
    </MantineProvider>
  );
}

const type = (text: string) => {
  const input = screen.getAllByLabelText("Payee").find((e) => e.tagName === "INPUT")!;
  input.focus();
  fireEvent.change(input, { target: { value: text } });
};

describe("CreatableSelect", () => {
  // jsdom has no layout, and the combobox scrolls its selected option into view.
  beforeAll(() => {
    Element.prototype.scrollIntoView = () => {};
  });

  it("offers to create a name that matches nothing, and selects what it made", async () => {
    const onCreate = vi.fn(async () => "2");
    render(<Harness onCreate={onCreate} />);
    type("  Farmacia ");
    fireEvent.click(await screen.findByText("Add “Farmacia”"));
    expect(onCreate).toHaveBeenCalledWith("Farmacia");
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("2"));
  });

  it("does not offer a name that exists in another case", async () => {
    render(<Harness onCreate={vi.fn()} />);
    type("bar centrale");
    expect(await screen.findByText("Bar Centrale")).toBeInTheDocument();
    expect(screen.queryByText(/^Add /)).not.toBeInTheDocument();
  });

  it("says the list is loading, and offers to create nothing yet (#876)", async () => {
    render(<Harness onCreate={vi.fn()} loading />);
    type("Bar Centrale");
    expect(await screen.findByText("transactions.listLoading")).toBeInTheDocument();
    expect(screen.queryByText(/^Add /)).not.toBeInTheDocument();
  });
});

// In the transaction form the top match is highlighted while typing (#1045).
describe("CreatableSelect with pickTop", () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = () => {};
  });

  const categories = [
    { value: "1", label: "Big Groceries" },
    { value: "2", label: "Food" },
    { value: "3", label: "   Food › Groceries", name: "Groceries", parent: "Food" },
    { value: "4", label: "Travel" },
    { value: "5", label: "   Travel › Seafood", name: "Seafood", parent: "Travel" },
  ];

  function Picker({
    pickTop = true,
    start = null,
    data = categories,
    loading = false,
    onCreate = () => Promise.resolve(null),
  }: {
    pickTop?: boolean;
    start?: string | null;
    data?: { value: string; label: string; name?: string; parent?: string }[];
    loading?: boolean;
    onCreate?: (name: string) => Promise<string | null>;
  }) {
    const [value, setValue] = useState(start);
    return (
      <MantineProvider>
        <CreatableSelect
          label="Payee"
          pickTop={pickTop}
          loading={loading}
          data={data}
          names={data.map((o) => o.name ?? o.label)}
          createLabel={(name) => `Add “${name}”`}
          onCreate={onCreate}
          value={value}
          onChange={setValue}
        />
        <output>{value ?? "none"}</output>
      </MantineProvider>
    );
  }

  const input = () => screen.getByRole("combobox", { name: "Payee" });
  const press = (key: string, more = {}) => fireEvent.keyDown(input(), { key, code: key, ...more });
  const picked = () => screen.getByRole("status").textContent;
  const shown = () => screen.getAllByRole("option").map((o) => o.textContent.trim());
  const highlighted = () =>
    document.querySelector("[data-combobox-selected]")?.textContent.trim() ?? null;

  it("lists names that start with the text first, a subcategory by its own name", () => {
    render(<Picker />);
    type("gro");
    expect(shown()).toEqual(["Food › Groceries", "Big Groceries", "Add “gro”"]);
    expect(highlighted()).toBe("Food › Groceries");
  });

  // A longer name that is higher in the list must not win over the typed one.
  it.each(["Enter", "Tab"])("picks an exact name before a longer one with %s", (key) => {
    const payees = [
      { value: "1", label: "My Ikea" },
      { value: "2", label: "IKEA Family" },
      { value: "3", label: "Ikea" },
    ];
    render(<Picker data={payees} />);
    type("ikea");
    expect(shown()).toEqual(["Ikea", "IKEA Family", "My Ikea"]);
    expect(highlighted()).toBe("Ikea");
    press(key);
    expect(picked()).toBe("3");
  });

  it.each(["Enter", "Tab"])("picks a main category before a subcategory with %s", (key) => {
    const data = [
      { value: "1", label: "Food court", name: "Food court" },
      { value: "2", label: "Travel", name: "Travel" },
      { value: "3", label: "   Travel › Food", name: "Food" },
      { value: "4", label: "Food", name: "Food" },
      { value: "5", label: "   Food › Groceries", name: "Groceries" },
    ];
    render(<Picker data={data} />);
    type("food");
    expect(shown()).toEqual(["Food", "Travel › Food", "Food court", "Food › Groceries"]);
    press(key);
    expect(picked()).toBe("4");
  });

  // "parent > child" or "parent:child", each by the start of its name.
  describe("with a category's path", () => {
    const sub = (value: string, parent: string, name: string) => ({
      value,
      label: `   ${parent} › ${name}`,
      name,
      parent,
    });
    const paths = [
      { value: "1", label: "Foodstuff", name: "Foodstuff" },
      sub("2", "Foodstuff", "Market"),
      { value: "3", label: "Food", name: "Food" },
      sub("4", "Food", "Market hall"),
      sub("5", "Food", "Market"),
      { value: "6", label: "Travel", name: "Travel" },
      sub("7", "Travel", "Food"),
    ];

    it.each(["Travel > Food", "travel>food", "tra > fo", "t:f", "Travel: food", "Travel › Foo"])(
      "picks the subcategory for “%s”, with Enter and with Tab",
      (text) => {
        for (const key of ["Enter", "Tab"]) {
          const { unmount } = render(<Picker data={paths} />);
          type(text);
          expect(shown()).toEqual(["Travel › Food"]);
          expect(highlighted()).toBe("Travel › Food");
          press(key);
          expect(picked()).toBe("7");
          unmount();
        }
      },
    );

    it("puts exact names first", () => {
      render(<Picker data={paths} />);
      type("food > market");
      expect(shown()).toEqual(["Food › Market", "Foodstuff › Market", "Food › Market hall"]);
      expect(highlighted()).toBe("Food › Market");
    });

    it("lists the subcategories of a parent alone, and Tab picks none of them", () => {
      render(<Picker data={paths} />);
      type("travel >");
      expect(shown()).toEqual(["Travel › Food"]);
      press("Tab");
      expect(picked()).toBe("none");
      press("Enter");
      expect(picked()).toBe("7");
    });

    it("offers to create what no path matches, and never does it by itself", () => {
      const onCreate = vi.fn(() => Promise.resolve(null));
      render(<Picker data={paths} onCreate={onCreate} />);
      for (const text of ["travel > ood", "ravel > food", "> food", "food > travel"]) {
        type(text);
        expect(shown()).toEqual([`Add “${text}”`]);
        expect(highlighted()).toBeNull();
        press("Enter");
        press("Tab");
      }
      expect(onCreate).not.toHaveBeenCalled();
      expect(picked()).toBe("none");
    });

    it("still finds a name that has the sign in it", () => {
      const data = [
        { value: "1", label: "Car: fuel", name: "Car: fuel" },
        sub("2", "Car: old", "Tax"),
      ];
      render(<Picker data={data} />);
      type("car: f");
      expect(shown()).toEqual(["Car: fuel", "Add “car: f”"]);
      type("car: old > t");
      expect(shown()).toEqual(["Car: old › Tax"]);
    });

    it("changes nothing without pickTop", () => {
      render(<Picker data={paths} pickTop={false} />);
      type("travel > food");
      expect(shown()).toEqual(["Add “travel > food”"]);
    });

    it("tells two subcategories of one name apart, with Enter and with Tab", () => {
      const data = [
        sub("1", "Car", "Insurance"),
        sub("2", "Cottage", "Insurance"),
        sub("3", "Home", "Insurance"),
      ];
      for (const key of ["Enter", "Tab"]) {
        const { unmount } = render(<Picker data={data} />);
        type("ho:insur");
        expect(shown()).toEqual(["Home › Insurance"]);
        press(key);
        expect(picked()).toBe("3");
        unmount();
      }
      render(<Picker data={data} />);
      type("c:insur");
      expect(shown()).toEqual(["Car › Insurance", "Cottage › Insurance"]);
      expect(press("Tab")).toBe(false);
      expect(picked()).toBe("none");
    });
  });

  // Two subcategories can have one name, and only the parent tells them apart.
  describe("when the best match shares its name", () => {
    const shared = [
      { value: "1", label: "Car", name: "Car" },
      { value: "2", label: "   Car › Insurance", name: "Insurance" },
      { value: "3", label: "Home", name: "Home" },
      { value: "4", label: "   Home › insurance", name: "insurance" },
      { value: "5", label: "   Home › Insurance tax", name: "Insurance tax" },
    ];
    const open = () => input().getAttribute("aria-expanded");

    it.each(["insurance", "insur"])("picks nothing with Tab for “%s”, and stays", (text) => {
      render(<Picker data={shared} />);
      type(text);
      expect(highlighted()).toBe("Car › Insurance");
      // fireEvent returns false when the key's own effect, moving on, was stopped.
      expect(press("Tab")).toBe(false);
      expect(press("Tab", { shiftKey: true })).toBe(false);
      expect(picked()).toBe("none");
      expect(open()).toBe("true");
      expect(highlighted()).toBe("Car › Insurance");
    });

    it("picks the highlighted one with Enter", () => {
      render(<Picker data={shared} />);
      type("insurance");
      press("Enter");
      expect(picked()).toBe("2");
    });

    it.each([
      [["ArrowDown"], "4"],
      [["ArrowDown", "ArrowUp"], "2"],
    ])("picks with Tab the one chosen with %s", (arrows, value) => {
      render(<Picker data={shared} />);
      type("insurance");
      arrows.forEach((key) => press(key));
      expect(press("Tab")).toBe(true);
      expect(picked()).toBe(value);
    });

    it("lets Tab leave once Escape closed the list", () => {
      render(<Picker data={shared} />);
      type("insurance");
      press("Escape");
      expect(press("Tab")).toBe(true);
      expect(picked()).toBe("none");
    });

    it("picks with Tab a name that only a lower match shares", () => {
      const data = [...shared, { value: "6", label: "Insurance", name: "Insurance" }];
      render(<Picker data={data} />);
      type("insurance");
      expect(highlighted()).toBe("Insurance");
      expect(press("Tab")).toBe(true);
      expect(picked()).toBe("6");
    });
  });

  it("tells a screen reader which option is highlighted", () => {
    const announced = () => {
      const id = input().getAttribute("aria-activedescendant");
      return id && document.getElementById(id)?.textContent.trim();
    };
    render(<Picker />);
    type("gro");
    expect(announced()).toBe("Food › Groceries");
    press("ArrowDown");
    expect(announced()).toBe("Big Groceries");
    // Typing moves the highlight away from the arrows' option, and back to it.
    type("groc");
    expect(announced()).toBe("Food › Groceries");
    press("ArrowDown");
    expect(announced()).toBe("Big Groceries");
    type("grox");
    expect(announced()).toBeNull();
    type("gro");
    expect(announced()).toBe("Food › Groceries");
    press("Escape");
    expect(announced()).toBeNull();
    type("tra");
    press("Enter");
    expect(picked()).toBe("4");
    expect(announced()).toBeNull();
  });

  it("does not count the parent's name as the start of a subcategory's", () => {
    render(<Picker />);
    type("foo");
    expect(shown()).toEqual(["Food", "Food › Groceries", "Travel › Seafood", "Add “foo”"]);
    type("food ›");
    expect(highlighted()).toBe("Food › Groceries");
    press("Tab");
    expect(picked()).toBe("none");
  });

  it.each(["Enter", "Tab"])("picks the top match with %s", (key) => {
    render(<Picker />);
    type("gro");
    press(key);
    expect(picked()).toBe("3");
    expect(input()).toHaveAttribute("aria-expanded", "false");
  });

  it("picks a match in the middle of a name with Enter, not with Tab", () => {
    render(<Picker />);
    type("rav");
    expect(highlighted()).toBe("Travel");
    press("Tab");
    expect(picked()).toBe("none");
    press("Enter");
    expect(picked()).toBe("4");
  });

  it.each(["Enter", "Tab"])("picks with %s the option the arrows moved to", (key) => {
    render(<Picker />);
    type("gro");
    press("ArrowDown");
    expect(highlighted()).toBe("Big Groceries");
    press(key);
    expect(picked()).toBe("1");
  });

  it("leaves a field that Tab only passes through as it was", () => {
    render(<Picker start="4" />);
    fireEvent.click(input());
    expect(input()).toHaveAttribute("aria-expanded", "true");
    press("Tab");
    expect(picked()).toBe("4");
  });

  it("picks nothing with Tab from a list that the arrow only opened", () => {
    render(<Picker />);
    fireEvent.click(input());
    press("Escape");
    press("ArrowDown");
    expect(highlighted()).toBe("Big Groceries");
    press("Tab");
    expect(picked()).toBe("none");
  });

  it("picks nothing with Tab once Escape closed the list", () => {
    render(<Picker />);
    type("gro");
    press("Escape");
    press("Tab");
    expect(picked()).toBe("none");
  });

  it("leaves Tab alone with Ctrl held", () => {
    render(<Picker />);
    type("gro");
    press("Tab", { ctrlKey: true });
    expect(picked()).toBe("none");
  });

  it("never creates on Enter or Tab alone, also after a match was highlighted", () => {
    const onCreate = vi.fn(() => Promise.resolve(null));
    render(<Picker onCreate={onCreate} />);
    type("gro");
    type("grox");
    expect(shown()).toEqual(["Add “grox”"]);
    expect(highlighted()).toBeNull();
    press("Enter");
    press("Tab");
    expect(onCreate).not.toHaveBeenCalled();
    expect(picked()).toBe("none");
  });

  it("creates with the arrow and Enter, but not with the arrow and Tab", () => {
    const onCreate = vi.fn(() => Promise.resolve(null));
    render(<Picker onCreate={onCreate} />);
    type("grox");
    press("ArrowDown");
    expect(highlighted()).toBe("Add “grox”");
    press("Tab");
    expect(onCreate).not.toHaveBeenCalled();
    press("Enter");
    expect(onCreate).toHaveBeenCalledWith("grox");
  });

  it("highlights nothing once the text is cleared", () => {
    render(<Picker />);
    type("tra");
    type("");
    expect(highlighted()).toBeNull();
    press("Enter");
    press("Tab");
    expect(picked()).toBe("none");
  });

  it("keeps the picked one when its whole name is typed again", () => {
    render(<Picker start="4" />);
    type("Trave");
    type("Travel");
    expect(highlighted()).toBeNull();
    press("Enter");
    press("Tab");
    expect(picked()).toBe("4");
  });

  it("highlights the top match when the list arrives after the typing", () => {
    const { rerender } = render(<Picker data={[]} loading />);
    type("tra");
    rerender(<Picker />);
    expect(highlighted()).toBe("Travel");
  });

  it("changes nothing elsewhere: no highlight, no new order, and Tab picks nothing", () => {
    render(<Picker pickTop={false} />);
    type("gro");
    expect(shown()).toEqual(["Big Groceries", "Food › Groceries", "Add “gro”"]);
    expect(highlighted()).toBeNull();
    press("Enter");
    press("Tab");
    expect(picked()).toBe("none");
  });
});
