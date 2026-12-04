import { createContext, useContext } from "react";

/** The three places in the bar over the content that a page fills (#811). */
export type TopBarSlots = {
  title: HTMLElement | null;
  tools: HTMLElement | null;
  main: HTMLElement | null;
};

export const TopBarSlotsContext = createContext<TopBarSlots>({
  title: null,
  tools: null,
  main: null,
});

/** Where PageHeader puts the page's title, its tools and its main action. */
export const useTopBarSlots = () => useContext(TopBarSlotsContext);

/** The bar's height: 52px on a phone, 64 from the tablet up (#810 mockup). */
export const TOP_BAR_HEIGHT = { base: 52, sm: 64 };

/** True inside the bar's "⋯", where a page's controls show their names. */
export const InTopBarMore = createContext(false);
