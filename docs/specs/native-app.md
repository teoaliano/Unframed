# Native app for iPhone and iPad

## Problem Statement

Unframed runs on one machine: the Mac app, or the engine on its own on a Linux machine. Away from that machine, the person can't do anything with their work. They can't look at a result, show it to someone, or save it to their phone. They can't tweak a page's dials, check on an agent that is waiting for an OK, or start a new chat with a photo they just took.

Today's iPad access helps only on the home network. Setting it up means installing a certificate profile by hand, it works only with a Mac, and on the iPad pages and motions show only as stills.

## Solution

A native app for iPhone and iPad, built in SwiftUI. It connects to the person's own machine over Tailscale, from anywhere, with no relay. It goes to internal TestFlight testers first.

- **Pairing**: the person pairs a device once by scanning a code the machine shows. From then on the device signs every request with its own key.
- **iPhone**: there's no canvas. It has two tabs.
  - **Project** shows everything in a project: images, videos, text, pages and motions. Each item opens full screen with Dials, Made with and Agent, as its kind allows.
  - **Agent** lists the project's conversations and runs them as the Mac does.
- **iPad**: the full canvas, which is the web app's touch mode in a web view, loaded live from the machine. A native panel shows Parameters or Generate.
- **Linux**: the person installs the engine with one script, and it runs as an always-on service.
- **Flag**: all engine and web changes sit behind the `native-app` feature flag.

## User Stories

### Connecting and pairing

1. As a Mac user, I want an "iPhone and iPad app" section in Settings, so that I can turn on the native app and pair devices in one place.
2. As a Mac user, I want "Pair a device" to show a QR code and a 6-digit code, so that I can pair my phone in seconds.
3. As a Linux user, I want `unframed pair` to show a QR code and a code in my terminal, so that I can pair my first device with no screen on the machine.
4. As a person with a paired iPad, I want to pair more devices from the iPad canvas's Settings, so that a Linux machine never needs a terminal again after the first pairing.
5. As a new user of the app, I want its first screen to offer "Scan code", so that pairing is one step.
6. As a person whose camera isn't handy, I want "Type it in" (the machine's name and the code), so that I can still pair.
7. As a person who mistypes the code, I want it to lock after 5 wrong tries and expire after 5 minutes, so that nobody can guess their way in.
8. As a person without Tailscale on the machine, I want Settings to say so in one line with a link instead of a pair button, so that I know what to fix.
9. As a person pairing, I want the app to check the engine's API level first, so that I learn about a needed update before entering a code.
10. As a person whose engine is too old, I want the app to name the fix (update the Mac app, or run `unframed update`), so that I know exactly what to do.
11. As a person with several devices, I want one "Paired devices" list with each device's name, kind and when it was last seen, so that I know what can reach my machine.
12. As a person who lost a phone, I want to remove it from any paired device, from Mac Settings, or with `unframed devices`, so that it's cut off at once, even in the middle of a chat.
13. As a person handing a device on, I want "Unpair this device", so that it forgets the machine.
14. As a person, I want pairings never to expire, so that the app keeps working until I remove it.
15. As a person switching machines, I want to unpair and pair with the other one, so that the app follows me (one machine at a time in v1).
16. As a person who uses iPad access in Safari at home, I want it to keep working as it does today, so that the native app takes nothing away.

### Offline

17. As a person whose machine is asleep or whose Tailscale is off, I want a message that names the machine and both likely causes, so that I can fix it without guessing.
18. As a person offline, I want to see what was loaded last with a banner saying when it was loaded and "Try again", so that I can still find and share a result.
19. As a person offline, I want pages and motions greyed out and Save to Photos disabled, so that I'm not offered things that need the machine.
20. As a person offline, I want to read conversations but not send, attach or answer, so that nothing I type is lost.
21. As a person who has never loaded anything, I want each tab to show "Can't reach <machine>", what to check, and "Try again".

### iPhone: Project tab

