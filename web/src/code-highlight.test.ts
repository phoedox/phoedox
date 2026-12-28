import { expect, test } from "bun:test";
import { StreamLanguage } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { highlightTree, tagHighlighter, tags as tg } from "@lezer/highlight";
import { codeLanguage, commandRanges, looksLikeCommands } from "./code-highlight";

test("languages from the ``` name, commands guessed", () => {
  expect(codeLanguage("fish", "")).toBe("shell");
  expect(codeLanguage("YML", "")).toBe("yaml");
  expect(codeLanguage("ts", "")).toBe("typescript");
  expect(codeLanguage("brainfuck", "")).toBe("");
  expect(codeLanguage("", "sudo pacman -S git uv\nmkdir -p ~/ki\ncd ~/ki\ngit clone https://x")).toBe("shell");
  expect(codeLanguage("", "Dear diary,\ntoday was fine.")).toBe("");
  expect(looksLikeCommands("$ ls -la\n$ cat x")).toBe(true);
});

test("a stream language parses outside an editor", () => {
  const text = 'uv pip install torch --index-url "https://x" # gpu';
  const tree = StreamLanguage.define(shell).parser.parse(text);
  const seen: string[] = [];
  highlightTree(tree, tagHighlighter([{ tag: tg.string, class: "s" }, { tag: tg.comment, class: "c" }]), (from, to, cls) => seen.push(`${cls}:${text.slice(from, to)}`));
  expect(seen).toContain('s:"https://x"');
  expect(seen).toContain("c:# gpu");
});

test("the program of each shell line stands out", () => {
  const text = "sudo pacman -S git\n  cd ~/ki\n# note\n$ FOO=1 uv pip install x";
  const words = commandRanges(text).map((r) => text.slice(r.from, r.to));
  expect(words).toEqual(["pacman", "cd", "uv"]);
});
