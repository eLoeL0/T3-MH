import { useAtomValue } from "@effect/atom-react";

import { useHeldInboxKeys } from "../inbox/inboxSendHold";
import { useAllInboxView } from "../inbox/useInboxView";
import { needsUser } from "./mapMood";
import { useCoordinatorMap } from "./useCoordinatorMap";
import { openNotesAtom } from "./useCoordinatorNotes";

/**
 * How many threads on the map need the user. One that the coordinator still reads does not count,
 * and one whose answer is on its way does not either.
 */
export function useCoordinatorQuestionCount(): number {
  const { map } = useCoordinatorMap();
  const { needsYou } = useAllInboxView();
  const held = useHeldInboxKeys();
  const onMap = new Set(map.members.map((member) => member.key));
  const open = useAtomValue(openNotesAtom);
  return needsYou.filter((row) => onMap.has(row.key) && !held.has(row.key) && needsUser(open, row))
    .length;
}
