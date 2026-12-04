# Kits v2

## Problem Statement

A kit today belongs to one project and doubles as a Library entry, and that mix makes it hard to work with.

- Pasting a brand file (a DESIGN.md or a brand-guidelines document) into a kit's Guidance saves it as text. Its colours, type and spacing never become tokens, so the person types them in by hand. A real case: a Vercel brand file pasted into a project left the kit with 0 tokens and 65 KB of guidance.
- Kits live in the Library beside workflows and saved elements. You make a kit in a project, save it to the Library, then apply it from the Library, and the Design system panel mixes "This project" with "From the library". People do not understand which copy they are editing.
- A project has one kit, so every page in it must share a brand.
- Nothing on the canvas says which kit a page or motion uses, and nothing on a result says which kit it was made with. Paid image and video Generate ignores kits entirely.

## Solution

Kits become app-wide and leave the Library. The Library keeps workflows and saved elements; kits hold styles.

- Kits are managed inside a project, in the Design system section of the left side rail. At normal width it shows the project's default kit, the kits this project uses, and all kits. Clicking a kit, or the expand button, widens the rail over the canvas into the kit manager, which replaces the Kit dialog.
- A project has a default kit for new pages and motions. Each page or motion can use a different kit, linked live: editing a token value restyles every page that uses it, in every project, without an agent.
- Each page and motion shows a kit chip in its title bar and in the editor header. The chip opens a picker to switch kit or mode. A page made with an older version of its kit shows an amber, dismissable note.
- Import reads front-matter DESIGN.md files and token tables. When it finds nothing, it offers "Extract tokens with the agent": a one-off job on the person's connected Claude or Codex that writes a draft kit, with light and dark themes as modes, for the person to save or discard. A DESIGN.md pasted into Guidance goes through Import.
- Generate gets a "Use kit" toggle, off by default. When on, the prompt gets the kit's palette, fonts and a short guidance summary, and the result is stamped with the kit.
- Every page and motion, and every image or video made with Use kit, records the kit name and version it was made with, shown in its info.
- Shipped kits (Stripe, Linear and the rest) are read-only with Duplicate to edit. Existing project kits and Library kits migrate into app-wide kits.
- All of it sits behind the `kits-v2` feature flag.

## User Stories

