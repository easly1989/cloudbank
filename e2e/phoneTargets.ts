import type { Page } from "@playwright/test";

/**
 * Every press target on the screen under 44px: links and buttons, fields,
 * switches (pressed on their track and the strip around it), chips and
 * checkboxes. Links inside running text are exempt, as WCAG has them.
 */
export const small = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    const sel = [
      "a[href]",
      "button",
      "input:not([type=hidden])",
      "textarea",
      "label.mantine-Switch-track",
      "label.mantine-Chip-label",
      ".mantine-Checkbox-body",
    ].join(",");
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (getComputedStyle(el).visibility === "hidden") continue;
      // A switch's or a checkbox's own input sits under what is pressed; a
      // field's input sits in its 44px box. A number field's arrows are
      // hidden from everyone but a mouse, the field itself is the target.
      if (el.matches(".mantine-Switch-input, .mantine-Checkbox-input"))
        continue;
      if (el.closest("[aria-hidden=true]")) continue;
      if (el.matches("input")) {
        const box = el
          .closest(".mantine-Input-wrapper")
          ?.getBoundingClientRect();
        if (box && box.height >= 43.5) continue;
      }
      if (el.closest("[data-shown=no]")) continue;
      if (el.matches("a") && getComputedStyle(el).display === "inline")
        continue;
      // An icon button is pressed anywhere in its box: both sides count.
      let h = el.matches(".mantine-ActionIcon-root")
        ? Math.min(r.width, r.height)
        : r.height;
      if (el.matches(".mantine-Switch-track")) {
        const after = getComputedStyle(el, "::after");
        if (after.content !== "none") h -= 2 * parseFloat(after.top);
      }
      if (h < 43.5) {
        const name = (
          el.getAttribute("aria-label") ||
          el.textContent ||
          el.tagName
        ).trim();
        out.push(`${name.slice(0, 40)}: ${Math.round(h)}px`);
      }
    }
    return out;
  });
