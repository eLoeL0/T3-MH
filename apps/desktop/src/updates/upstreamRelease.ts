import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

const UPSTREAM_REPOSITORY = "pingdotgg/t3code";

const LatestRelease = Schema.Struct({ tag_name: Schema.String });

export function decideUpstreamNotice(
  appVersion: string,
  latestTag: string,
): { readonly version: string } | null {
  const version = /^v(\d+\.\d+\.\d+)$/.exec(latestTag)?.[1];
  if (version === undefined) return null;
  const base = appVersion.split("-", 1)[0] ?? appVersion;
  return compareSemverVersions(version, base) > 0 ? { version } : null;
}

/** GitHub leaves prereleases out of `releases/latest`, so nightlies never reach the notice. */
export const fetchUpstreamReleaseNotice = Effect.fn("upstreamRelease.fetchUpstreamReleaseNotice")(
  function* (appVersion: string) {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
    const response = yield* client.execute(
      HttpClientRequest.get(
        `https://api.github.com/repos/${UPSTREAM_REPOSITORY}/releases/latest`,
      ).pipe(
        HttpClientRequest.setHeaders({
          accept: "application/vnd.github+json",
          "user-agent": "t3-code-desktop",
        }),
      ),
    );
    const { tag_name: tag } = yield* HttpClientResponse.schemaBodyJson(LatestRelease)(response);
    const notice = decideUpstreamNotice(appVersion, tag);
    return notice === null
      ? null
      : {
          version: notice.version,
          url: `https://github.com/${UPSTREAM_REPOSITORY}/releases/tag/${tag}`,
        };
  },
);
