# ```familytree – family trees

This block comes from the official plugin `com.phoedox.genealogy` ("Family tree"). `get_project`
lists it in `pluginBlocks` when the plugin is active in the project. The plugin also adds the
kinds `relative`, `place`, `parish` and `source` and its own tools (`plugin_genealogy_*`):
read `plugin_genealogy_guide` before filling a family tree, `plugin_genealogy_gaps` shows what
is missing, `plugin_genealogy_add_family` writes people, relations and sources in one call.

The block shows the family of one relative, or only the ancestors or the descendants:

````markdown
```familytree
@lena-mueller-1985
view: family
generations: 4
open: @georg-schmidt-1890 siblings, @karl-mueller-1950 children
closed: @peter-mueller-1952 parents
title: Lena's family
```
````

- The first line names the relative (`@slug`, or `person: @slug`).
- `view: family` (ancestors above, children and grandchildren below, siblings with their
  partners and children beside), `view: ancestors` (parents above) or `view: descendants`
  (children below, partners beside), or `view: map` (the origin map: ancestors at their birth
  places, else baptism, residence or death place, with lines from the parents' places to the
  child's, coloured by family line). Without `view` the block shows the ancestors.
- `generations: 1–8` (default 4) counts rows upwards (family, ancestors) or downwards
  (descendants); the family view shows at most two rows of children.
- `open:` and `closed:` list branches as `@person parents`, `@person siblings` or
  `@person children` (`@person` alone = all three), comma separated. Use them to show a
  side branch the default leaves out (siblings of an ancestor, children of a sibling) or to
  hide one. `title:` optional. German keys work too (`ansicht: familie`, `generationen`,
  `offen: @x geschwister`, `zu: @y eltern`, `titel`).
- `side: mother` or `side: father` (`seite: mütterlicherseits` / `väterlicherseits`) keeps
  only that parent's side of the first person: the other parent, their ancestors and the
  half-siblings through them are left out (ADR-0127). For "everything on my mother's side,
  the rest hidden" write `side: mother`, with `view: family` or `ancestors` and, for the
  mother's siblings and their families, `open: @mother siblings`. Readers can switch back to
  both sides; when they move to another person the tree shows both of that person's parents.

In the web app readers move and zoom the tree, open and close branches with the small
handles on each person or all at once within the chosen generations ("Expand all"), follow a path back, search with "Find person …" and copy the
current view as block text ("Copy block"). The printer button prints the tree as it is
open on one sheet (A4 to A0, for example a poster on A1): readers choose whether dates (none,
years or full dates), places, birth names, occupations and weddings are printed, see how large
the names come out, and print, save as PDF for a print shop, or download an SVG. Open the
branches that should be on the poster first (`open:` in the block, or "Expand all"). `plugin_genealogy_find` finds relatives by name,
birth name, year or place when you need a slug.

The origin map needs coordinates on the places (`lat`/`lon` on the `place` entry).
`plugin_genealogy_map` lists the ancestors' places and those still without coordinates;
`plugin_genealogy_geocode` looks one place up in OpenStreetMap (today's name, district,
state, country) and stores the coordinates with their source – one place per call, at most
one per second; it sends only the place, never people. In the web app readers press
"Look up in OpenStreetMap" on the map. The map prints like the tree (A4 to A0).
Its background is a choice of the reader in the web app, not of the block: the plugin's own
borders (default, offline) or OpenStreetMap / OpenTopoMap tiles, loaded only after the
reader agrees, because their browser then contacts the tile server. Point people there when
they want roads, towns or relief under the map.

Partners get a solid line; set `divorce_date` on the partnership and the line is dashed.

Further surnames (one per marriage, name changes, adoption) are the attribute `surnames` of
a relative, oldest first: `Huber (married to @josef-huber, 1921–1934); Weber (name change,
from 1950)`. With `plugin_genealogy_add_family` pass them as
`surnames: [{name, kind: married|change|adoption|alias, partner, from, to, note}]` (partner:
a ref of `people` or `@slug`); they are merged with the names already there. The entry page
lists them, `plugin_genealogy_find` finds people by every one, GEDCOM keeps them. Ask for
each married name instead of deriving it from a husband's surname.

Step and foster siblings: `plugin_genealogy_add_family` with `siblings: [{a, b, type: "step"}]`
(or `foster`, `half`); for people already linked as siblings the type updates the link. The
tree marks them "stepbrother", "stepsister" … and joins them with a dashed line. Do not set
the type on someone's data unless they ask or a source says so; a note such as "step-brother
according to grandma" is a reason to ask.

Adopted, foster and step children (`plugin_genealogy_add_family` parents with `type`
adopted, foster or step) get a dashed, dotted or dash-dotted line and a marker on their box.
Record the parents by birth as well when they are known: they stay the main parents above the
person, and a step or adoptive parent stands beside their partner with a line of their own.

The picture is drawn from the knowledge graph and stays current. Outside the project
(publications, shared pages, guests) living people appear as "living person" without data,
or are left out, as the project owner set it. `validate_blocks` checks the block.

## Family tree documents

The plugin also adds the document type `familytree` ("Family tree", ADR-0128): the whole work
in one document with the tabs Tree, People (everyone, by surname, with search), Origin map and
Sources (with the people each one documents). Create one when people want a family tree of
their own – "make me a family tree", "a page for our family" – instead of a page with only the
block:

```json
create_document {"project": "…", "type": "familytree", "title": "Family Müller",
  "content": {"root": "lena-mueller-1985", "view": "family", "generations": 4,
              "side": "", "open": ["@georg-schmidt-1890 siblings"], "closed": [], "title": ""}}
```

`root` is the start person (a relative of the project, without `@`); `view` family, ancestors
or descendants (the map is its own tab); `generations` 1–8; `side` mother, father or empty;
`open`/`closed` as in the block. The plugin checks the content and refuses an unknown person.
Change it with `update_document` and `content` (the whole object). Editors change the same
settings above the tree and keep the branches they opened with "Keep this view".
`plugin_genealogy_people` and `plugin_genealogy_sources` return the two lists.

Use the block for a view inside another page (a chapter about the mother's side, a page about
one branch); use the document for the family tree itself. Both are fine side by side.

People can also create a page with the block with New → Page → "Family tree" (they pick the person),
and import a family tree file with New → Import → "Family tree (GEDCOM)" or "Family tree
(JSON)" (the add_family format, with a preview first). For large files point people to the
import dialog instead of reading the file into tool calls.
