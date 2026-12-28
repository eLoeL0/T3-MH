import { expect, it } from "vite-plus/test";
import { cases } from "./cases.ts";
import { countWords, grade, MAX_SHORT_WORDS } from "./grade.ts";

const byId = (id: string) => cases.find((entry) => entry.id === id)!;
const fix = byId("fix-with-worse-number");
const GOOD = `**The import works again<more>, after three nights without orders</more>.**

- <swap to="The import now takes 19 minutes, up from 15">From 15 to 19 minutes now</swap>.
<more>

- The supplier renamed \`order_no\`.

</more>`;

it("passes a reply whose short view keeps the numbers", () => {
  expect(grade(GOOD, fix)).toEqual([]);
});

it("fails a fact that only the full view states", () => {
  expect(grade("The import works again.<more> It went from 15 to 19 minutes.</more>", fix)).toEqual(
    fix.mustStayShort.slice(1).map((pattern) => `short view lacks ${pattern}`),
  );
});

it.each([
  ["never closed", `${GOOD} <more>rest`],
  ["closes nothing", `${GOOD}</more>`],
  ["inside <more>", `${GOOD} <more>a <more>b</more></more>`],
  ["without a usable to", `${GOOD} <swap>x</swap>`],
  ["not plain words", `${GOOD} <swap to="**long**">x</swap>`],
  ["not plain words", `${GOOD} <swap to="long">\`x\`</swap>`],
])("reports a mark that is %s", (problem, reply) => {
  expect(grade(reply, fix).join("\n")).toContain(problem);
});

it("ignores marks quoted in code", () => {
  expect(grade(`${GOOD} Type \`<more>\`.\n\n\`\`\`html\n<swap>\n\`\`\``, fix)).toEqual([]);
});

it("counts words in the short view only", () => {
  const filler = "word ".repeat(MAX_SHORT_WORDS);
  expect(countWords("- **Two** words —")).toBe(2);
  expect(grade(`${GOOD}\n\nDone.<more> ${filler}</more>`, fix)).toEqual([]);
  expect(grade(`${GOOD}\n\n${filler}`, fix).join()).toContain("words");
});

it("wants the detail in the lines, not in a block below them", () => {
  const detail = "word ".repeat(30);
  const block = grade(`${GOOD}\n\n<more>\n\n${detail}\n\n</more>`, fix);
  expect(block.join()).toContain("in new lines");
  const item = grade(`${GOOD}\n- <more>${detail}</more>`, fix);
  expect(item.join()).toContain("in new lines");
});

it("wants a table of data in the short view, outside the word limit", () => {
  const compared = byId("measured-comparison");
  const facts = "Not tried on CI.";
  const row = `| ${"word ".repeat(MAX_SHORT_WORDS)}| 205 s | 39 s |`;
  const table = `| Workers | Heron | Falcon |\n|---|---|---|\n${row}`;
  expect(grade(`${facts}\n\n${table}`, compared)).toEqual([]);
  expect(grade(`${facts} 205 s, 39 s<more>\n\n${table}\n\n</more>`, compared).join()).toContain(
    "lacks the table",
  );
});

it("wants no marks in the control", () => {
  const control = byId("control-one-line");
  expect(grade("It uses port 5180.", control)).toEqual([]);
  expect(grade("It uses port 5180<more>, set in the config</more>.", control)).toHaveLength(1);
});
