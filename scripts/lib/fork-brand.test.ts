import { describe, expect, it } from "vite-plus/test";

import { applyForkBrand } from "./fork-brand.ts";

describe("applyForkBrand", () => {
  it.each([
    ["Restart T3 Code to finish", "Restart M3 Code to finish"],
    ["Der T3-Code-Server", "Der M3-Code-Server"],
    ["Official T3 Code has a new release", "Official T3 Code has a new release"],
    ["about official T3 Code releases", "about official T3 Code releases"],
    ["a fork of the original project, T3 Code.", "a fork of the original project, T3 Code."],
    ["# Added by T3 Code", "# Added by T3 Code"],
    ["Written by T3 Code: runs", "Written by T3 Code: runs"],
    ["T3 Code (Alpha)", "T3 Code (Alpha)"],
    ["T3 Code · Studio", "T3 Code · Studio"],
    ["Managed by T3 Code · v1.2", "Managed by M3 Code · v1.2"],
    ["mcp__t3-code__status", "mcp__t3-code__status"],
  ])("%s", (source, shown) => {
    expect(applyForkBrand(source)).toBe(shown);
  });
});
