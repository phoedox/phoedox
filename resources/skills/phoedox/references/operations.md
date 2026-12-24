# Operations: monitoring, APIs, maintenance, real devices

## Monitoring and APIs

- `list_environment` lists the project's `{{variables}}` (secret values are never
  shown). Request blocks on pages use them (see `blocks/request.md`).
- `run_request` runs a request block of a page – only GET, HEAD and OPTIONS. People
  run any method from the page.
- `create_check` monitors a reading request block on a schedule; `list_checks` shows
  checks with their last state.
- `get_readings` returns the history of measured values (e.g. when a switch went off
  or a temperature dropped).

## Safe storage (secret files)

Projects and organizations keep secret files in a safe storage (ADR-0121): signing
keys, certificates, recovery codes. Files are sealed with the instance's master key
and never show in file lists, search, previews or exports. People must confirm it is
them before they see one.

- `safe_storage_put` stores a file (text in `content`, binary in `content_base64`,
  at most 256 KB). A file with the same name is replaced. Writing needs no approval.
- `safe_storage_list` lists the project's files and its organization's: names,
  sizes, key kinds (`ed25519`, `ecdsa`, `rsa`) and public keys, never the content.
- `safe_storage_sign` signs a message with a key. ed25519 signs the message itself,
  ECDSA and RSA sign its SHA-256 hash (RSA: `pkcs1v15` by default, or `pss`). You
  get the signature as base64 and the public key; you never see the key.
- `safe_storage_decrypt` decrypts a base64 value with an RSA key (`oaep-sha256` by
  default, `oaep-sha1`, `pkcs1v15`).
- `safe_storage_read` returns the file itself. Use it only when an action cannot do
  the job: it needs its own approval, because the content stays in your history.

**Approval.** Each use needs a person's approval for this one file and your session:
- Project owners approve, or editors too when the project allows it; organization
  admins approve for the organization's files. They confirm it is them first.
- The approval holds for a time window (15 minutes by default).
- The first call returns `status: approval_needed` with a `link` and files the
  request; the approvers get a notification. Give the user the link, wait until
  they say they approved, then call again. Do not retry in a loop.
- Always say in `reason` what you need the file for.

## Maintenance

`list_maintenance_plans`, `save_maintenance_plan` for recurring work (filters,
batteries, certificates) with an interval and the entries it applies to.

## Real devices

- Agent hosts: `list_agent_actions` shows recent jobs and results; propose an action
  (restart a service, update packages …) with `prepare_agent_action` – a person signs
  it in the browser, the agent checks the signature.
- Plugin tools `plugin_*` (e.g. Home Assistant) read and switch devices. Switching
  becomes a suggestion unless an owner allowed AI control for that one device.
- Never retry an action that became a suggestion; tell the user.

## Keep documentation healthy

- `find_documentation_gaps`: failing checks, rule violations, pages and entries whose
  review date passed (`review_due`), broken mentions, devices without a location,
  undocumented and incomplete entries, empty and stale pages.
- Review dates: `get_document` shows `review` (interval, last review, `due`,
  `overdue`). `set_page_review` sets the interval (`everyDays`) and required
  reading (and whether the page shows comments and attachments, see `pages.md`);
  with `reviewed: true` it marks the page as checked – only after you
  verified that it is still correct (e.g. while working through `review_due`).
- `list_duplicates` → `merge_entities` (only where AI writes directly).
- `change_summary` for "what changed this week"; with `pull_request` the doc
  changes waiting for that pull request (see `workflows.md`).
- `export_project` (owners): a download link to the whole project as ZIP or Git.
- `archive_link` keeps a copy of a manual a link page points to.
