// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { scopeProjectRef } from "@t3tools/client-runtime/environment";

import { useProject } from "../../state/entities";
import { ProjectFavicon } from "../ProjectFavicon";
import { BubbleSection, SiteList } from "./coordinatorButtons";
import { useCoordinatorUi } from "./coordinatorUi";
import { type MapSession, questionLine } from "./mapModel";
import { StatusLabel } from "./mapNodes";

function SessionIcon(props: { readonly session: MapSession; readonly className: string }) {
  const { environmentId, projectId } = props.session.thread;
  const project = useProject(scopeProjectRef(environmentId, projectId));
  return project ? <ProjectFavicon project={project} className={props.className} /> : null;
}

function SessionList(props: {
  readonly title: string;
  readonly sessions: ReadonlyArray<MapSession>;
}) {
  if (props.sessions.length === 0) return null;
  return (
    <BubbleSection title={props.title}>
      <ul className="grid grid-cols-1 gap-1.5">
        {props.sessions.map((session) => (
          <li key={session.key}>
            <button
              type="button"
              onClick={() =>
                useCoordinatorUi.setState({ open: session.key, about: session.mood !== "ask" })
              }
              className="flex w-full cursor-pointer items-center gap-2 rounded-sm text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <SessionIcon session={session} className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{session.title}</span>
              <StatusLabel session={session} />
            </button>
          </li>
        ))}
      </ul>
    </BubbleSection>
  );
}

export function BubbleCoordinator(props: { readonly sessions: ReadonlyArray<MapSession> }) {
  const later = useCoordinatorUi((state) => state.later);
  const byKey = new Map(props.sessions.map((session) => [session.key, session]));
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="pr-8 text-xl font-semibold tracking-tight">Coordinator</h2>
        {/* The rows decide how wide the bubble is, and this text wraps into it. */}
        <p className="mt-1.5 w-0 min-w-full text-sm text-pretty text-foreground/85">
          Shows your sessions and their questions. It does not act on its own yet.
        </p>
      </div>
      <SessionList
        title="Waits for you"
        sessions={questionLine(props.sessions, later).flatMap((key) => byKey.get(key) ?? [])}
      />
      <SessionList
        title="Works"
        sessions={props.sessions.filter(({ mood }) => mood === "working" || mood === "waiting")}
      />
      <SiteList
        sites={props.sessions.flatMap((session) =>
          session.sites.map((site) => ({
            site,
            line: (
              <>
                <SessionIcon session={session} className="mr-1 mb-0.5 inline size-3" />
                {session.title}
              </>
            ),
          })),
        )}
      />
    </div>
  );
}
