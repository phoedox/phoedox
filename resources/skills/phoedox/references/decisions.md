# Decisions (ADRs)

Decisions are documents of type `adr`, numbered per project (ADR-0001 …). Phoedox
assigns the number and never reuses it; you can use it wherever a document is
expected. Use decisions for decisions – not Markdown pages.

**Let people decide in the chat:** after preparing a proposed decision with options, `show_page` with its number (e.g. `ADR-0012`) shows it as a view in hosts with MCP Apps; the person picks an option (or "nothing fits") with a comment right there. Read the answer afterwards with `get_document`.

## Record a decision

1. `list_decisions` (optionally `query`, `status`) – is it already decided, or does a
   new one replace an old one?
2. `create_decision` with `context`, `decision`, `consequences` and `alternatives`,
   in the main language; `status` accepted unless people still have to decide.
3. A decision that replaces an older one sets `supersedes` (number or slug). Phoedox
   marks the older one as superseded – do not change its status yourself. If it
   replaces only part of it, also set `supersedes_partly` and `supersedes_scope`
   (which part); the older one becomes `partially_superseded` and stays valid
   otherwise.
4. `update_decision` changes fields later; for small text changes use
   `update_document` with `edits` and `field`.

## Prepare a decision for people

When a person has to choose (the user asks "what are my options?", or you are not
allowed to decide), do not pick one yourself:

1. `create_decision` with `status: proposed`, the context, and `options`: each
   option has a `title` and a Markdown `description` with pros, cons and cost. The
   `decision` field stays empty; Phoedox assigns option ids (`o1`, `o2`, …).
   When options can be combined (e.g. "own chats" and "sharing by link"), add
   `select: "many"`: people may then tick several options together. The default
   (`one`) lets them pick exactly one.
2. Tell the user to decide on the page: they pick an option (the decision becomes
   `accepted`, the chosen option(s) its decision text, the others its alternatives;
   with `select: "many"` the response lists all chosen ids in `choices`) or answer
   "nothing fits", each with an optional comment. You never decide.
   People can change the choice later ("Change decision"): the new option(s)
   replace the old ones in the decision text and alternatives, and "nothing
   fits" opens the decision again. Such responses carry `changed: true`.
   With several open decisions, point them to "Decide one after another" on the
   decisions page: it walks through every proposed decision with options, one after
   another (skipping is possible).
3. Later, `list_decisions`: `needsOptions: true` means the last answer was "nothing
   fits". Read the `responses` with `get_document` (the comments say what is
   missing) and offer new options with `update_decision` (`options` replaces the
   list; the responses stay).

## Proposals and the status

`status` defaults to `proposed`. Set `accepted` when the decision was already
made (the user said so, or it is built); otherwise people find a long list of
open proposals.

A proposed decision **without options** is a proposal: people answer it on the
page with **Accept** (status `accepted`), **Reject** (`rejected`) or **Needs
changes** (stays `proposed`, `needsOptions: true` in `list_decisions`; the
response comment says what to change – revise it with `update_decision`). They
can change that answer later. Responses carry `choice`: `accept`, `reject` or
`none`.

## Import many decisions

- `create_decisions` takes up to 50 at once; each item reports its own result, and an
  item may supersede an earlier one of the same call.
- `ext_ref` keeps a decision's own number from another system ("D-640"): links like
  `[[D-640]]`, `search`, `get_document("D-640")` and every tool that takes a
  document find it, while Phoedox still assigns ADR numbers.
- `translations` (language → title and texts) saves translations in the same call;
  set `original: true` there only for the user's own text in that language.

```json
{"project": "app", "decisions": [
  {"title": "Use SQLite on devices", "ext_ref": "D-101", "status": "accepted",
   "context": "…", "decision": "…",
   "translations": {"de": {"title": "SQLite auf Geräten", "decision": "…", "original": true}}},
  {"title": "Sync over WebSocket", "ext_ref": "D-102", "status": "accepted", "decision": "…",
   "supersedes": "D-101", "supersedes_partly": true, "supersedes_scope": "only the sync part"}]}
```
