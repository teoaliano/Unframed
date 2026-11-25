# TestFlight and App Store review for the native app

Question: what Apple requires to put the SwiftUI iPhone and iPad app in front of TestFlight testers, and what a later App Store release would face. The app has native screens on iPhone, the Mac's web canvas in a `WKWebView` plus native sheets on iPad, and works only when connected to the user's own Mac running Unframed, reached over Tailscale.

Researched 2026-11-25. Sources are Apple's own pages unless marked. The guidelines page shows no "last updated" date, so check it again before submitting.

## Short answer

- **Internal TestFlight needs no review.** Up to 100 people on the team's App Store Connect account, 90-day builds. This is the fastest path for v1 if testers can be added as App Store Connect users.
- **External TestFlight goes through Beta App Review on the first build of each version.** Up to 10,000 testers, invited by email or public link. Reviewers apply the App Review Guidelines, so the "how does a reviewer use an app that needs my Mac" problem shows up here already, not only at App Store time.
- **The biggest review risk is reachability, not the web view.** Guideline 2.1 expects a working back end and demo access. A reviewer has no Mac running Unframed and no Tailscale network. Plan a demo path: a built-in demo mode, a hosted demo engine the reviewer can reach, and a demo video with detailed notes.
- **4.2 (minimum functionality) is a moderate risk on iPad, low on iPhone.** The iPhone app is native. The iPad app wraps a web canvas; native sheets and native screens beyond the canvas help it read as "app-like".
- **Watch 4.2.3(i) and 4.2.7.** The app should not depend on installing another app (Tailscale) to work, and Apple's remote desktop rule asks for LAN connections. Present the app as a client for the user's own Unframed host that works over the local network, with Tailscale as one option.
- **1.2 names "AI content creation apps".** Expect to need report, filter, block and contact mechanisms, or a clear argument that nothing is shared between users.

## TestFlight

### Internal testers