22. As an iPhone user, I want the app to reopen the last project I used, so that I'm one tap from my work.
23. As an iPhone user, I want to tap the title to switch projects, so that I don't need a separate project list screen.
24. As an iPhone user, I want every item in one grid or list, newest first and grouped by day, so that I can browse a project the way I made it.
25. As an iPhone user, I want filters for All, Images, Videos, Text, Pages and Motions that scroll sideways, so that I can narrow a busy project.
26. As an iPhone user, I want the list to update live when a new result lands on the machine, with pull to refresh as a fallback, so that I see new work as it happens.
27. As an iPhone user, I want an item to open full screen with Share top right, so that I can send it anywhere.
28. As an iPhone user, I want Save to Photos on images and videos, so that results end up in my camera roll.
29. As an iPhone user, I want Copy on text results, so that I can paste them elsewhere.
30. As an iPhone user, I want Made with on a generated result (prompt, model, what it was made from, cost, when, Copy prompt), so that I can remember how I made it.
31. As an iPhone user, I want Made with on a page or motion to show the conversation that made it and its last change, with a way to open that conversation, so that I can carry on.
32. As an iPhone user, I want a page or motion to run live full screen, so that I see the real thing, not a still.
33. As an iPhone user, I want play and a scrub bar on motions, so that I can watch them.
34. As an iPhone user, I want Dials in a half-height sheet that update the preview as I drag and save straight away, so that tweaking feels like the canvas.
35. As an iPhone user, I want Reset in the Dials sheet, so that I can undo an experiment.
36. As a person with the canvas open on the Mac, I want a dial changed on the phone to update there live, so that both stay in step.

### iPhone: Agent tab

37. As an iPhone user, I want every conversation in the project, newest first, including ones not tied to an item, so that nothing is hidden.
38. As an iPhone user, I want a badge counting conversations waiting for my OK, so that I notice when an agent is blocked.
39. As an iPhone user, I want an item's Agent button to show its conversations, and to start a new one with the item attached, so that I can ask about exactly that thing.
40. As an iPhone user, I want an item chip in a conversation that leads back to the item.
41. As an iPhone user, I want the same new-chat choices and defaults as the Mac (provider, model, effort, permission mode, and Build or Plan when Plan mode is on), so that the phone behaves like the Mac.
42. As an iPhone user, I want every prompt kind with the Mac's buttons (Decline, Approve, "Always allow this session", Cancel; options and a free answer for questions; Implement, Implement in a new chat or Refine for a ready plan), so that I can unblock any agent.
43. As an iPhone user, I want replies to stream in with the work log folded into one line I can open, so that I can follow a turn.
44. As an iPhone user, I want Stop, and to steer a running turn by sending, so that I keep control.
45. As an iPhone user, I want to attach photos, converted to JPEG and shrunk when large, which go to the agent and never onto the board, so that I can show the agent something.
46. As an iPhone user with no signed-in provider on the machine, I want the composer to say "Sign in to Claude or Codex on your Mac", so that I know why I can't send.
47. As an iPhone user, I want an open chat to resume from where it left off after a reconnect, and a running turn to keep going on the machine when I disconnect.

### iPad

48. As an iPad user, I want the full canvas in the app, loaded live from my machine, so that I can work with the real board anywhere.
49. As an iPad user, I want Parameters and Generate in the selection toolbar to open one native panel (a right column when wide, a bottom sheet when narrow), so that controls feel at home on iPad.
50. As an iPad user, I want native dial controls that update the page live, plus the box that asks the agent to add or apply a parameter, so that I can tune pages by touch.
51. As an iPad user, I want "Sent" and "Open chat" after asking the agent, so that I can follow up.
52. As an iPad user, I want the whole Generate tray native (medium, instruction, model and voice pickers, setting chips, final prompt, cost and warning lines, Generate), so that generating is one tap, as on the web.
53. As an iPad user, I want Parameters to follow when I select another page or motion and to close otherwise, so that the column always matches my selection.
54. As an iPad user, I want Generate to follow the selection and close when nothing is selected.
55. As an iPad user, I want the panel to close with ✕, a swipe down, the same toolbar button, or a tap on empty canvas, so that dismissing is natural.
56. As an iPad user, I want the toolbar button to show as pressed while its panel is open.
57. As an iPad user, I want opening the agent chat or a page's code editor to close the panel, so that they never fight for space.
58. As an iPad user in full screen, I want the column to narrow the canvas rather than cover it; in Split View, I want the canvas to pan the selection above the sheet.
59. As an iPad user, I want live pages and motions instead of stills, so that the iPad is a real canvas.
60. As an iPad user, I want the "Made with tldraw" watermark to stay visible and open in Safari when tapped.
61. As an iPad user on an older canvas build, I want the web panels to show when the app and canvas don't share a bridge version, so that nothing breaks.

