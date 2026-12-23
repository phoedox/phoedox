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

`get_variants` with the group's slug lists the variants (label, slug,
title) and, once people chose one, the chosen variant and the decision.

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

Tell people where the group is (its link) and that they can compare and
choose there. Do not create a decision about the variants yourself.
