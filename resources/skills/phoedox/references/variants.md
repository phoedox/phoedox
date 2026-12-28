# Variants of apps and whiteboards

When people ask for **several versions** of an app or a whiteboard (for
example "make 3 designs of the start screen", "two layouts to compare"), do
not pack them into one app or one board. Make each version its own app or
whiteboard in a **variants group** (ADR-0122):

- Pass the same `variants` value to each `create_app` call (or to
  `draw_screens`, `draw_diagram` or `save_whiteboard` without `document`).
  It is the title of the group, for example `"Start screen"`; the first call
  creates the group in the given `category`, later calls join it. A slug or
  id of an existing group works too.
- Give each variant a title that says what is different ("Start screen –
  cards", "Start screen – minimal"). Variants are labelled A, B, C … in the
  order you create them.
- A group holds either apps or whiteboards, never both, and at most 26
  variants.
- Each variant is a full app or board with its own files, comments and
  history. Check each one with `app_screenshot` or `whiteboard_screenshot`
  and its slug, and fix it with `edit_app` or `edit_whiteboard` as usual.
- Pictures of apps are made in the browser of someone who may edit them. For
  a group that happens by itself when they open it: the overview (tiles) runs
  each variant without a current picture once. Until then `app_screenshot`
  has no picture of a new variant: ask the person to open the group's overview.

`get_variants` with the group's slug lists the variants (label, slug,
title) and, once people chose, the chosen variant (`chosen`, plus `also` when
they kept several together) and the decision.

## Mixing variants

People can ask for a mix: they pick two or more variants and write what should
come from which ("colours of B, the dark background of D"). `get_variants`
then shows `mix` with `variants` (labels, slugs, titles), `note` and `by`.
When people ask you to build it (often by pasting "build a new variant that
combines B and D …"):

1. Read the named variants (`get_app` / `get_whiteboard`, and their
   screenshots) and follow the note; where it says nothing, ask or keep what
   the variants share.
2. Create the mix as a **new variant in the same group** (`variants` = the
   group's slug) with a title that says what it combines, e.g. "Start screen –
   colourful night (B + D)". Never overwrite the variants you mix.
3. The next variant added answers the request (`mix.done`); people then
   compare and choose as usual.

## What people do with them

- The group is one entry in the sidebar (document type `variants`). Its page
  shows the variants as **tabs** (also with the arrow keys), **side by
  side** (two or more chosen) or as **tiles** with previews.
- People add a variant as a copy of another, also from any app or board
  ("Add variant" turns it into a group with the page as variant A).
- **Choosing** a variant is for people only, like deciding. It creates a
  decision with the variants as options and the chosen one as result; the
  chosen variant becomes a normal page in the group's place, the group with
  the other variants is archived under the decision and each of them can be
  restored as a page.
- People can also **keep several variants together** (for example a light
  and a dark design): all of them become pages and the decision records the
  combination. Or they ask for a **mix** of several (see above).

Tell people where the group is (its link) and that they can compare and
choose there. Do not create a decision about the variants yourself.
