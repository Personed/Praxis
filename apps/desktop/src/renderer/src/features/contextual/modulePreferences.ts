import { type ModuleId, type Surface, surfaceCatalog } from "../../../../shared/contextual-ui";

export type Preferences = { pinned?: ModuleId; hidden: ModuleId[] };

export function readPreferences(surface: Surface, key: string): Preferences {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "null");
    const known = (id: unknown): id is ModuleId =>
      typeof id === "string" && (surfaceCatalog[surface] as readonly string[]).includes(id);
    if (Array.isArray(stored?.hidden)) {
      const hidden = surfaceCatalog[surface].filter((id) => stored.hidden.includes(id));
      return known(stored.pinned) && !hidden.includes(stored.pinned)
        ? { pinned: stored.pinned, hidden }
        : { hidden };
    }
  } catch {
    // Restricted webviews and corrupt preferences must leave native content usable.
  }
  return { hidden: [] };
}

/** A pin applies only to live data in this workspace. Never retain an old card. */
export function selectModules<T extends { id: ModuleId }>(
  available: readonly T[],
  preferences: Preferences,
  suggested?: readonly ModuleId[],
): T[] {
  const visible = available.filter(({ id }) => !preferences.hidden.includes(id));
  const requested = suggested?.filter((id) => visible.some((item) => item.id === id)) ?? [];
  const order = requested.length ? requested : visible.map((item) => item.id);
  if (preferences.pinned) order.unshift(preferences.pinned);
  return [...new Set(order)].flatMap((id) => visible.filter((item) => item.id === id)).slice(0, 2);
}
