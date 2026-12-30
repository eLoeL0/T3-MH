import { useHeldInboxKeys } from "../inbox/inboxSendHold";
import { useAllInboxView } from "../inbox/useInboxView";
import { isWaitingRow } from "./mapMood";
import { useCoordinatorMap } from "./useCoordinatorMap";

/** How many threads on the map wait for an answer. One whose answer is on its way does not count. */
export function useCoordinatorQuestionCount(): number {
  const { map } = useCoordinatorMap();
  const { needsYou } = useAllInboxView();
  const held = useHeldInboxKeys();
  const onMap = new Set(map.members.map((member) => member.key));
  return needsYou.filter((row) => onMap.has(row.key) && !held.has(row.key) && isWaitingRow(row))
    .length;
}
