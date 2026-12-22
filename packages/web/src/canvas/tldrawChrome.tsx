import { getAssetUrlsByImport } from "@tldraw/assets/imports.vite";
import type { TLComponents, TldrawOptions } from "tldraw";
import "tldraw/tldraw.css";
import { BottomToolbar } from "../chrome/BottomToolbar.tsx";
import { DesignPanel } from "./DesignPanel.tsx";
import { lucideIconUrls } from "./icons.tsx";

const tldrawAssets = getAssetUrlsByImport();
export const TLDRAW_ASSET_URLS = { ...tldrawAssets, icons: { ...tldrawAssets.icons, ...lucideIconUrls() } };

export const TLDRAW_OPTIONS: Partial<TldrawOptions> = {
  maxPages: 40,
  actionShortcutsLocation: "toolbar",
  dragDistanceSquared: 4,
  camera: {
    isLocked: false,
    panSpeed: 1,
    zoomSpeed: 1,
    zoomSteps: [0.1, 0.25, 0.5, 1, 2, 4],
    wheelBehavior: "pan",
  },
};

export const TLDRAW_CHROME: TLComponents = {
  MainMenu: null,
  PageMenu: null,
  HelpMenu: null,
  DebugMenu: null,
  DebugPanel: null,
  SharePanel: null,
  ImageToolbar: null,
  VideoToolbar: null,
  StylePanel: DesignPanel,
  Toolbar: BottomToolbar,
};