1. As a designer, I want to paste a DESIGN.md with token front matter into Import, so that its colours, type, radii and spacing become kit tokens at once.
2. As a designer, I want a pasted brand file whose values are written as prose to become tokens, so that I do not retype hex values by hand.
3. As a designer, I want Import to tell me when it found no tokens and offer "Extract tokens with the agent", so that I know why nothing was added and what to do next.
4. As a designer, I want the agent's extraction to land as a draft I review, so that nothing reaches my pages until I approve it.
5. As a designer, I want to see which tokens the draft adds and changes, so that I can judge it before saving.
6. As a designer, I want to Save or Discard the draft in one click, so that reviewing it is quick.
7. As a designer, I want a brand file's light and dark themes to become the kit's modes, so that one kit covers both themes.
8. As a designer, I want my brand file's prose kept as guidance, unshortened, with values replaced by token references, so that the agent follows my exact words and the guidance stays in sync with the tokens.
9. As a designer, I want to Stop an extraction in progress and see its progress, so that a slow or wrong run does not trap me.
10. As a designer, I want a DESIGN.md pasted into Guidance to go through Import, so that pasting in the wrong place still gives me tokens.
11. As a designer, I want Import to say clearly when no agent is connected, so that I know extraction needs Claude or Codex.
12. As a designer, I want kits kept apart from the Library, so that the Library only holds workflows and saved elements.
13. As a designer, I want to open the Design system section of the side rail and see this project's default kit, the kits this project uses and all my kits, so that I understand what is in play.
14. As a designer, I want to expand the rail into a kit manager, so that I can edit tokens and guidance with room to work.
15. As a designer, I want to create a new kit from the rail, so that I can start a brand from scratch.
16. As a designer, I want to import into a new kit or into the selected kit, so that I can grow an existing brand.
17. As a designer, I want to rename and delete kits from the kit manager, so that my list stays tidy.
18. As a designer, I want a warning with page and project counts before I delete a kit that pages use, so that I do not break work by accident.
19. As a designer, I want pages whose kit was deleted to fall back to their project's default kit, so that they still render.
20. As a designer, I want shipped kits shown as read-only with Duplicate to edit, so that app updates can still refresh them.
21. As a designer, I want to export a kit as DTCG, CSS or Tailwind from the kit manager, so that I can take it into code.
22. As a designer, I want to set a project's default kit from the rail, so that new pages and motions start on-brand.
23. As a designer, I want changing the default kit to affect only new pages, so that existing work keeps its look.
24. As a designer, I want a kit chip on every page and motion title bar, so that I can see at a glance which kit it uses.
25. As a designer, I want the same chip in the editor header, so that I know the kit while editing.
26. As a designer, I want to click the chip to switch a page to another kit, to No kit, or to another mode, so that each page can carry its own brand.
27. As a designer, I want switching a page's kit to be one step I can revert, so that trying a kit is safe.
28. As a designer, I want "Edit <kit>" in the chip's picker, so that I can jump to the kit manager from a page.
29. As a designer, I want a page made with an older version of its kit to show that version on an amber chip, so that I know its design predates later guidance or new tokens.
30. As a designer, I want to dismiss that amber note, so that it does not nag once I have seen it.
31. As a designer, I want editing a token value to restyle every page that uses the kit, in every project, without an agent, so that a brand change is one edit.
32. As a designer, I want a kit edited in one window to update open projects in other windows, so that I never see stale styles.
33. As a designer, I want "No kit" shown as a dashed chip, so that unstyled pages are obvious.
34. As a designer, I want the Generate bar to have a Use kit toggle, off by default, so that paid image and video runs stay unchanged unless I ask.
35. As a designer, I want Use kit to take the project default kit, switchable from a chip beside the toggle, so that I control which brand guides the run.
36. As a designer, I want a selected input page's own kit to win over the project default, so that the result matches that page.
37. As a designer, I want Use kit to add the palette for the chosen mode, the font names and a short guidance summary to the prompt, so that images follow the brand.
38. As a designer, I want the estimate to show the extra prompt tokens Use kit adds, so that I know what it costs.
39. As a designer, I want Use kit to work with only palette and fonts when no agent is connected, so that I can still use it.
40. As a designer, I want images and videos made with Use kit to record the kit and version, so that I can tell later what they were made with.
41. As a designer, I want every page and motion to record the kit and version it was last written with, so that I can trace its brand.
42. As a designer, I want a result's info to read "Kit: Vercel v3", so that the record is readable.
43. As a designer, I want a stamp whose kit was deleted to keep the kit's name with "(deleted)", so that the history is not lost.
44. As a designer with existing projects, I want each project's kit to become an app-wide kit and that project's default, so that nothing I made changes look.
45. As a designer with Library kits, I want them to become kits, so that I keep my saved brands.
46. As a designer, I want a project kit that came from a Library kit with the same tokens to reuse that kit, not make a copy, so that I do not get duplicates.
47. As a designer, I want name clashes on migration to get a number, so that no kit overwrites another.
48. As a person using the agent, I want the agent to read the kit of the page it works on, so that it styles with the right tokens.
49. As a person using the agent, I want the agent to see which kits the project uses, so that it can reason about them.
50. As a person using the agent, I want the agent's kit edits to land in a draft I save, so that one project's chat cannot silently restyle every project.
51. As a person using the agent, I want the agent to be able to set which kit a page uses, so that "use the Stripe kit for this page" works.
52. As a user of the production app, I want everything unchanged while the flag is off, so that unfinished work does not reach me.
53. As a developer, I want pages written with the flag on to still render with the flag off, so that turning the flag off is safe.
54. As a developer, I want existing pages to keep their `unframed-tokens.js` tag, so that no page file needs a rewrite to keep working.

## Implementation Decisions

