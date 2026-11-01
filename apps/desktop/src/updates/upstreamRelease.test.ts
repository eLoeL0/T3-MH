import { assert, describe, it } from "@effect/vitest";

import { decideUpstreamNotice } from "./upstreamRelease.ts";

describe("decideUpstreamNotice", () => {
  it.each([
    ["0.1.6-martin.42", "v0.1.6", null],
    ["0.1.6-martin.42", "v0.1.7", { version: "0.1.7" }],
    ["0.1.6-martin.42", "v0.1.10", { version: "0.1.10" }],
    ["0.1.6-martin.42", "v0.1.5", null],
    ["0.1.6-martin.42", "nonsense", null],
    ["0.1.6-martin.42", "v0.1.7-nightly.20261101.1", null],
    ["0.1.6", "v0.2.0", { version: "0.2.0" }],
  ] as const)("%s with tag %s gives %j", (appVersion, tag, expected) => {
    assert.deepEqual(decideUpstreamNotice(appVersion, tag), expected);
  });
});
