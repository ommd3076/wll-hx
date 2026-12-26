# Status of this branch: paused on 2026-12-26, unfinished

Adds a finger window (thumb and index tips of both hands), a thermal effect inside it, and a dark interface.

- Code is present for hand tracking (`app/hands.js`), the window mask (`app/gl/pipeline.js`), the thermal effect and the new cards (`app/ui/gate.js`).
- The full browser test set was not completed after these changes, and nothing was tried with a real camera.
- The look of the panel and the start card was not reviewed.
- After a fresh clone run `python scripts/fetch_vendor.py` again: there is a new hand model.