### Linux engine

62. As a Linux user, I want a one-line install script that checks for Node 24, downloads the engine and sets up a service that starts at boot as my own user, so that it's always on.
63. As a Linux user, I want `unframed setup` to ask for my OpenRouter key and check that Claude and Codex are installed and signed in, so that I know what's missing.
64. As a Linux user, I want `unframed setup` to print the one command that lets the engine use `tailscale serve` when that permission is missing.
65. As a Linux user, I want `unframed status` to show the version, address, sign-in state, paired devices and whether a newer version exists.
66. As a Linux user, I want `unframed update` to update the engine when I choose.
67. As a Linux user, I want the iPad's Settings to hide Reveal, the folder picker and "Sign in with OpenRouter", so that I only see what works on my machine.
68. As a Linux user without Chrome, I want the installer to fetch Chrome's headless build, so that previews, stills and motion renders work.

### Safety and release

69. As a person, I want the engine to refuse to serve these ports if Tailscale Funnel exposes them to the internet.
70. As a person, I want native devices refused the Mac-only actions (Reveal, folder picker, OpenRouter sign-in, agent tool paths), so that a device can't change my machine's setup.
71. As an internal tester, I want new builds through TestFlight, so that I can install them without Xcode.
72. As a person not using the app, I want nothing to change while `native-app` is off.

## Implementation Decisions

### Shape

- **Two halves:**
  - The app lives in `apps/ios`: a SwiftUI app target over a Swift package.
  - The package holds the working parts: engine connection, pairing and Keychain, items, chat, dials, the offline store, and the native half of the iPad panel messages. SwiftUI views and the web view sit on top.
- **Where things live:** signing and distribution live in the private shell repo.
- **The flag:** everything on the engine and web side sits behind `native-app`. Off means:
  - the Settings section is hidden;
  - the native and device-preview ports refuse every connection;
  - the Linux service and the canvas's native panel path stay inert;
  - the iPad canvas shows the web panels.

### Reach and HTTPS

- **Tailscale only, at home and away.** The device and the machine share one tailnet, the Tailscale app is connected on the device, and the app uses no Tailscale code of its own.
- **HTTPS:**
  - The engine runs `tailscale serve` itself for two HTTPS mappings on the machine's MagicDNS name: the device app listener and the device preview listener. Tailscale issues and renews the certificates.
  - The engine reads the machine's Tailscale name and status from `tailscale status`. This replaces the `.local` name and the macOS-only refusal for native devices.
- **Sockets:** WebSockets go over HTTP/1.1 through serve.
- **Offline detection:** the app probes the handshake with a short timeout and probes again when the network path changes. It never reads another app's VPN state.

### Pairing and the device key

- **Codes:** a pairing code is 6 digits, lasts 5 minutes, locks after 5 misses, and only one is live at a time. The QR code holds only the machine name and the code.
- **Keys:** pairing returns a random per-device key, which the app stores in the iOS Keychain. The engine stores only its SHA-256, with the device's name, kind (iPhone or iPad) and when it was last seen.
- **One device list** serves the Mac Settings section, the iPad canvas Settings, `unframed devices` and `unframed pair`. It is separate from the Safari iPad access list, which doesn't change. Removing a device closes its open sockets at once. Pairings never expire.
- **What every request must carry, on both device ports:**
  - The device key. Behind serve every request arrives from loopback, so the address proves nothing.
  - A Host of exactly the machine's Tailscale name.
  - From the iPad page, the origin `unframed://app.unframed.design`.
- **How the key travels:**
  - Native requests send the key in a header.
  - The native shell injects the key into the iPad page. Cookies are not used, because WKWebView blocks them cross-site.
  - The page sends the key on the RPC socket as a WebSocket subprotocol value.
