import { createContext } from "react";

declare const __TLDRAW_LICENSE_KEY__: string;

export const tldrawLicenseKey: string = __TLDRAW_LICENSE_KEY__;

export const LicenseKeyContext = createContext<string>("");
