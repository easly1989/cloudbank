import type { Category } from "../api/client";

/** A category picker's options: subcategories read "Parent › Child", indented. */
export function categoryOptionsOf(categories: Category[]) {
  return categories.map((c) => ({
    value: String(c.id),
    label: c.parentId
      ? `   ${categories.find((p) => p.id === c.parentId)?.name ?? ""} › ${c.name}`
      : c.name,
  }));
}
