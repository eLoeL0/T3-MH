import type {
  CoordinatorMap,
  CoordinatorMapChange,
  CoordinatorMapPlace,
} from "@t3tools/contracts/coordinatorMap";

/** A session that is settled or gone has no card but stays on the map, so the list needs an end. */
const MOST_MEMBERS = 500;

export const emptyCoordinatorMap: CoordinatorMap = { revision: 0, members: [], places: {} };

const samePlace = (a: CoordinatorMapPlace | undefined, b: CoordinatorMapPlace) =>
  a !== undefined && a.x === b.x && a.y === b.y && a.loose === b.loose;

/** Applies one change. A change that alters nothing gives back the same map with its revision. */
export function applyCoordinatorMapChange(
  map: CoordinatorMap,
  change: CoordinatorMapChange,
  now: string,
): CoordinatorMap {
  const next = (part: Partial<Pick<CoordinatorMap, "members" | "places">>): CoordinatorMap => ({
    ...map,
    ...part,
    revision: map.revision + 1,
  });

  if (change.type === "tidy") {
    return Object.keys(map.places).length === 0 ? map : next({ places: {} });
  }

  if (change.type === "remove") {
    const gone = new Set(change.keys);
    const members = map.members.filter((member) => !gone.has(member.key));
    const places = Object.entries(map.places).filter(([key]) => !gone.has(key));
    return members.length === map.members.length && places.length === Object.keys(map.places).length
      ? map
      : next({ members, places: Object.fromEntries(places) });
  }

  const onMap = new Set(map.members.map((member) => member.key));
  const added =
    change.type === "add" ? [...new Set(change.keys)].filter((key) => !onMap.has(key)) : [];
  for (const key of added) onMap.add(key);
  const members = [...map.members, ...added.map((key) => ({ key, addedAt: now }))];
  const dropped = members.splice(0, Math.max(0, members.length - MOST_MEMBERS));
  const places = { ...map.places };
  for (const { key } of dropped) {
    onMap.delete(key);
    delete places[key];
  }
  // Another window can take a session off while this one still moves it: its place stays gone.
  const placed = Object.entries(change.places ?? {}).filter(
    ([key, place]) =>
      (key === "@coord" || key.startsWith("project:") || onMap.has(key)) &&
      !samePlace(map.places[key], place),
  );
  if (added.length === 0 && placed.length === 0) return map;
  return next({ members, places: { ...places, ...Object.fromEntries(placed) } });
}
