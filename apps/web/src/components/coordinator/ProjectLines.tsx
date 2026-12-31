import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { type CSSProperties, useId } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useProject } from "../../state/entities";
import { useProjectIconFallbacks } from "../../state/projects";
import { projectTintAtom } from "./iconTint";
import { type Head, RAIL } from "./mapLayout";
import type { MapSession } from "./mapModel";

/** The lines below a project: grey where they leave it, then a soft colour of its icon. */
export function ProjectLines(props: {
  readonly head: Head;
  /** Any session of the project. */
  readonly session: MapSession;
  readonly quiet: string;
  readonly busy: string;
}) {
  const { rect } = props.head;
  const { ref, thread } = props.session;
  const id = useId();
  const project = useProject(scopeProjectRef(ref.environmentId, thread.projectId));
  const others = useProjectIconFallbacks(project, useClientSettings(selectProjectGroupingSettings));
  const tint = useAtomValue(projectTintAtom(project === null ? [] : [project, ...others]));
  return (
    <g
      data-tint={tint === null ? undefined : ""}
      style={{ "--tint": tint, "--ink": `url("#${id}")` } as CSSProperties}
    >
      <radialGradient
        id={id}
        gradientUnits="userSpaceOnUse"
        cx={rect.x + RAIL}
        cy={rect.y + rect.h}
        r={110}
      >
        <stop />
        <stop offset={1} />
      </radialGradient>
      <path data-quiet d={props.quiet} />
      <path d={props.busy} />
    </g>
  );
}
