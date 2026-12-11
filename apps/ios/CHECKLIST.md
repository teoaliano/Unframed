# Before each TestFlight build

Run this on a real iPhone and a real iPad, both signed in to the same tailnet as the machine. The machine runs an engine built from the commit you are about to ship, with the `native-app` flag on. A Linux install turns it on.

## A local build, without TestFlight

The engine runs on a Linux machine with Tailscale. The Mac only builds the iPhone and iPad app.

1. On the Linux machine, install Node 24, git and Tailscale, sign Tailscale in, and run `sudo tailscale set --operator=$USER` once.
2. Install the engine from the branch: `curl -fsSL https://raw.githubusercontent.com/teoaliano/Unframed/feat/native-app/scripts/linux/install.sh | sh -s -- --ref feat/native-app`. Run the same line again to pick up new commits. Use another branch name in both places to install that branch.
3. Run `unframed setup`, then `unframed status`: the address should be the machine's `ts.net` name.
4. Install Tailscale on the iPhone or iPad and sign it in to the same tailnet.
5. On the Mac, plug the device in, unlock it, tap Trust, turn on Developer Mode in Settings, Privacy & Security, and run `pnpm ios:device`. It builds the app as Unframed Dev, signs it with the team's development certificate, installs it and opens it.
6. On the Linux machine, run `unframed pair` and scan the code with the app.

## Pairing

- [ ] On the machine, open Settings, then iPhone and iPad app. Turn it on. "Pair a device" shows a QR code and a 6-digit code.
- [ ] On the iPhone, the first screen offers Scan code. Scan the code. The app opens the last project.
- [ ] Pair the iPad with Type it in: the machine's name and the code.
- [ ] Type a wrong code five times: the sixth try says the code is locked.
- [ ] The machine's Paired devices list shows both devices with their kind and when they were last seen.

## iPhone: Project tab

- [ ] Tap the title and switch projects.
- [ ] Filters for All, Images, Videos, Text, Pages and Motions scroll sideways and narrow the list. Items are newest first and grouped by day.
- [ ] Generate an image on the machine: it appears on the phone without a refresh.
- [ ] Open an image: Share, Save to Photos and Made with work. Made with shows the prompt, model, sources, cost and when, and Copy prompt copies it.
- [ ] Open a text result: Copy works.
- [ ] Open a page: it runs live. Open Dials: dragging a dial updates the page at once and on the machine's open canvas. Reset puts the dials back.
- [ ] Open a motion: it plays and scrubs.

## iPhone: Agent tab

- [ ] Start a chat from an item's Agent button. The item goes as context, and the chat shows in the item's list.
- [ ] Attach a photo from the library. It reaches the agent and never lands on the board.
- [ ] Ask something that needs an approval (permission mode: approval required). Approve, Decline and "Always allow this session" each work.
- [ ] Ask something that makes the agent ask a question. Pick an option, and also try a free answer.
- [ ] In Plan mode, Implement, Implement in a new chat and Refine each work.
- [ ] Stop a running turn. Send while a turn runs: it steers the turn.
- [ ] The tab badge counts chats waiting for an answer.

## Offline

- [ ] Turn Tailscale off on the phone. Each tab shows what was loaded last, a banner with when, and Try again. The message names the machine.
- [ ] Pages and motions are greyed out, an open page closes, Save to Photos is off, and the composer cannot send.
- [ ] Turn Tailscale back on and tap Try again. An open chat picks up where it left off.

## iPad

- [ ] The full canvas loads from the machine. The "Made with tldraw" watermark is visible and opens in Safari.
- [ ] Select a page and tap Parameters: the native panel opens as a right column in full screen and a bottom sheet in Split View. Dials update the page live.
- [ ] Ask the agent to add a parameter: "Sent" and "Open chat" show.
- [ ] Select another page: the panel follows. Select an image: it closes.
- [ ] Tap Generate: the tray opens in the panel. Change the medium, model and a setting, then Generate. The result lands on the board.
- [ ] The panel closes with ✕, a swipe down, the same toolbar button and a tap on empty canvas. The toolbar button shows as pressed while the panel is open.
- [ ] Opening the agent chat or a page's code editor closes the panel.
- [ ] Pages and motions on the canvas run live, not as stills.

## Removing

- [ ] Remove the iPhone from the machine's list while a chat is open on it: the phone is cut off at once and asks to pair again.
- [ ] On the iPad, Unpair this device: it forgets the machine.

## First device run

- [ ] Note the error the app shows when Tailscale is off, whether the canvas sockets stay on HTTP/1.1, and whether iOS shows a local network prompt.