- **Kit store (engine).** App-wide kits are one JSON file each in a `kits` folder in the output folder, beside `presets.json` and the project folders. A kit file holds `{ format: 2, id, name, version, modes, tokens, guidance, guidanceSummary? }`. `version` goes up by one on every save; saving a draft counts as one save. The store owns reading, writing, listing, deleting, duplicating and usage counts (pages per project), and pushes a `kit.changed` event that open projects and windows follow. Shipped kits keep coming from `assets/design-md` with fixed ids; the store lists them, marks them shipped, and refuses to write them.
- **Drafts.** A kit can carry one pending draft (agent extraction or agent `kit_write`). The draft is held by the store beside the kit, survives a reload, and is promoted by Save (one version bump) or dropped by Discard.
- **Project default.** The canvas document records `meta.unframed.defaultKit = { id }`. A new page or motion takes it. Changing it does not touch existing pages.
- **Page kit and stamp.** A page or motion shape records `kit = { id, name, version }`: which kit it uses, and the version current when the page was last written by the agent or the person. Images and videos made with Use kit record the same shape on their media shape. The user-facing stamp reads "Kit: <name> v<version>"; a missing kit reads "<name> (deleted)". The existing content hash (`kitStamp`) stays as the snapshot cache key and is not shown.
- **Tokens script.** The file name and tag stay `unframed-tokens.js` and `<script src="unframed-tokens.js">`. The engine writes into each project folder one script that carries every kit the project uses, keyed by id, plus the default id. A page picks its kit with a `data-kit="<id>"` attribute on that tag; without it, the page gets the project default. Switching a page's kit rewrites only that attribute, as one revertable step. Live frames keep receiving `unframed:tokens:set` (now with the page's kit) and `unframed:tokens:mode`. Renders and snapshots pick the same kit as the tag. A token value change rewrites the script in every open project that uses the kit, and snapshots re-render as they do today.
- **Import (domain).** The DESIGN.md reader keeps its front-matter path and also reads Markdown tables of tokens in the body. An import that yields no tokens returns a result that says so, and the UI offers extraction. Guidance pasted text that looks like a DESIGN.md routes to Import.
- **Extraction job (engine).** A one-off agent job, not a project chat, run on the connected Claude or Codex through the existing agent runtime, with the instruction text kept in `assets/prompts`. It reads the brand file and writes the draft through the same kit operations the table uses. It extracts colours, type styles, spacing, radii, shadows and motion; maps light and dark themes to modes; keeps the guidance as written with values replaced by token references; never shortens it. It reports progress and can be stopped.
- **Guidance summary.** When a kit version is saved and an agent is connected, a one-off job writes a summary of about 60 words and stores it as `guidanceSummary` on that version. No agent: no summary.
- **Use kit (domain + engine).** A pure function turns a kit, a mode and an optional summary into the text appended to a Generate prompt: palette as names and hex values for the mode, font names, then the summary. The estimate counts it. The kit is the selected input page's kit when there is one, otherwise the project default, otherwise the one picked on the chip.
- **Agent tools.** `kit_read` takes an optional `page` ref and answers that page's kit, or the project default, plus the list of kits the project uses. `kit_write` takes an optional `kit` (id or name), defaults to the project default, and always writes to that kit's draft. A new `page_kit` tool sets a page's or motion's kit. The kit prompt text in `assets/prompts/kit-tools.md` and the agent system prompt change to match.
- **Migration.** On first open of a project with the flag on, its project kit becomes an app-wide kit and its default; a project kit whose `from` link points at a Library kit with identical tokens reuses the kit migrated from that Library kit. Library kit presets migrate on first engine start with the flag on. Migration copies and never deletes, so the flag-off path still reads the old data. Name clashes take " 2", " 3".
- **Side rail UI (web).** The Design system section has two widths. Normal: default kit dropdown, "Used in this project" with page counts, "All kits" (yours, then shipped). Expanded, over the canvas: kit list on the left, the kit on the right with name, version, usage, Use as default, Tokens and Guidance tabs, Import, Export, the overflow menu (rename, duplicate, delete) and the draft banner. The Kit dialog, Save to library, Update from library and the Library's kit filter go away under the flag.
- **Kit chip (web).** A new component with its own Figma tokens, on the right of the page and motion title bar and in the editor header. States: kit, older version (amber, with version, dismissable note), no kit (dashed). Clicking opens the picker: your kits, shipped kits, No kit, the mode, Edit <kit>.
- **Generate bar (web).** A Use kit toggle and a kit chip beside it; the estimate line includes the added prompt tokens.
- **Feature flag.** `kits-v2` in `FEATURES`, with its refusal line in `FEATURE_OFF_MESSAGES`. Gates: rail section and manager, chip, picker, Generate toggle, the new RPCs and agent tools, and migration. Off: today's project kit, panel, dialog and Library kits, unchanged. A `data-kit` attribute the old script does not read is ignored.
- **Design tokens.** Every new component (kit chip, picker, expanded rail, draft banner, Use kit toggle) gets its tokens in Figma first and is exported through `variables.tsv`.

## Testing Decisions

- Tests go through the repo's four seams only and test behaviour a caller can see: files written, RPC answers, what the page shows, never private helpers.
- **Domain seam** (Vitest, pure): DESIGN.md front matter and body tables to tokens; the "found nothing" result; the Use kit prompt text for a kit, mode and summary; the stamp text, including a deleted kit. Prior art: the kit tests in the domain test folder for DESIGN.md import, formats and merge.
- **Engine seam** (Vitest against a real engine): the kit store (create, save bumps version, list, delete with usage counts, shipped kits refuse writes, draft save and discard); the tokens script (one script, many kits, `data-kit` selection, rewrite on a value change in every project using the kit); migration (project kit becomes default, Library kits become kits, reuse by identical tokens, copies not moves); agent tools (`kit_read` by page, `kit_write` lands in a draft, `page_kit`); Use kit adds to the prompt and stamps the result; extraction writes a draft through a scripted agent. Prior art: kit store, kit tools, kit folder, kit export and snapshot kit tests in the engine seam.
- **Browser seam** (Playwright against the running app): the rail at both widths; import with tokens and with none, then extraction to a draft, Save and Discard; switching a page's kit from the chip and reverting; the amber older-version chip and its dismissal; deleting a kit in use; Duplicate on a shipped kit; Use kit toggle and its estimate. Prior art: the kit panel, kit dialog, kit DESIGN.md and kit library specs, and the scripted-agent scenarios in `assets`.
- **Flag off**: next to the existing cases in the engine and browser feature flag tests: no Kits rail, no chip, no toggle, new RPCs and tools refused, and a page made with the flag on still renders.

