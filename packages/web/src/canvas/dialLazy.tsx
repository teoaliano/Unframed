import { lazy, type ComponentType } from "react";

type DialModule = typeof import("./dialFields.tsx");

let loaded: DialModule | undefined;

export const preloadDial = () => import("./dialFields.tsx").then((module) => (loaded = module));

const settled = <T,>(value: T) => ({ then: (resolve: (value: T) => void) => resolve(value) }) as unknown as Promise<T>;

const part = <P extends object>(pick: (module: DialModule) => ComponentType<P>) =>
  lazy(() => (loaded === undefined ? preloadDial().then((module) => ({ default: pick(module) })) : settled({ default: pick(loaded) })));

export const DialScope = part((module) => module.DialScope);
export const DialSlider = part((module) => module.DialSlider);
export const DialSelect = part((module) => module.DialSelect);
export const DialColour = part((module) => module.DialColour);
export const DialSegmented = part((module) => module.DialSegmented);
export const DialButtons = part((module) => module.DialButtons);
export const DialSection = part((module) => module.DialSection);
