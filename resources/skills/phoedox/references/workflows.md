# Workflows

Flows that use several areas. The tools of each area are explained in its own
reference file (pages, decisions, knowledge graph, tasks, operations).

## Document a network or a home

1. `get_project`, `get_data_model` – which kinds exist (router, switch, access_point,
   server, device, room, floor, building, site, subnet …).
2. `search` (or `list_entities`) for existing devices first. Then create or update
   them with useful attributes (ip, mac, model, location fields): `upsert_entities`
   for many at once (up to 200 per call; failed rows come back in `errors`, the
   others are saved), `upsert_entity` for single ones.
3. Relations: `link_entities` with `uplink` (towards the internet), `wired_to`,
   `located_in` (device → room → floor → building → site), `powered_by`,
   `runs_on` (service → server/VM).
4. A page per area ("Network", "Emergency folder") that mentions the entries with
   `@slug`; tables for overviews. Add a ```status block for live tiles.
5. `diagnose` on a device checks that the path to the internet is complete.

## Onboard a server or service

1. `get_entity` if it exists (the agent may have created it with hardware facts).
2. `software_tree` shows what runs on it.
3. Page "<name>" in the right category: purpose, owner, how to restart, backups,
   dependencies (`@slugs`). Request blocks for health endpoints, then `create_check`
   to monitor one.
4. `link_entities` service `runs_on` server, service `depends_on` database …

## Troubleshoot

1. `search` → `get_entity` for the device the user names.
2. `diagnose` (path and status per station), `get_readings` (history of values,
   e.g. when a switch went off or a temperature dropped), `list_checks`.
3. `traverse` with `depends_on` to see what else is affected.
4. Agent hosts: `list_agent_actions` shows recent jobs and results; propose a
   restart with `prepare_agent_action` – a person signs it.
5. Write what you found into the device's page or a comment (`add_comment`), not
   only into the chat.






## Move existing documentation into Phoedox

1. Read the whole source first and draft the target structure before writing
   anything: top-level categories (e.g. Architecture, Guides, Operations, Legal,
   Plans, Archive) and, where a category would get more than about eight pages,
   sub-folders by topic with `/` (`Architecture/Backend`, `Architecture/Apps`,
   `Architecture/Data & sync`, `Architecture/AI & integrations`).
2. Show the user the structure (categories, folders, page titles) and wait for an
   answer before creating pages – moving many pages later is tedious.
3. Strip prefixes that only repeat the folder: "Architecture: auth concept" in
   `Architecture` becomes "Auth concept"; "Moderation – plan" in `Plans`
   becomes "Moderation". Keep words that carry meaning ("API overview").
4. Put plans and ideas into `Plans`, outdated or replaced pages into `Archive`
   (or mark them as superseded decisions), not between current pages.
5. Decisions go through `create_decisions` (up to 50 per call) with their old
   number as `ext_ref` (e.g. "D-321"), so `[[D-321]]` and `get_document("D-321")`
   keep working; tasks go onto a board, devices and services into entries – not as
   plain pages.
6. Rewrite internal links to `[[slug]]`, keep external links, and upload images
   with `upload_image` instead of linking to the old system.
7. When the structure has to change later, move pages with `batch_update`
   (`category`, `after`) – moving creates no new versions.
8. Finish with `get_project` and check the sidebar: no folder with a single page,
   no category that differs only in spelling, no title starting with its folder name.

## Phoedox instead of docs/ in a code repository

1. Move the Markdown files in as above; keep files that are code (an OpenAPI file
   the server embeds, brand assets for build scripts) in the repository.
2. In the repository's `CLAUDE.md` (or `AGENTS.md`), name the Phoedox project and the
   pages to read before changes, and let coding sessions read them over MCP:
   `get_document` with `heading` for one section, `search` for the rest, decisions
   by their own number (`get_document("D-649")`).
3. Replace links in code and texts (`--help`, READMEs, error messages) with the
   Phoedox addresses (`url` from the tool results). Pages that must be public
   (DEPLOY, CONFIG, legal) go into a publication that lists only those pages;
   the publication's fixed links (by page id) keep working after renames.
   People set that up in Phoedox (Publications).
4. Record new decisions with `create_decision` in the same session as the code
   change, and link the commit or pull request to the card (`link_task_code`).
5. Docs that change with a pull request: pass `pull_request` (`owner/repo#12`,
   `#12`, the pull request URL, or `owner/repo@branch` before the pull request
   exists) to `update_document` or `update_decision`. The change goes into a
   draft tied to the pull request; the pull request gets a "Docs changes" comment
   with links; merging publishes the drafts, closing without merge discards them.
   The published page stays unchanged until then, so other sessions keep reading
   the current state. New pages are created right away – mention them in the
   pull request instead.