## Tasks

1. Add the `kits-v2` flag with its refusal line, and prove the new kit RPCs are refused while it is off. Seam: engine (feature flags test).
2. Read Markdown token tables in a DESIGN.md body, and return "found nothing" when a file yields no tokens. Seam: domain.
3. Create, list, save (version bump) and read an app-wide kit file. Seam: engine.
4. List shipped kits as read-only and refuse writes to them; duplicate a shipped kit into an editable one. Seam: engine.
5. Hold a draft on a kit, save it as one version, discard it. Seam: engine.
6. Record a project's default kit and give it to a new page. Seam: engine.
7. Write one tokens script per project with every kit it uses, and let a page pick its kit with `data-kit`; a page without it gets the default. Seam: engine.
8. Rewrite the tokens script in every project using a kit when a token value changes, and re-render their snapshots. Seam: engine.
9. Switch a page's kit by rewriting only its `data-kit` attribute, as one revertable step, and record the page's stamp. Seam: engine.
10. Delete a kit with usage counts, and fall back its pages to their project default. Seam: engine.
11. Migrate a project kit into an app-wide kit and make it the default; reuse a migrated Library kit with identical tokens; leave the old data in place. Seam: engine.
12. Migrate Library kit presets into kits, numbering name clashes. Seam: engine.
13. `kit_read` answers a page's kit or the default, plus the project's kits; `kit_write` lands in a draft; `page_kit` sets a page's kit. Seam: engine.
14. Show the Design system rail at normal width: default kit dropdown, kits used here with counts, all kits with shipped marked. Seam: browser.
15. Expand the rail into the kit manager; edit tokens and guidance; rename, duplicate, delete with the usage warning; export. Seam: browser.
16. Import a DESIGN.md with front matter into a new kit and into the selected kit; route a DESIGN.md pasted into Guidance through Import. Seam: browser.
17. Run extraction as a one-off agent job into a draft, show progress and Stop, then Save and Discard from the banner. Seam: engine for the job, browser for the flow with a scripted agent.
18. Write a guidance summary per saved version when an agent is connected. Seam: engine.
19. Show the kit chip on page and motion title bars and in the editor header, switch kit and mode from its picker, and show No kit dashed. Seam: browser.
20. Show the amber chip for a page made with an older kit version, and dismiss its note. Seam: browser.
21. Build the Use kit prompt text from a kit, mode and summary. Seam: domain.
22. Add Use kit to Generate: pick the kit (input page's kit, then default, then chip), append the text, count it in the estimate, stamp the result. Seam: engine for the run, browser for the toggle and estimate.
23. Show "Kit: <name> v<version>" in a result's info, and "(deleted)" for a missing kit. Seam: domain for the text, browser for the display.
24. Follow `kit.changed` in other windows so open projects restyle live. Seam: browser.
25. Hide the rail manager, chip and toggle with the flag off, keep today's kit panel and Library kits, and render a page made with the flag on. Seam: browser and engine feature flag tests.

## Out of Scope

- Kits on images, videos, prompts or groups as shapes: only pages and motions carry a kit. Images and videos only record the kit used by Use kit.
- A Kits tab on the Home page: kits are managed inside a project only.
- An agent action on the amber older-version chip ("Ask the agent to update this page"): the chip only informs.
- Shortening or rewriting a person's guidance.
- Merging a duplicated shipped kit with later updates to its source: the three-way merge stays only on the flag-off path until the flag ships.

## Further Notes

- The decision record lives in the Kits v2 wayfinder map at `.scratch/kits-v2/map.md`, with one resolved ticket per decision and two rough prototypes in `.scratch/kits-v2/prototypes/` (`kits-v2.html` for the chip, picker and Generate bar; `kits-rail.html` for the rail at both widths).
- Shipping the flag means a pull request that removes `kits-v2` from `FEATURES`, every gate on it, the old project-kit fields and panel, the Library kit entries and the three-way merge.
- `unframed-tokens.js` is not part of the desktop shell hosting contract, but exported pages and agent prompts rely on its tag, which is why the name and tag stay.
