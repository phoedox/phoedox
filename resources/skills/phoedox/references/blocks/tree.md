# ```tree – trees from the knowledge graph

Comes from the official plugin `com.phoedox.tree` (it used to be built in). `get_project` lists
it under `pluginBlocks`; `missing: true` means the project has not enabled the plugin yet. The
plugin's tool `tree.layout` (root, relation, direction, depth) returns the tree with live
status as JSON. A tree shows at most 300 entries.

`root: @entry` and the `relation` to follow; the entries are laid out top-down and open
when clicked. `direction: in` (default) collects entries whose relation points *to* the
root – switches and devices `wired_to` the router (or `uplink` over Wi-Fi), people with
`reports_to` their lead; `direction: out` follows the relation from the root (e.g.
`parent_of`). `depth` 1–8 (default 4). Without a relation every relation is followed.
Check `get_data_model` for the relations the project allows.

````markdown
```tree
title: Home network
root: @router
relation: wired_to
direction: in
```
````

It only names the root and always shows the current state with live status;
`validate_blocks` warns when the root entry does not exist. Published and shared pages show
only the root's name (entries stay private).