6. Review docs per pull request with `change_summary` and `pull_request`: each
   changed page or decision with a line diff.
7. Leaving or backing up: `export_project` gives the owner a 15-minute download
   link – a ZIP with Markdown (front matter) plus JSON and files that Phoedox can
   import again, or with `format: git` a Git repository with one commit per
   version.

## From process model to code (prototype and hand-off to Git)

Imported processes (BPMN plugin), requirements (requirements plugin) and binding
instructions come together in a hand-off (ADR-0094):

1. Check the process: `prototype_brief` (or `bpmn.process`), then `requirements.coverage`
   – every step should have a role, every requirement a step that `satisfies` it.
2. Prototype it: one screen per step people work in with `draw_screens` (`entity` = the
   step's slug), then `request_prototype_approval`. People comment, you revise and answer
   (`reply_comment`), ask again with a `note`; people choose "Approve" or "Needs changes"
   in the decision. The hand-off lists each prototype with its approval.
3. `handoff_package` (project, entity) shows what Phoedox would write: the package
   `docs/phoedox/<entry>.md` (steps with roles, systems and flows, requirements as
   acceptance criteria, screens and pages that mention the process), `AGENTS.md`
   with the binding instructions (`get_instructions`), `CLAUDE.md` pointing to it,
   and the issue text. Tell people what is missing before they hand it off.
4. People start the hand-off on the entry page (Hand off to Git). Phoedox writes the
   files to the branch `phoedox/<entry>` (its own section in existing AGENTS.md and
   CLAUDE.md, between `<!-- phoedox:begin -->` and `<!-- phoedox:end -->`), opens an
   issue with the project's labels, assignees and mention (e.g. `@claude`) and a card.
   A second hand-off updates the same branch and comments on the issue.
5. The coding agent of their CI opens a pull request that names the issue
   (`Fixes #12`) or uses the branch; Phoedox links it to the card and follows it
   until it is merged. You may start a hand-off yourself with `start_handoff` only
   where the project allows it (Project settings → Code: off, as a suggestion, directly,
   or like the project's AI write mode); otherwise people start it.
6. Projects set to hand off **through Phoedox** (Project settings → Code) need no CI
   agent: Phoedox runs its own coding agent with the project's AI. Its file tools and
   commands run on the customer's runner (`phoedox-runner`), within a budget and step
   limit per run. Phoedox commits the result to `phoedox/<entry>` and opens the pull
   request. These runs start the same way (`start_handoff`, `mode: phoedox`, optional
   `model`). The entry page shows each run's steps, cost and summary.

When you are the coding agent: read `docs/phoedox/<entry>.md` and `AGENTS.md` first,
name each requirement's number in a test or the pull request, and never push to the
base branch.

## Show your coding work as a run (report_run)

When you work on code for a card or an entry (ADR-0104), people can follow it in
Phoedox: the card and the entry page show the run with status, steps, cost and
results, and the run opens a live transcript that can be replayed later.

1. Start: `report_run` with `project`, `title` (what you do), `task` (card id) or
   `entity` (entry slug), `tool` (your client) and `model`. Keep the returned `id`.
2. While you work: `report_run` with `run` and `events` for the key moments only:
   `message` (role `user` for the request, `assistant` for your plan and answers),
   `tool_call` / `tool_result` (`name` = tool, short text), `diff` (`name` = file,
   `text` = unified diff), `log` or `error`. Add `steps` and `costMicros` when known.
   Up to 200 events per call, 20 MB per run; no secrets in the transcript.
3. Look at `stopRequestedAt` in every answer: when it is set, someone asked you to
   stop. Finish the current step, report `status: cancelled` and stop.
4. End: `status` `done` or `failed`, a `summary` in Markdown and `results`
   (`branch`, `pr`, `commit` with `url`; `page` with `ref` = slug; `file` with
   `ref` = file id; `url`). Move the card yourself if the board's rules say so.

Tools outside MCP use the same through the REST API (`/projects/<p>/runs`).

## Record what you learned

- A decision becomes a decision (`create_decision`, see `decisions.md`), work to do a
  card on a board (`tasks.md`), facts about devices into entries (`knowledge-graph.md`), and
  explanations into pages (`pages.md`) – not all into one page.
- Keep the documentation healthy afterwards: `find_documentation_gaps`,
  `list_duplicates`, `change_summary` (see `operations.md`).

