# Implementation package: {title}

Written by Phoedox from the project "{project}": {url}

Phoedox replaces this file on every hand-off. Change the source in Phoedox, not here.
{{#goal}}
## Goal

{goal}
{{/goal}}{{#notes}}
## Notes for this hand-off

{notes}
{{/notes}}{{#steps}}
## Process steps

The steps in order, as modelled in Phoedox. "Next" lists the following steps with the condition of the flow, if any; "Screens" the prototype screens that show the step.

| # | Step | Type | Role | Systems | Next | Screens |
|---|---|---|---|---|---|---|
{steps}
{{/steps}}{{#criteria}}
## Acceptance criteria

Each requirement below must be met. Name its number in a test or in the pull request.

{criteria}
{{/criteria}}{{#screens}}
## Screens and prototypes

Build the user interface after the approved prototypes; where none is approved yet, treat the screens as a draft.

{screens}
{{/screens}}{{#related}}
## Related entries

{related}
{{/related}}{{#pages}}
## Related pages

{pages}
{{/pages}}
## How to work

- Follow `AGENTS.md` in the repository root. Its rules are binding.
- Implement the process as described above, with a test or check for each acceptance criterion.
- Open a pull request against `{base}` that names the hand-off issue ("Fixes #…"). Never push to `{base}` directly.
- If something is unclear or conflicts with the binding rules, ask in the issue instead of guessing.
