# ```rack – a rack by height unit

Comes from the official plugin `com.phoedox.rack` (it used to be built in). `get_project` lists
it under `pluginBlocks`; `missing: true` means the project has not enabled the plugin yet. The
plugin's tool `rack.layout` returns the units, devices, live status, unplaced devices and
overlaps of a rack as JSON.

The block holds the rack's entry. Devices appear by their `mounted_in` relation with `u`
(lowest height unit, 1 = bottom) and `height` on the relation; the rack's `height_units`
attribute sets its size (default 42). Overlaps and devices without a position are shown.

````markdown
```rack
@rack-basement
```
````

It only names the entry and always shows the current state with live status;
`validate_blocks` warns when the rack's entry does not exist. Published and shared pages show
only the rack's name (entries stay private).
