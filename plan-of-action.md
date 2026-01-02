# POA: Userscript + Bundler (Option A)

## 1) Pick a "shape" for your project

**Goal:** Your repo has clean modules, but outputs one `dist/babbel-calendar.user.js` you paste (or auto-load) in Tampermonkey.

### Suggested structure:

```
src/
  index.js (entry point that runs the IIFE / init)
  dom/ (query helpers, waitFor, selectors)
  calendar/ (FullCalendar-specific helpers: visible days, hour lanes, parsing)
  features/
    template/ (model + persistence)
    add/ (add flow)
    delete/ (select-delete flow)
    ui/ (header injection + drawer + log)
    state/ (shared state machine: busy, deleteMode, etc.)
dist/ (built output userscript)
```

**Key principle:** Features shouldn't reach into each other's internals. They talk via small shared APIs (e.g., `ui.log()`, `state.setBusy()`, `calendar.getVisibleDateISOs()`).

---

## 2) Choose your build tool (keep it simple)

Pick one that bundles ESM modules into a single file with a watcher.

### Good "low drama" choices:

- **Vite** (fast dev loop, easy build)
- **esbuild** (very minimal, great for scripts)
- **Rollup** (classic bundler, very predictable)

You don't need anything fancy — the main requirement is:

- Bundle to a single JS file
- Preserve/emit a userscript header block at the top
- Support a "watch" mode

---

## 3) Make the userscript header a single source of truth

Keep a `src/userscript.header.js` (or similar) that contains only the `// ==UserScript==` block.

Build step concatenates:
1. Header
2. Bundled JS

This prevents the "my metadata drifted" problem.

Also: keep your `@match` exactly as you want:
```
https://my.babbel.com/en/live-teachers/calendar
```

---

## 4) Break the script into modules in the lowest-risk order

Don't refactor everything at once. Do it in slices so the script remains working after each step.

### Suggested order:

1. **Utilities:** `sleep`, `waitFor`, `qs`, `qsa`, `log`, `setBusy`
2. **DOM calendar helpers:** popup detection, clicking helpers, hour/day rects
3. **Template model + persistence:** `templateStore` module (Set + load/save)
4. **UI injection:** header controls + drawer rendering
5. **Add flow:** paste template → add slots → submit
6. **Delete flow:** checkbox injection → key resolution → delete loop
7. **SPA re-render watchdog:** MutationObserver + reinject logic

After each extraction, run on Babbel and verify core actions still work.

---

## 5) Put a "state machine" in the middle

Right now a lot of issues come from feature interactions (busy mode, delete mode, popups, event capture).

Create a tiny shared state module with:

- `busy` boolean
- `mode`: `"normal"` | `"delete-select"` | `"editing-template"` (or similar)
- `setMode()`, `setBusy()`
- A single "cleanup" function that all mode switches call (remove checkboxes, close drawer, etc.)

This will prevent the "select delete broke paste template" type bugs.

---

## 6) Solve your biggest fragility: selectors & click interception

Make a `selectors.js` / `calendarDom.js` module where all site selectors live.

### Rules:

- Every selector goes there, nowhere else.
- Wrap each in a function like `getPopupRoot()`, `getDeleteButton()`.
- Log when you fail to find something so you know what broke after Babbel updates.

This will pay off massively.

---

## 7) Dev workflow: reduce the "paste into TM" pain

You have two good options:

### Option 1 (simple):
Build output in `dist/` and paste when needed. OK if you don't change code every 2 minutes.

### Option 2 (best dev loop):
Tampermonkey loads from a local URL

- Serve `dist/` with a tiny local server
- Set userscript `@updateURL` / `@downloadURL` to that local address
- Now: edits → rebuild → refresh page → done (almost no copy/paste)

Even if you don't do auto-update, having the output file always in one place is already a win.

---

## 8) Add "diagnostics hooks" early

You already do `window.__bbcal = { ... }` — keep that, but make it intentional.

Add:

```javascript
__bbcal.debug = { selectors, lastPopupInfo, mode, busy }
__bbcal.actions = { addSelected, enterDeleteMode, exitDeleteMode, deleteByKeySet }
```

This makes troubleshooting way faster when Babbel changes DOM behavior.

---

## 9) Make "delete select" robust after refactor

When you revisit it, aim for this architecture:

- Checkbox overlay UI should never trigger calendar click handlers
- Deletion should use your computed keys, not rely on the checkbox DOM nodes remaining stable
- If the calendar re-renders while in delete mode: automatically reinject overlays and preserve selected keys

(You don't need to implement all of that now — just make sure your module boundaries allow it.)

---

## 10) Keep the door open for sync later

Design the template storage module so the persistence layer is swappable:

- **Today:** `localStorage`
- **Later (extension):** `chrome.storage.sync`

If you keep the template API like:

```javascript
loadTemplate()
saveTemplate(set)
subscribe(onChange)
```

…then migrating later is mostly replacing one module.

---

## Minimal milestone plan (fast + safe)

### Milestone 1 (1 session):
- Repo + bundler + output file works in Tampermonkey
- No refactor yet, just "build a single file"

### Milestone 2:
- Split utilities + selectors + template store

### Milestone 3:
- Split UI + add flow

### Milestone 4:
- Split delete flow + state module

**At each milestone the script still functions end-to-end.**
