# Screen play mode

## Problem Statement

A selected Screen took every click as the running app's own. Selecting a Screen to move it, or clicking it to look closer, changed the app's state: a tab switched, an element got selected, a dialog opened. Nothing recorded that change, so the Screen's picture showed one state while the next live load showed another. The person saw a Screen change by itself when they selected or left it.

Three more causes made a Screen drift from the state the person left it in:

1. The engine counted files the app writes at runtime in its own worktree (Unframed run as an app writes `.unframed/engine/preferences.json`) as code changes. Each one re-rendered the Screen's default state headlessly and replaced the picture of the state the person left, and the render ran the app, which wrote the file again: a loop every few seconds.
2. Headless renders followed the computer's appearance while the app window showed its own, so a Screen rendered dark when it ran light, and pictures were reused across appearances because their signature left it out.
3. A page copy drops nested frames, so an app that shows another page in a frame (a page editor's preview) came back with a blank panel.

## Solution

**Screens are layouts by default, prototypes on request.** A selected Screen keeps showing its picture, so selecting it never changes what the person sees; the live app loads hidden behind it, ready for play or design. The canvas keeps the clicks: select, move, resize, double-click to design. To use the app, the person plays the Screen.

- **Play**: Enter with one Screen selected, the red Play button at the Screen's top right, or Play on its toolbar. The live app shows and takes input, and a bar along the Screen's top edge holds Back, Forward, Reload, the route and Stop; the floating toolbar steps aside.
- **The picture follows the person, not the reload.** A frame's picture is recaptured only after it played, after a code change in its Instance, or when it has no picture yet. A fresh load that comes back in another state (shared server state, in-memory state) never replaces it on its own.
- **Stop playing**: Escape (in the app or on the canvas), the Stop button, selecting anything else, or entering design mode. The Screen stays selected and keeps the state it reached.
- **Design mode** shows the live app and takes input, since its picking and handles run inside the page; it takes input again as soon as the canvas stops moving, and the wheel over the page pans and zooms the canvas. A pick never lands on a component whose box is empty. A double-click inside a playing Screen stays in the app and does not enter design mode.

**Leaving play keeps the state.** When play ends, the frame freezes what it can restore: the URL, local and session storage, mock collections and typed fields. If that differs from when play began, the engine stores it as a frozen state and the Screen's route gains `__unframed_restore=<id>`, so every later load, live or headless, comes back to it. Navigation during play already updates the route. In-memory state that no store holds (a React `useState` toggle) cannot be restored on a fresh load; the picture keeps showing it until the app reloads.

**Pictures stop drifting.** Files under `.unframed` are not code changes, except `.unframed/mocks`. Headless renders use the app's chosen appearance. Nested frames in a copy show a picture of their page, or a neutral placeholder.

## Testing

- Browser seam, `packages/web/test/screenPlay.spec.ts`: a selected Screen ignores a click on its button; Enter plays it, a click works, Escape stops and the Screen stays selected with the state it reached; the toolbar's Play and Stop do the same. Typing into a field during play and pressing Escape writes a restore route, and the field shows the typed value after a reload. Playing without changing anything leaves the route alone.
- Existing Screen specs that click inside a Screen play it first.
