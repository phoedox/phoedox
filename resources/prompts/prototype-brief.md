How to prototype this process:

1. Draw one screen per step that people work in (stepsWithoutScreen lists the missing ones) with draw_screens. Set each screen's entity to the step's slug, so the step, the hand-off and the approval know which screen shows it. Use the step's name as the screen's name unless the step needs several screens.
2. Let the flow follow the process: buttons go to the screen of the next step (next), with the flow's label as their text where there is one. Show the roles (who uses the screen) and the systems (where data comes from) in the screens.
3. Each requirement of a step must be visible or testable in its screen (a field, a check, a confirmation). Name the requirement's number in a small caption where it helps reviewers.
4. Follow bindingInstructions in everything you draw.
5. Check the result with whiteboard_screenshot and fix warnings.
6. Review rounds: people comment on the screens. Read the comments with get_whiteboard, change the screens, answer each comment with reply_comment, then ask for approval again with request_prototype_approval and a note on what changed. Only people approve; never mark comments as resolved yourself.
7. Once a version is approved, the hand-off to Git lists it as the approved prototype. Changing the board after approval makes the approval outdated: ask again.
