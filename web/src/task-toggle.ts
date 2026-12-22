// Ticking off task list items (- [ ] / - [x]) in the page view: the n-th
// checkbox the page shows is the n-th task marker in its Markdown. The
// renderer numbers the boxes (data-task); this finds the markers in the
// source, outside code fences. If the two counts differ (an edge case of
// Markdown this line scan does not follow), nothing is changed.

/** A task list item's marker: list bullet or number, then [ ], [x] or [X]. */
const TASK = /^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])(?=\](?:[ \t]|$))/;
const FENCE = /^(?:[ \t]*>)*[ \t]{0,3}(`{3,}|~{3,})/;

/** Offsets of the state character ([ ]/[x]) of every task marker, in order. */
export function taskMarks(md: string): number[] {
  const out: number[] = [];
  let fence = "";
  let at = 0;
  for (const line of md.split("\n")) {
    const f = FENCE.exec(line);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = "";
    } else if (!fence) {
      const m = TASK.exec(line);
      if (m) out.push(at + m[1].length);
    }
    at += line.length + 1;
  }
  return out;
}

/** The Markdown with task n ticked (checked) or not, or null when the
 * markers in the text do not match the rendered boxes (rendered = their count). */
export function toggleTask(md: string, n: number, checked: boolean, rendered: number): string | null {
  const marks = taskMarks(md);
  if (marks.length !== rendered || n < 0 || n >= marks.length) return null;
  const i = marks[n];
  return md.slice(0, i) + (checked ? "x" : " ") + md.slice(i + 1);
}