- **Files and previews:** images, files and preview frames can't carry headers. The engine hands device sessions file and preview URLs that carry a short-lived signed token derived from the device's pairing.
- **Funnel:** the engine refuses to serve the device ports while Tailscale Funnel exposes them.
- **Refusals:** native devices get today's Mac-only refusals: Reveal, the folder picker, OpenRouter sign-in, and changing the Claude path, Codex path or Claude config folder. Pairing and removing devices are allowed.
- **One machine at a time:** the app keeps one paired machine in v1, stored as a list so that several can come later.

### The native subset of the engine RPC

- **Transport:** the app speaks the web client's Effect RPC, as JSON over the engine WebSocket, implementing its wire messages (request, chunk, exit, ack, ping and pong).
- **Allowed calls:** a device key may call only the named native subset from Swift. The iPad web view uses the web app's calls with the Mac-only refusals.
- **The subset is a public interface,** treated like the desktop hosting contract. It has an integer native API level.
- **Handshake:** `server.health` gains the native API level, the machine's name and its kind (`mac` or `linux`). The app calls it first and on every reconnect. The offline message and the update message read from it.
- **New calls:**
  - **`native.items`** is a stream. It sends a project's full item list and sends it again whenever the project changes. Each item has an id, kind (image, video, text, page, motion), title, creation time, a file or preview URL, a link to the latest still the engine rendered for a page or motion (shown as its thumbnail), saved dial values for pages and motions, and the conversations linked to it. A new still sends the list again. The engine serves it from the canvas rooms, so the iPhone never joins canvas sync and never sees shapes.
  - **`native.setDials`** saves dial values on a page or motion, so an open canvas updates live.
  - **`native.applyDialsText`** returns the desktop's Apply instruction for a page or motion's saved dials. The iPhone's Apply sends it to the item's idle chat, or to a new chat tagged with the item, so the agent makes those values the new defaults.
  - **`native.pairStart`, `native.devices` and `native.revoke`** pair, list and remove devices. They are callable from the Mac web app, the iPad canvas, the CLI and the iPhone.
- **Existing calls in the subset:** `server.health`, `projects.list`, `recipe.read` (Made with), `providers.getStatuses`, `orchestration.dispatchCommand`, `orchestration.subscribeShell`, `orchestration.subscribeThread`, and `attachments.createUploadUrl`. No new calls for chat.

### Live previews on devices

- **The device preview listener:** it runs on the same hostname as the device app listener, on its own port, so its origin stays separate.
  - It serves read-only GET and HEAD for the same routes as the loopback preview port, and checks the device's signed URL token on every request.
  - Preview pages keep `connect-src 'none'`.
  - It runs only while device access runs and `native-app` is on.
- **Allowed parents:** each device preview port names its exact parents in `frame-ancestors` and the bridges' parent check, worked out at run time and never a wildcard. The device preview port allows the machine's address, which serves the iPhone host page, and the device app origin, which loads the iPad canvas. A phone reaches live previews through the native app, so `pnpm dev:share` does not serve them.
- **iPhone host page:** the device app listener serves a small host page that frames a preview full screen. It relays the existing `unframed:dials:hello` and `unframed:dials:set` messages to Swift through a web view message handler. The dial schema comes from the running page. When the page opens, its saved values replace the ones it announces, and every change is saved with `native.setDials`.
- **Safari access:** with the flag on, the Safari Home Screen iPad access also gets live previews. Its listener opens a second HTTPS port on the same local name and certificate, serves previews there read-only behind signed links, and allows only the iPad canvas origin as a parent.

### iPad canvas and the native panel

- **Loading:** the iPad loads the web app's touch mode at `unframed://app.unframed.design` through the app's URL scheme handler. The handler fetches the bundle live from the engine with the device key. The page's hostname matches the existing tldraw key's `*.unframed.design` entry. The engine accepts this origin for the RPC socket and device requests.
- **Watermark:** it stays visible, native chrome never covers it, and its link opens in Safari.
- **One native panel:** an iOS inspector that is a right column when wide and a bottom sheet when narrow. It shows either Parameters (dials and the agent box) or the whole Generate tray, and opening one replaces the other.
- **The canvas owns all state:**
  - It owns dial values and saving, the tray's values, last-used settings, model lists, agent messages and paid runs.
  - The panel is a remote control: the canvas says what to show, and the panel sends back edits, "send to agent" and "Generate pressed".
  - If the target goes away, the canvas says so and the panel closes.
  - Messages stay on the iPad: a message handler one way, injected calls the other. The engine isn't involved.
