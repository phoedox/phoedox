# ```timeline – timelines of dated events

This block comes from the official plugin `com.phoedox.timeline`. `get_project` lists it in
`pluginBlocks`; with `missing: true` the plugin is not active in the project yet, so the
block keeps its source until a project owner or administrator enables it (see `blocks/plugins.md`).

Use it for the history of a house, a server or a project, for contracts and their terms, or
for a plan with phases. For schedules with dependencies and progress use ```gantt; for a chart
with values over time use ```chart.

- **Options** at the top, all optional: `title: …`, `layout: vertical` (default, a list grouped
  by year) or `horizontal` (a time axis, good on whiteboards), `group: year | month | none`,
  `order: oldest | newest`.
- **One event per line**: a date, optionally an end date, then the title.
  - Dates: `2024`, `2024-05`, `2024-05-17`, `17.5.2024`, `5.2024`.
  - Ranges: `2021-03 – 2021-06` (also `-`, `..`, `to`), or `2022-09 – today` for something
    still going on.
  - A colour at the end of the title: `[blue]`, `[green]`, `[orange]`, `[purple]`, `[pink]`,
    `[red]`, `[yellow]`, `[gray]`.
- **Indented lines** under an event are its description. Titles and descriptions take Markdown,
  `@entry` mentions and `[[page]]` links.
- At most 300 events; empty lines and `#` comments are skipped. Events are sorted by date.

````markdown
```timeline
title: Our house
2019-05 Moved in
  Two rooms, a garden and a small basement.
2021-03 – 2021-06 Garage converted [green]
  The [[homelab]] got its own room and circuit.
2022-09 – today Fibre contract with @isp [purple]
  Cancel by the end of each August.
2024-04 Solar panels on the roof [yellow]
```
````

`validate_blocks` checks it; `create_document` and `update_document` return the same findings
as `blockProblems`. On whiteboards it is a block element (`kind: "timeline"`); `layout:
horizontal` fits there best.
