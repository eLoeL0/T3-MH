import { inboxOptionReply } from "@t3tools/shared/inbox";

/** `## Options` as `parseAgentReport` reads it, but in the rendered reply. */
const OPTIONS_TITLE = /^options\s*:?$/i;
const QUESTION_END = /\?[)\]"'”’»]*$/;
const OWN_CLICK = "a, button, summary, input, select, textarea, video, audio";

interface OptionsSection {
  readonly rows: ReadonlyArray<HTMLLIElement>;
  readonly question: string;
}

const isAfter = (node: Node, other: Node) =>
  (other.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

const plainText = (element: HTMLElement) =>
  element.innerText
    .replace(/\u2060/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** The numbered rows under the last `## Options` heading, with the question above them. */
function optionsSection(reply: HTMLElement): OptionsSection {
  const headings = [...reply.querySelectorAll<HTMLElement>("h2, h3")];
  const start = headings.findLast((heading) => OPTIONS_TITLE.test(plainText(heading)));
  if (!start) return { rows: [], question: "" };
  const end = [...reply.querySelectorAll("h1, h2, h3, h4, h5, h6")].find((heading) =>
    isAfter(heading, start),
  );
  const inSection = (element: Element) =>
    isAfter(element, start) &&
    (!end || isAfter(end, element)) &&
    !element.closest("li, blockquote");
  const lists = [...reply.querySelectorAll("ol")].filter(inSection);
  const rows = lists.flatMap((list) =>
    [...list.children].filter((row) => row instanceof HTMLLIElement),
  );
  const first = lists[0];
  const above = [...reply.querySelectorAll("p")].findLast(
    (paragraph) => first && inSection(paragraph) && isAfter(first, paragraph),
  );
  const question = above ? plainText(above) : "";
  return { rows, question: QUESTION_END.test(question) ? question : "" };
}

/** Makes a reply's option rows look and focus like buttons until the returned function runs. */
export function markReplyOptions(reply: HTMLElement): () => void {
  const { rows } = optionsSection(reply);
  for (const row of rows) {
    row.dataset.replyOption = "";
    row.role = "button";
    row.tabIndex = 0;
  }
  return () => {
    for (const row of rows) {
      delete row.dataset.replyOption;
      row.role = null;
      row.removeAttribute("tabindex");
    }
  };
}

/** The message that picks the option row an event is on, or null when it is on none. */
export function pickedReplyOption(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  const row = target.closest<HTMLLIElement>("li[data-reply-option]");
  const reply = row?.closest<HTMLElement>(".chat-markdown");
  if (!row || !reply) return null;
  const control = target.closest(OWN_CLICK);
  if (control && row.contains(control)) return null;
  // A drag that selects text ends in a click too.
  const selection = row.ownerDocument.getSelection();
  if (selection && !selection.isCollapsed && selection.containsNode(row, true)) return null;
  const { question } = optionsSection(reply);
  const list = row.parentElement as HTMLOListElement;
  const number = row.value || list.start + [...list.children].indexOf(row);
  const text = plainText(row).replace(/\s*\(recommended\)/gi, "");
  return `${question} ${inboxOptionReply({ number, text })}`.trimStart();
}
