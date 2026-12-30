/**
 * How catalog record names compare: trimmed, single spaces, upper case
 * ("f225 " is F225). A leaf module, so readers outside `catalog/` (project
 * materials, `materials/project.ts`) can derive a record's id without
 * loading the catalog's rows.
 */
export function catalogKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toUpperCase();
}

/** An instance selection replaces the type default, even before a project
 * adopts the catalog row. Keep display spelling separate from catalogKey. */
export function declaredConnectionType(override: unknown, fallback: unknown): string | null {
  if (typeof override === "string" && override.trim()) return override;
  return typeof fallback === "string" && fallback.trim() ? fallback : null;
}
