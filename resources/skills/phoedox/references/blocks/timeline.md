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
- **Dates from the knowledge graph** (ADR-0105, needs the plugin's `graph:read`), as option lines:
  - `from: contract` – every date attribute of the entries of that kind;
  - `from: device.warranty_until` – exactly that attribute;
  - `from: contract.start .. contract.end` – one range per entry from two attributes of the same kind;
  - several sources per line (commas) or several `from:` lines; a colour after a source
    (`contract.cancel_by [red]`) colours its events; `only: future` or `only: past` filters them.
  - Events are titled "<entry> – <attribute>" and link to the entry. Values count as dates when
    they are ISO dates (`2024-05-17`, `2024-05`). Check attribute names with `get_data_model`;
    prefer `from:` over copying dates that already live in entries, so the timeline stays current.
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

````markdown
```timeline
title: What is due
only: future
from: contract.cancel_by [red], device.warranty_until [orange]
from: contract.start .. contract.end [purple]
```
````

`validate_blocks` checks it; `create_document` and `update_document` return the same findings
as `blockProblems`. On whiteboards it is a block element (`kind: "timeline"`); `layout:
horizontal` fits there best.