- **The bridge contract:**
  - Before load, the native app injects a marker: native app, plus a bridge version number of its own, separate from the API level.
  - The canvas hides its web Parameters panel and Generate tray only when the marker is present, it knows that version, and `native-app` is on. Otherwise the web panels show.
  - One message set covers dials, the agent box and Generate. It is a public interface.
- **Opening rules:**
  - Only the web toolbar's Parameters toggle and Generate open the panel.
  - Parameters switches to another selected page or motion and closes otherwise. Generate follows the selection and closes when it's empty.
  - Opening the agent chat or a page's code editor closes the panel, and it doesn't reopen on its own.
  - It closes with ✕, a swipe down, the same toolbar button, or a tap on empty canvas, and each of these tells the canvas.
  - The toolbar button shows as pressed while its panel is open.
  - In full screen the column narrows the web view, and the web's layout rules read the narrower width. In Split View the sheet pans the selection clear.

### iPhone screens

- **Structure:** a tab bar with Project and Agent. The app opens on the last project, and tapping the title switches projects.
- **Project tab:** a grid or list toggle, newest first and grouped by day, with filter chips that scroll sideways.
- **Item view:** full screen, with Share top right. The buttons depend on the kind:
  - page and motion: Dials, Made with, Agent, plus play and scrub for motions;
  - image and video: Made with, Agent, Save to Photos;
  - text: Made with, Agent, Copy.
- **Dials:** a half-height sheet with live saves and Reset, and no Save button.
- **Agent tab:** conversations newest first, a badge for those waiting on the person, and a full-screen conversation view.
- **Linking:** a chat started from an item is linked to it, and the item goes as context on the first message.
- **Managing chats:** list, open and start only. Rename, delete, Clear all and unlink stay on the Mac.
- **Offline store:** it keeps the last item lists, thumbnails, text and conversations.
  - Offline, the app shows them read-only with a banner and "Try again".
  - Save to Photos is disabled, because only the preview may be stored.
  - Pages and motions are greyed out, and an open page closes when the machine drops.
- **Offline wording:** "Can't reach <machine>. Check that Unframed is open on it (on Linux: that it's on) and that Tailscale is on here." Below it is "Try again".
- **Styling:** plain iOS. The visual design is settled during the build.

### Engine on Linux

- **Install:** a one-line install script.
  - It checks for Node 24 and downloads the `engine-v…-dist` tag archive, never a GitHub Release.
  - It installs an `unframed` command and a systemd user service that runs as the person's own user, with linger enabled.
  - It uses an installed Chrome or Chromium, or downloads Chrome's headless build into the folder the engine already searches.
  - It supports systemd Linux on x64 and arm64.
- **Folders:** data goes in `~/.local/share/unframed` and outputs in `~/Pictures/Unframed`, both changeable in `.env`.
- **Commands:**
  - `unframed setup` stores the OpenRouter key, checks Claude and Codex, and prints the `tailscale` operator command if it's needed.
  - `unframed pair` and `unframed devices` handle pairing and the device list.
  - `unframed status` shows the version, address, sign-in state, paired devices and whether an update exists.
  - `unframed update` updates by hand.
- **Logs** go to the system journal.
- **No desktop:** the engine reports that it has no desktop, and the web app hides Reveal, the folder picker and "Sign in with OpenRouter" (paste the key instead).
- **The flag:** the service turns `native-app` on while the flag exists.

### Release

- **Builds:** an `ios-v<semver>` tag in the private shell repo archives `apps/ios` at a given commit on the Mac runner, with the team's distribution signing. It uploads to TestFlight with an App Store Connect API key, and build numbers come from the run number.
- **Testers:** builds go to internal testers on the team only, so there is no Beta App Review.
- **Signing:** nothing about signing enters this repo.

## Testing Decisions

