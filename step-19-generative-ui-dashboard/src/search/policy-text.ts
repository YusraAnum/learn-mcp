// Splits a policy into passages: one per rule, each with its line number.
// One rule each, because a rule is what an answer cites. A whole document as
// one passage would match everything a little, and its citation would point at
// nothing in particular.

export interface Passage {
  /** The line the rule starts on, from 1, counting every line of the document. */
  line: number;
  content: string;
}

export interface PolicyText {
  title: string;
  passages: Passage[];
}

const HEADING = /^#{1,6}\s+(.+)$/;
const RULE = /^(?:\d+[.)]|[-*])\s+(.+)$/;

/** The first "# Heading" is the title. A number or bullet starts a rule; the lines under it, up to a blank one, belong to it. */
export function splitPolicy(text: string): PolicyText {
  const passages: Passage[] = [];
  let title = "";
  let open: Passage | undefined;
  text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/).forEach((raw, index) => {
    const line = raw.trim();
    const heading = HEADING.exec(line)?.[1].trim();
    if (!line || heading) {
      open = undefined;
      if (heading && !title) title = heading;
      return;
    }
    const rule = RULE.exec(line)?.[1].trim();
    if (rule || !open) {
      open = { line: index + 1, content: rule ?? line };
      passages.push(open);
    } else {
      open.content += ` ${line}`;
    }
  });
  return { title, passages };
}
