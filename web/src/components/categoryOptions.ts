import type { Category } from "../api/client";

/**
 * A category picker's options: subcategories read "Parent › Child", indented.
 * `name` is the category's own name, without the parent's.
 */
export function categoryOptionsOf(categories: Category[]) {
  return categories.map((c) => ({
    value: String(c.id),
    name: c.name,
    label: c.parentId
      ? `   ${categories.find((p) => p.id === c.parentId)?.name ?? ""} › ${c.name}`
      : c.name,
  }));
}