- **What a good test is:** it drives a module through its interface and checks what a caller sees: answers, refusals, streamed updates, messages sent. It never checks internal state or how a result was reached.
- **Five seams.** CLAUDE.md changes from four test seams to five.
- **Native seam (new):**
  - `swift test` on the `apps/ios` Swift package, against a real engine started by a script with a test data folder. It mirrors the engine seam.
  - It covers the handshake, pairing and the Keychain-held key, `native.items` streaming, `native.setDials`, chat through the orchestration calls, uploads, reconnect and resume, the offline store, and the native half of the panel messages.
  - There are no simulator UI tests in v1. SwiftUI views and the iPad web view are not tested by machine.
  - CI runs it on the existing macOS runner for pull requests that touch `apps/ios`, `packages/contracts` or `packages/engine`.
- **Engine seam:**
  - the native calls, and a pinned test of the native subset's names, messages and Effect wire format;
  - the API level in `server.health`;
  - pairing codes (expiry, lockout);
  - device keys (accepted, removed, wrong Host, wrong origin, missing key);
  - the `unframed://app.unframed.design` origin, allowed and refused;
  - signed file and preview URLs;
  - the device preview listener (read-only, token checked);
  - Funnel refusal;
  - Mac-only refusals for native devices;
  - everything off with `native-app` off, next to the existing cases in the feature flag tests.
  - It already runs on Linux in CI, which covers the Linux engine. Prior art: the existing iPad access engine tests and the feature flag tests.
- **Browser seam:**
  - the panel message set and its bridge version;
  - web panels hidden when the marker is present and known, and shown otherwise;
  - the opening and closing rules;
  - the device Settings section;
  - the hidden Mac-only items on a machine with no desktop;
  - the off state in the feature flag spec.
  - The custom scheme origin is checked in the engine seam, because Playwright can't load it. Prior art: the iPad touch mode specs.
- **Domain seam:** a licence guard that `app.unframed.design` matches the key's `*.unframed.design` host rule, using host rules only and never the real key. Also the pure parts of pairing: code rules and key fingerprints.
- **Shared examples:** shared JSON example files, written from the TypeScript contracts, are read by both the browser seam and the Swift tests, so drift on either side fails a test.
- **By hand:** a checklist file in `apps/ios`, run on a real iPhone and iPad before each TestFlight build. Pair, open a project, change a dial, chat with a photo, answer a prompt, go offline and back, and on iPad open the panel and generate.

## Tasks

