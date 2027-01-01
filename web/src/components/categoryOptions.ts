import type { Category } from "../api/client";

/**
 * A category picker's options: subcategories read "Parent › Child", indented.
 * `name` is the category's own name, without the parent's, which is `parent`.
 */
export function categoryOptionsOf(categories: Category[]) {
  return categories.map((c) => {
    const parent = c.parentId
      ? (categories.find((p) => p.id === c.parentId)?.name ?? "")
      : undefined;
    return {
      value: String(c.id),
      name: c.name,
      parent,
      label: parent === undefined ? c.name : `   ${parent} › ${c.name}`,
    };
  });
}
