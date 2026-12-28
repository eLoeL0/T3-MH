import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, XIcon } from "lucide-react";

import { useProjects } from "../../state/entities";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const MAX_CONCURRENT_OPTIONS = Array.from({ length: 10 }, (_, index) => String(index + 1));

export function InboxSettingsSection() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { connectedEnvironments } = useSettingsScope();
  const projects = useProjects();
  const environmentId =
    connectedEnvironments.length === 1 ? connectedEnvironments[0]!.environmentId : null;
  const environmentProjects = projects.filter((project) => project.environmentId === environmentId);
  const projectById = new Map(environmentProjects.map((project) => [project.id, project]));
  const ranked = settings.inboxProjectOrder.filter((id) => projectById.has(id));
  const unranked = environmentProjects.filter((project) => !ranked.includes(project.id));
  const saveOrder = (order: ReadonlyArray<ProjectId>) =>
    updateSettings({ inboxProjectOrder: [...order] });
  const move = (index: number, offset: -1 | 1) => {
    const next = [...ranked];
    const [id] = next.splice(index, 1);
    if (id === undefined) return;
    next.splice(index + offset, 0, id);
    saveOrder(next);
  };

  return (
    <SettingsSection id="inbox" title={gt`Inbox`}>
      <SettingsRow
        serverScoped
        settingKeys={["inboxMaxConcurrent"]}
        {...searchableSetting("inbox-max-concurrent")}
        description={gt`Filed tasks start when a slot frees. Urgent tasks and Start now skip the limit.`}
        resetAction={
          settings.inboxMaxConcurrent !== DEFAULT_UNIFIED_SETTINGS.inboxMaxConcurrent ? (
            <SettingResetButton
              ariaLabel={gt`Reset inbox tasks running at once to default`}
              onClick={() =>
                updateSettings({
                  inboxMaxConcurrent: DEFAULT_UNIFIED_SETTINGS.inboxMaxConcurrent,
                })
              }
            />
          ) : null
        }
        control={
          <Select
            value={String(settings.inboxMaxConcurrent)}
            onValueChange={(value) => {
              const count = Number(value);
              if (Number.isInteger(count) && count >= 1) {
                updateSettings({ inboxMaxConcurrent: count });
              }
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-24"
              aria-label={gt`Inbox tasks running at once`}
            >
              <SelectValue>{String(settings.inboxMaxConcurrent)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {MAX_CONCURRENT_OPTIONS.map((option) => (
                <SelectItem hideIndicator key={option} value={option}>
                  {option}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["inboxProjectOrder"]}
        {...searchableSetting("inbox-project-order")}
        description={gt`Ranked projects come first in the Inbox and in the task queue. Priority orders tasks inside a project.`}
        resetAction={
          ranked.length > 0 ? (
            <SettingResetButton
              ariaLabel={gt`Reset inbox project order to default`}
              onClick={() => saveOrder([])}
            />
          ) : null
        }
      >
        {environmentId === null ? (
          <p className="pt-3 pb-2 text-xs text-muted-foreground">
            <T>Choose one environment to rank its projects.</T>
          </p>
        ) : (
          <div className="flex flex-col gap-1.5 pt-3 pb-2">
            {ranked.map((id, index) => (
              <div key={id} className="flex items-center gap-2 text-sm">
                <span className="w-5 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1 truncate">{projectById.get(id)?.title}</span>
                <Button
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={gt`Move ${{ title: projectById.get(id)?.title ?? "" }} up`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={gt`Move ${{ title: projectById.get(id)?.title ?? "" }} down`}
                  disabled={index === ranked.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDownIcon />
                </Button>
                <Button
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={gt`Unrank ${{ title: projectById.get(id)?.title ?? "" }}`}
                  onClick={() => saveOrder(ranked.filter((candidate) => candidate !== id))}
                >
                  <XIcon />
                </Button>
              </div>
            ))}
            {unranked.map((project) => (
              <div key={project.id} className="flex items-center gap-2 text-sm">
                <span className="w-5 shrink-0" />
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {project.title}
                </span>
                <Button
                  variant="ghost-muted"
                  size="compact"
                  onClick={() => saveOrder([...ranked, project.id])}
                >
                  <PlusIcon />
                  <T>Rank</T>
                </Button>
              </div>
            ))}
            {environmentProjects.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No projects in this environment.</T>
              </p>
            ) : null}
          </div>
        )}
      </SettingsRow>
    </SettingsSection>
  );
}
