import { expect, test } from "bun:test";
import { markdownHTML, taskCount } from "./md";
import { taskMarks, toggleTask } from "./task-toggle";

const page = `Intro

> [!warning] Always
> - Backup first.

## 1. Now

- [ ] SSH lock survives a reboot (@vault-server)
- [ ] Proxmox UI: 2FA for root, it is not protected by the SSH lock

\`\`\`
- [ ] not a task, code
\`\`\`

> [!note] Inside a callout
> - [x] done in a callout
>   - [ ] nested

1. [ ] numbered
* [X] star
`;

test("the boxes the page shows are the markers in the text, in order", () => {
  expect(taskCount(page)).toBe(6);
  expect(taskMarks(page).length).toBe(6);
  const html = markdownHTML(page, "p");
  expect([...html.matchAll(/data-task="(\d+)"/g)].map((m) => Number(m[1]))).toEqual([0, 1, 2, 3, 4, 5]);
});

test("ticking changes only that marker", () => {
  const next = toggleTask(page, 1, true, taskCount(page))!;
  expect(next).toContain("- [x] Proxmox UI");
  expect(next).toContain("- [ ] SSH lock");
  expect(next.length).toBe(page.length);
  const back = toggleTask(next, 1, false, taskCount(next))!;
  expect(back).toBe(page);
  expect(toggleTask(page, 2, false, 6)).toContain("> - [ ] done in a callout");
  expect(toggleTask(page, 3, true, 6)).toContain(">   - [x] nested");
  expect(toggleTask(page, 5, false, 6)).toContain("* [ ] star");
  expect(toggleTask(page, 0, true, 6)).not.toContain("- [x] not a task");
});

test("nothing changes when text and boxes do not match", () => {
  expect(toggleTask(page, 0, true, 5)).toBeNull();
  expect(toggleTask(page, 6, true, 6)).toBeNull();
  expect(toggleTask(page, -1, true, 6)).toBeNull();
});