- Up to 100 internal testers: "Designate up to 100 members of your development team who hold the Account Holder, Admin, App Manager, Developer, or Marketing role as beta testers." ([TestFlight](https://developer.apple.com/testflight/))
- Internal testers are "App Store Connect users with access to your content"; a person missing from the list needs their user role changed. ([Add internal testers](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers))
- Apple describes Beta App Review only for external testers; the internal tester pages mention none ([TestFlight overview](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview)).
- "Internal testers can download and test all builds for 90 days." ([Add internal testers](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers))
- Builds uploaded as "TestFlight Internal Only" can only go to internal groups, never to external testing or customers. (same page)
- Managed Apple Accounts in reserved domains can't test builds. (same page)
- Testers can use "up to 30 devices". ([TestFlight](https://developer.apple.com/testflight/))

Consequence: every internal tester must be a user on the developer account with one of those roles, which gives them App Store Connect access. That may not suit people outside the team.

### External testers

- "You can invite up to 10,000 external testers per app." ([Invite external testers](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers))
- Beta App Review: "The first build you submit requires a full review, but later builds for the same version might not." Only one build per version can be in review at a time, and at most six builds can go to TestFlight review in 24 hours. (same page)
- "Your builds are automatically sent for review once they're added to a group." ([TestFlight](https://developer.apple.com/testflight/))
- The review checks that the build "follows the App Review Guidelines". ([TestFlight overview](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview))
- Build expiry: "You can test a build for up to 90 days." (same page)
- Required test information: a Beta App Description ("This field is required") and a Feedback Email ([Provide test information](https://developer.apple.com/help/app-store-connect/test-a-beta-version/provide-test-information)); the overview also asks for "an explanation of features to test". Beta App Review also takes contact details and sign-in information; the help pages I read did not detail those fields.
- Public link: "Open to Anyone" or "Filter by Criteria" (device, OS), an optional tester cap from 1 to 10,000, joiners show as anonymous, and "anyone can share this link". ([Invite external testers](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers))

Consequence: a TestFlight-only v1 does not escape review once it uses external testers. The reviewer must be able to get through the app, so the demo path below is needed for external TestFlight as well.

## App Store review: the rules that apply

### 2.1 App Completeness: reachability is the main risk

> include demo account info (and turn on your back-end service!) if your app includes a login. If you are unable to provide a demo account due to legal or security obligations, you may include a built-in demo mode in lieu of a demo account with prior approval by Apple. Ensure the demo mode exhibits your app's full features and functionality.

([Guideline 2.1(a)](https://developer.apple.com/app-store/review/guidelines/#app-completeness))

The App Review page adds: "If features require an environment that is hard to replicate or require specific hardware, be prepared to provide a demo video or the hardware." and "If your app requires specific settings, user account information, or special instructions, include these details in the App Review Information section." ([App Review](https://developer.apple.com/distribute/app-review/))

App Review Information holds a contact (name, email, phone), Notes ("Include information that may be needed to test your app, such as app-specific settings and test registration or account details", up to 4000 bytes), a sign-in username and password ("The demo account ... must not expire"), and attachments. ([App Store version information reference](https://developer.apple.com/help/app-store-connect/reference/app-review-information), [App Review](https://developer.apple.com/distribute/app-review/))

2.3.1(a) also requires new features to be "described with specificity in the Notes for Review section" ([guidelines](https://developer.apple.com/app-store/review/guidelines/#accurate-metadata)).

Precedent (developer forums, not policy): apps that talk only to a user-hosted server on the local network get 2.1 "Information Needed" rejections asking for access so the features can be reviewed. A Pi-hole client got this in February 2026 and Apple's only reply was the generic one (reply in App Store Connect, request a call, or appeal) ([thread 815919](https://developer.apple.com/forums/thread/815919)). A developer whose Mac app feature is only visible through a companion iOS app notes the two records are reviewed separately and got no answer ([thread 841526](https://developer.apple.com/forums/thread/841526)). Other threads describe reviewers retesting while a temporary review server was offline and rejecting again.

Options for Unframed, roughly in order of how reliably they pass:

1. **A hosted demo Unframed engine** reachable over the public internet, entered in the connect screen with an address given in Review Notes. It must stay up for the whole review and any re-review. This is the only option that lets the reviewer use the real app, agent chat included. Generations cost money unless the demo engine returns canned results.
2. **A built-in demo mode** with sample projects, results and a scripted agent conversation. 2.1(a) mentions demo mode "with prior approval by Apple" when it replaces a demo account; ask App Review first. It must show the full features. The repo's `assets/` already holds scripted-agent scenarios that could feed it.
3. **A demo video plus notes** attached in App Review Information, showing the Mac app, pairing and Tailscale. Supporting material only: the reviewer still cannot use the app, and forum precedent shows notes alone often fail.

Likely best: a demo mode in the app (works offline, no server to keep up) plus a demo video, with a hosted demo engine as the fallback if review insists on a live back end.

### 4.2 Minimum Functionality and web views

> Your app should include features, content, and UI that elevate it beyond a repackaged website. If your app is not particularly useful, unique, or "app-like," it doesn't belong on the App Store.

([4.2](https://developer.apple.com/app-store/review/guidelines/#minimum-functionality))

- 4.2.2: "Other than catalogs, apps shouldn't primarily be marketing materials, advertisements, web clippings, content aggregators, or a collection of links."
- 4.2.3(i): "Your app should work on its own without requiring installation of another app to function."
- 2.5.6: apps that browse the web must use WebKit. `WKWebView` meets this.

Apple publishes no threshold for "enough native functionality". The text rewards features and UI beyond a website. For Unframed:

- **iPhone**: native browsing, a native parameter sheet and a native agent chat. Low 4.2 risk.
- **iPad**: the canvas is the Mac's web page. It is not a public website (it exists only on the user's Mac), which weakens the "repackaged website" reading, but a reviewer who sees a full-screen web view may still apply 4.2. Mitigations: ship the iPhone's native screens on iPad too (results browser, chat, parameter sheets), use native navigation, and list the native features in Review Notes. One binary serves both devices, so the native iPhone screens are part of what the reviewer sees.
- **4.2.3(i) and Tailscale**: if the app cannot work without the Tailscale app installed, that reads against 4.2.3(i). Let the app connect over the local network directly (Bonjour or an address), with Tailscale as an optional way to reach the Mac from elsewhere, and say so in the notes. The app also needs Unframed on a Mac, a companion on another device, which 4.2.3(i) does not clearly cover (see uncertainties).

### 4.2.7 Remote Desktop Clients

> If your remote desktop app acts as a mirror of specific software or services rather than a generic mirror of the host device, it must comply with the following: (a) The app must only connect to a user-owned host device that is a personal computer or dedicated game console owned by the user, and both the host device and client must be connected on a local and LAN-based network. (b) Any software or services appearing in the client are fully executed on the host device, rendered on the screen of the host device ... (c) All account creation and management must be initiated from the host device. (d) The UI appearing on the client does not resemble an iOS or App Store view, does not provide a store-like interface ... (e) Thin clients for cloud-based apps are not appropriate for the App Store.

([4.2.7](https://developer.apple.com/app-store/review/guidelines/#minimum-functionality))

Unframed does not stream the Mac's screen; it is a client that talks to an engine on the user's own Mac, closer to a home-server companion than a remote desktop. But the iPad canvas served from the Mac could be read as a "mirror of specific software". If it is:

- (a) A user-owned personal computer: met. "Local and LAN-based network": Tailscale crosses the internet, which does not meet the letter. Supporting a plain LAN connection and not leading with remote access in the listing lowers the risk.
- (b) The canvas runs in the iPad's WebKit and is not rendered on the Mac's screen, so this clause does not fit literally. That argues for describing the app as a client, not a remote desktop.
- (c) Keep settings, API keys and accounts on the Mac, not in the iOS app. That also keeps purchases out of the client (3.1).
- (e) Thin clients for cloud apps are out. The Mac is user-owned, not a cloud service, but the Mac itself calls OpenRouter. State in the notes that the iOS app talks only to the user's Mac.

### 2.5.2 Executing code

> Apps should be self-contained in their bundles ... nor may they download, install, or execute code which introduces or changes features or functionality of the app

([2.5.2](https://developer.apple.com/app-store/review/guidelines/#software-requirements))

The coding agent runs on the Mac, so the iOS app does not execute downloaded code itself. The iPad canvas loads JavaScript from the Mac at run time. Web views that load remote pages are ordinary, but a canvas whose UI changes with each Mac update could be argued to change the app's functionality. Keep the JavaScript bridge minimal: 4.7.2 (for mini apps) says an app "may not extend or expose native platform APIs or technologies to the software without prior permission from Apple", which shows how Apple views a web layer driving native APIs. Agent-written pages and motions previewed in the app should get no native API access either.

4.7 (HTML5 mini apps, chatbots) covers software offered inside an app. The agent chat is a chatbot in plain terms, but 4.7 targets software distributed through the app; it probably does not apply to a client for the user's own agent. If a reviewer applies it, 4.7.1 asks for filtering, reporting and blocking, the same as 1.2.

### Generative AI content

Apple's guidelines have no section titled generative AI. The relevant text:

- **1.2 User-Generated Content** covers "social media, user-generated content platforms, and AI content creation apps", which "must include: A method for filtering objectionable material from being posted to the app; A mechanism to report offensive content and timely responses to concerns; The ability to block abusive users from the service; Published contact information". ([1.2](https://developer.apple.com/app-store/review/guidelines/#user-generated-content)) Unframed's content stays private to one user and their own Mac, with nothing posted to others, so filtering and blocking fit poorly. Still plan a report action on generated results, published contact information, and a Review Notes paragraph saying nothing is shared between users and generation runs through the user's own OpenRouter account.
- **5.1.2(i)**: "You must clearly disclose where personal data will be shared with third parties, including with third-party AI, and obtain explicit permission before doing so." Prompts and images go from the phone to the Mac and then to OpenRouter and the agent provider. The iOS app should disclose this and ask for consent before the first send, even though the Mac does the sending.
- **5.1.1(v)**: "If your app doesn't include significant account-based features, let people use it without a login." Pairing with a Mac is not an account login, but any sign-in step brings the demo account requirement of 2.1.
- **5.4 VPN Apps** does not apply: the app offers no VPN service and relies on Tailscale's own app.

## What to prepare

For internal TestFlight (v1):

1. An App Store Connect app record, a bundle ID, and a build uploaded from Xcode.
2. Testers added as App Store Connect users with an eligible role.
3. An export compliance answer for the build (from memory, not verified in this pass: an app using only standard HTTPS/TLS usually declares exempt encryption with `ITSAppUsesNonExemptEncryption`).

For external TestFlight, add:

4. Beta App Description, Feedback Email, features to test, and a Beta App Review contact.
5. A demo path a reviewer can use without a Mac (demo mode or hosted demo engine), explained in the review notes.
6. A demo video showing pairing with the Mac and each main flow.

For the App Store, add:

7. A privacy policy, App Privacy details, and the third-party AI disclosure and consent (5.1.2(i)).
8. Native features on iPad beyond the web canvas (4.2), and LAN connection without Tailscale (4.2.3(i), 4.2.7(a)).
9. A report action and contact information for generated content (1.2).
10. Review Notes covering what the Mac app is and where to get it, that the iOS app talks only to the user's own Mac, how to use the demo, and that no code runs on the device.

## Uncertainties

- Whether reviewers treat the iPad web canvas as a "repackaged website" (4.2) or as a remote client (4.2.7). Apple publishes no threshold; outcomes depend on the reviewer.
- Whether requiring a Mac app counts against 4.2.3(i). "Installation of another app" does not say whether it means on the same device. Mac companion apps for remote control exist on the Store, but I did not verify a specific precedent.
- How strictly 4.2.7(a)'s "local and LAN-based network" is enforced against apps that reach the host over a VPN. Not tested here.
- Whether a demo mode needs formal "prior approval" when the app has no login. 2.1(a) ties that phrase to replacing a demo account. Asking App Review before submitting is safest.
- How much stricter or looser Beta App Review is than App Store review. Apple says only that it checks the App Review Guidelines.
- Age rating questions about AI-generated content and export compliance details were not checked in this pass.
