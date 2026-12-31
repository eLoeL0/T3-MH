// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { createModelSelection } from "@t3tools/shared/model";
import { stripReplyTags } from "@t3tools/shared/replyTags";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useProject } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { ProjectFavicon } from "../ProjectFavicon";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { BubbleBody } from "./BubbleBody";
import { NoChecksLeft } from "./CheckResult";
import { CoordinatorBox } from "./CoordinatorBox";
import { BubbleSection, SiteList } from "./coordinatorButtons";
import { chooseCoordinatorModel, coordinatorState, useCoordinator } from "./coordinatorChat";
import { useCoordinatorUi } from "./coordinatorUi";
import { hasQuestion, type MapSession, questionLine } from "./mapModel";
import { StatusLabel } from "./mapNodes";
import { CoordinatorRules } from "./CoordinatorRules";
import { useCoordinatorNotes } from "./useCoordinatorNotes";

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
                useCoordinatorUi.setState({ open: session.key, about: !hasQuestion(session) })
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

/** The coordinator thinks with this model from its next message on. */
function ModelChoice(props: {
  readonly environmentId: EnvironmentId;
  readonly selection: ModelSelection;
}) {
  const { environmentId, selection } = props;
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const entry = entries.find(({ instanceId }) => instanceId === selection.instanceId);
  return (
    <>
      <ProviderModelPicker
        environmentId={environmentId}
        activeInstanceId={selection.instanceId}
        model={selection.model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={getCustomModelOptionsByInstance(
          settings,
          providers,
          selection.instanceId,
          selection.model,
          { keepHiddenSelection: true },
        )}
        isComposerOwned={false}
        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
        settingLabel="Model of the coordinator"
        onInstanceModelChange={(instanceId, model) => {
          if (instanceId === selection.instanceId && model === selection.model) return;
          chooseCoordinatorModel(createModelSelection(instanceId, model));
        }}
      />
      {entry ? (
        <TraitsPicker
          provider={entry.driverKind}
          models={entry.models}
          model={selection.model}
          modelOptions={selection.options ?? []}
          allowPromptInjectedEffort={false}
          includePlanAgent={false}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          onModelOptionsChange={(options) =>
            chooseCoordinatorModel(
              createModelSelection(selection.instanceId, selection.model, options),
            )
          }
        />
      ) : null}
    </>
  );
}

export function BubbleCoordinator(props: {
  readonly sessions: ReadonlyArray<MapSession>;
  readonly onSize: () => void;
}) {
  const later = useCoordinatorUi((state) => state.later);
  const byKey = new Map(props.sessions.map((session) => [session.key, session]));
  const navigate = useNavigate();
  const { environmentId, thread, model } = useCoordinator();
  const { open, mayEdit, change } = useCoordinatorNotes();
  const [wantsRules, setWantsRules] = useState(false);
  const showsRules = wantsRules && open !== null;
  const heldBack =
    open?.notes.checking.on === true
      ? open.notes.checks.filter(({ state }) => state === "held").length
      : 0;
  const said = thread && (coordinatorState(thread) ?? thread.latestReport?.line);
  return (
    <BubbleBody
      onSize={props.onSize}
      foot={
        environmentId === null ? undefined : (
          <CoordinatorBox
            sessions={props.sessions}
            onEscape={() => useCoordinatorUi.setState({ open: null })}
          />
        )
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex items-center gap-3 pr-8">
          <h2 className="text-xl font-semibold tracking-tight">Coordinator</h2>
          {open === null ? null : (
            <ToggleGroup
              aria-label="What the coordinator shows"
              value={[showsRules ? "rules" : "now"]}
              onValueChange={([next]) => {
                if (next !== undefined) setWantsRules(next === "rules");
              }}
            >
              <Toggle value="now">Now</Toggle>
              <Toggle value="rules">Rules</Toggle>
            </ToggleGroup>
          )}
        </div>
        {showsRules ? (
          <CoordinatorRules notes={open.notes} mayEdit={mayEdit} change={change} />
        ) : (
          <>
            <div className="-mt-3.5">
              {/* The rows decide how wide the bubble is, and this text wraps into it. */}
              <p className="w-0 min-w-full text-sm text-pretty text-foreground/85">
                {said
                  ? stripReplyTags(said)
                  : "Tell it what you need. It brings your words to the right session, or starts a new one."}
              </p>
              {environmentId !== null && model !== null ? (
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <ModelChoice environmentId={environmentId} selection={model} />
                  {thread === null ? null : (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: buildThreadRouteParams(scopeThreadRef(environmentId, thread.id)),
                        })
                      }
                    >
                      Open the full chat
                    </Button>
                  )}
                </div>
              ) : null}
            </div>
            {heldBack === 0 ? null : (
              <NoChecksLeft
                says={
                  heldBack === 1
                    ? "1 result is not checked yet."
                    : `${heldBack} results are not checked yet.`
                }
              />
            )}
            <SessionList
              title="Waits for you"
              sessions={questionLine(props.sessions, later)
                .flatMap((key) => byKey.get(key) ?? [])
                .filter(({ mood }) => mood === "ask")}
            />
            <SessionList
              title="Works"
              sessions={props.sessions.filter(
                ({ mood }) =>
                  mood === "working" ||
                  mood === "waiting" ||
                  mood === "reading" ||
                  mood === "checking",
              )}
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
          </>
        )}
      </div>
    </BubbleBody>
  );
}
