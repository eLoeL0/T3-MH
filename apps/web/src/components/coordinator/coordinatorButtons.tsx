// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useMessages } from "gt-react";
import { GlobeIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useOpenInSystemBrowser } from "../../browser/useOpenInSystemBrowser";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { MapSite } from "./mapModel";

export function BubbleSection(props: { readonly title: ReactNode; readonly children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold">{props.title}</h3>
      {props.children}
    </section>
  );
}

function reportFailure(title: string, description: string) {
  toastManager.add(stackedThreadToast({ type: "error", title, description }));
}

function SiteRow(props: {
  readonly site: MapSite;
  readonly line: ReactNode;
  readonly stopped: boolean;
  readonly onStopped: () => void;
}) {
  const { site, stopped } = props;
  const { environmentId, pid, port } = site;
  const name = `localhost:${port}`;
  const m = useMessages();
  const [stopping, setStopping] = useState(false);
  const openInBrowser = useOpenInSystemBrowser(environmentId);
  const stopServer = useAtomCommand(previewEnvironment.stopLocalServer, {
    label: "coordinator site stop",
  });
  const mayStop = useAtomValue(previewEnvironment.stopLocalServer.permissionAtom(environmentId));
  const canStop = useAtomValue(
    environmentPresentations.presentationAtom(environmentId),
    (presentation) => presentation?.serverConfig?.environment.capabilities.localServerStop === true,
  );

  const stop = async (serverPid: number) => {
    setStopping(true);
    const result = await stopServer({ environmentId, input: { pid: serverPid, port } });
    setStopping(false);
    if (result._tag === "Success") props.onStopped();
    else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      reportFailure(`Could not stop ${name}`, thrownErrorMessage(error, m) ?? String(error));
    }
  };

  return (
    <li className="flex min-w-0 items-center gap-2 text-sm">
      <GlobeIcon aria-hidden className="mt-0.5 size-4 shrink-0 self-start text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate tabular-nums",
            stopped && "text-muted-foreground line-through",
          )}
        >
          {name}
        </span>
        <span className="block text-xs text-pretty text-muted-foreground">
          {stopped ? "stopped" : props.line}
        </span>
      </span>
      {stopped ? null : (
        <>
          <Button
            size="xs"
            variant="ghost"
            aria-label={`Open ${name}`}
            onClick={() =>
              void openInBrowser(site.url).catch((error: unknown) =>
                reportFailure(
                  `Could not open ${name}`,
                  thrownErrorMessage(error, m) ?? String(error),
                ),
              )
            }
          >
            Open
          </Button>
          {mayStop && canStop && pid !== null ? (
            <Button
              size="xs"
              variant="outline"
              className="min-w-12"
              aria-label={`Stop ${name}`}
              disabled={stopping}
              onClick={() => void stop(pid)}
            >
              Stop
            </Button>
          ) : null}
        </>
      )}
    </li>
  );
}

/** A stopped site stays in the list as long as the bubble is open, so that Stop says what it did. */
export function SiteList(props: {
  readonly sites: ReadonlyArray<{ readonly site: MapSite; readonly line: ReactNode }>;
}) {
  const [stopped, setStopped] = useState<ReadonlyArray<MapSite>>([]);
  const isStopped = (site: MapSite) =>
    stopped.some((entry) => entry.key === site.key && entry.pid === site.pid);
  const running = new Set(props.sites.map(({ site }) => site.key));
  const rows = [
    ...props.sites,
    ...stopped.filter((site) => !running.has(site.key)).map((site) => ({ site, line: null })),
  ].sort((a, b) => a.site.port - b.site.port);
  if (rows.length === 0) return null;
  return (
    <BubbleSection title={rows.length === 1 ? "Local site" : "Local sites"}>
      <ul className="grid gap-2">
        {rows.map(({ site, line }) => (
          <SiteRow
            key={site.key}
            site={site}
            line={line}
            stopped={isStopped(site)}
            onStopped={() =>
              setStopped((before) => [...before.filter((entry) => entry.key !== site.key), site])
            }
          />
        ))}
      </ul>
    </BubbleSection>
  );
}