1. Add the `native-app` flag with its refusal line, and an off state where the device ports refuse everything. Seam: engine.
2. Add the native API level, machine name and kind to `server.health`, and pin it. Seam: engine.
3. Read the machine's Tailscale name and status, and report "Tailscale missing or signed out". Seam: engine (with a fake `tailscale` command).
4. Start the device app listener behind `tailscale serve`, and refuse when Funnel exposes it. Seam: engine.
5. Issue a pairing code with its expiry and lockout, and exchange it for a device key, stored as a fingerprint. Seam: domain for the code rules, engine for `native.pairStart` and the exchange.
6. Require a paired key and the exact Host on every device request, and refuse a missing or wrong one. Seam: engine.
7. Accept the RPC socket with the key as a subprotocol from the origin `unframed://app.unframed.design`, and refuse other origins. Seam: engine.
8. List and remove devices with `native.devices` and `native.revoke`, closing a removed device's sockets at once. Seam: engine.
9. Allow only the native subset from a device key, with the Mac-only refusals, and pin the subset's names and wire format. Seam: engine.
10. Hand device sessions signed file URLs, and serve files only with a valid token. Seam: engine.
11. Stream `native.items` for a project and send it again when the project changes. Seam: engine.
12. Save dial values with `native.setDials`, so an open canvas session sees the change. Seam: engine.
13. Run the device preview listener (read-only, token checked) and add the one extra exact parent origin to `frame-ancestors` and the bridges. Seam: engine for the listener and policy, browser for the bridges' parent check.
14. Serve the iPhone host page that frames a preview and relays the dials messages. Seam: engine for serving it, browser for the relay.
15. Add the "iPhone and iPad app" Settings section: switch, "Pair a device" with QR and code, device list, and the Tailscale-missing line. Seam: browser.
16. Hide Reveal, the folder picker and OpenRouter sign-in when the engine reports no desktop. Seam: browser.
17. Hide the web panels behind the injected marker and bridge version, and fall back without it. Seam: browser.
18. Send and receive the panel message set for Parameters (dials, the agent box, "Sent" and "Open chat"). Seam: browser, with shared JSON examples.
19. Send and receive the panel message set for Generate (tray contents, pickers, final prompt, cost, "Generate pressed"). Seam: browser, with shared JSON examples.
20. Apply the opening rules: toolbar buttons only, follow the selection, close on chat or code editor, the four ways to close, the pressed state, and the narrower width. Seam: browser.
21. Add a licence guard that `app.unframed.design` matches the key's host rule. Seam: domain.
22. Create the `apps/ios` Swift package, the CI job, and the script that starts a test engine. Change CLAUDE.md to five seams. Seam: native.
23. Implement the Effect RPC wire messages in Swift and call `server.health`, refusing an engine whose API level is too old. Seam: native.
24. Pair with a code and keep the device key in the Keychain; unpair. Seam: native.
25. Detect "can't reach the machine" by probing the handshake, and classify errors into the offline state. Seam: native.
26. Read `projects.list` and follow `native.items` into a project model with filters and day groups. Seam: native.
27. Store the last item lists, thumbnails, text and conversations, and serve them read-only offline. Seam: native.
28. Read Made with through `recipe.read`. Seam: native.
29. Save dials through `native.setDials` from values the host page relays. Seam: native, with shared JSON examples.
30. List, open and start conversations, with item links and the new-chat choices and defaults. Seam: native.
31. Stream a turn, answer every prompt kind, Stop, steer, and resume after a reconnect. Seam: native.
32. Attach photos: convert HEIC to JPEG, shrink anything over 10 MB, and upload through `attachments.createUploadUrl`. Seam: native.
33. Handle the native half of the panel messages: decode what the canvas sends, encode edits and actions. Seam: native, with shared JSON examples.
34. Build the iPhone screens on the package: the Project and Agent tabs, item view, Dials sheet, Made with, offline banner and pairing screen. Seam: hand checklist.
35. Build the iPad shell: the scheme handler loading the canvas with the device key, key and marker injection, the inspector panel, and the watermark link opening in Safari. Seam: hand checklist.
36. Write the Linux install script, the systemd user service, and `unframed setup`, `pair`, `devices`, `status` and `update`. Seam: engine for the CLI's engine calls; the script by hand on Ubuntu.
37. Write the hand checklist file in `apps/ios`.
38. Add the TestFlight workflow in the private shell repo. This is outside this repo.

## Out of Scope

These are also tracked in the GitHub issue "Native app: deferred past the first version" (#391).

- Connecting on the home network without Tailscale, and the certificate profile that needs.
- Several saved machines in the app.
- App Store release and external TestFlight testers. Both need a demo mode that works with no machine and no Tailscale.
- A relay server for reach without Tailscale.
- Generate and Inbox on the iPhone.
- Push notifications when a chat waits on the person.
- Automatic engine updates on Linux.
- A laptop browser opening the canvas from a Linux engine.
- Embedding Tailscale in the app.
- Renaming, deleting or clearing chats from the phone.

## Further Notes

- The native subset, its API level, the panel message set and its bridge version are public interfaces. A change to any of them needs a test change and a version bump, as with the desktop hosting contract.
- The tldraw key already covers `unframed://app.unframed.design`. This was tested in WKWebView with the real key. The first device build confirms it on iOS.
- Each Tailscale certificate publishes the machine's name in public Certificate Transparency logs.
- Things the first device run should confirm: the error codes when Tailscale is off, whether WKWebView sockets stay on HTTP/1.1, and whether iOS shows a local network prompt.
- Before any external release, App Review will want an in-app report action for AI content and consent before data goes to third-party AI.
- Research notes behind these decisions live in `docs/native-app/research/`: how iPad access works on `main`, reaching the machine over Tailscale from iOS, TestFlight and App Store review, and running the tldraw canvas in the app under Unframed's licence. They cite `main` as of `e27d63a1` and are not kept up to date.
