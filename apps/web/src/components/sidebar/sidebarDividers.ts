import * as Schema from "effect/Schema";

export const SIDEBAR_DIVIDERS_KEY = "t3code:sidebar:dividers";

const SidebarDividerSchema = Schema.Struct({
  id: Schema.String,
  // The neighbours on both sides let a divider hold its place when one of them leaves the list.
  beforeKey: Schema.NullOr(Schema.String),
  afterKey: Schema.NullOr(Schema.String),
  label: Schema.String,
});
export type SidebarDivider = typeof SidebarDividerSchema.Type;
export type SidebarDividerAnchor = Pick<SidebarDivider, "beforeKey" | "afterKey">;

export const SidebarDividersSchema = Schema.Array(SidebarDividerSchema);

export const NO_SIDEBAR_DIVIDERS: readonly SidebarDivider[] = [];

/** Groups dividers by the row they render above; `null` is the end of the list. */
export function placeSidebarDividers(
  dividers: readonly SidebarDivider[],
  rowKeys: readonly string[],
  options: { keepOrphans: boolean },
): ReadonlyMap<string | null, readonly SidebarDivider[]> {
  const placed = new Map<string | null, SidebarDivider[]>();
  if (dividers.length === 0) return placed;
  const indexByKey = new Map(rowKeys.map((key, index) => [key, index]));
  for (const divider of dividers) {
    const afterIndex = divider.afterKey === null ? undefined : indexByKey.get(divider.afterKey);
    let slot: string | null;
    if (divider.beforeKey !== null && indexByKey.has(divider.beforeKey)) {
      slot = divider.beforeKey;
    } else if (afterIndex !== undefined) {
      slot = rowKeys[afterIndex + 1] ?? null;
    } else if (options.keepOrphans) {
      slot = null;
    } else {
      continue;
    }
    const group = placed.get(slot);
    if (group) group.push(divider);
    else placed.set(slot, [divider]);
  }
  return placed;
}

/** Finds the gap between rows nearest to `y`. Rows must be in visual order. */
export function resolveSidebarDividerAnchor(
  rows: readonly { key: string; top: number; bottom: number }[],
  y: number,
): SidebarDividerAnchor {
  const nextIndex = rows.findIndex((row) => (row.top + row.bottom) / 2 > y);
  if (nextIndex < 0) return { beforeKey: null, afterKey: rows.at(-1)?.key ?? null };
  return { beforeKey: rows[nextIndex]!.key, afterKey: rows[nextIndex - 1]?.key ?? null };
}
