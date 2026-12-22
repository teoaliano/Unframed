import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { connectEngine } from "./rpc/engine.ts";
import { installLinkInbox } from "./project/designLinks.ts";
import { installUpdateInbox } from "./settings/desktopUpdates.ts";
import { followTheme } from "./theme/theme.ts";
import "./theme/theme.css";
import { installNativeSockets } from "./native/device.ts";

installNativeSockets();
followTheme();
installLinkInbox();
installUpdateInbox();

if (new URLSearchParams(window.location.search).get("fps") === "1") void import("./fps/meter.ts");

// Hosting contract: mount only into #root and never set document.title, so the shell's pill and title survive.
const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App engine={connectEngine()} />
    </StrictMode>,
  );
}
