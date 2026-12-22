const EDITABLE = ["input", "textarea", "select", '[contenteditable="true"]', '[contenteditable="plaintext-only"]', '[role="textbox"]'].join(",");

const INTERACTIVE = [
  "button",
  "a[href]",
  "summary",
  '[role="application"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="tab"]',
].join(",");

const FLOATING_LAYER = [
  '[role="dialog"][aria-modal="true"]',
  '[data-slot="alert-dialog-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="command-dialog-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="dialog-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="sheet-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="menu-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="select-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="popover-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="combobox-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="autocomplete-popup"]:is([data-open],[data-ending-style])',
].join(",");

const pathHas = (event: Event, selector: string): boolean => {
  const path = event.composedPath();
  if (path.length === 0 && event.target) path.push(event.target);
  return path.some((target) => target instanceof Element && target.closest(selector) !== null);
};

const redirectable = (event: Event, rail: Element): boolean => {
  if (event.defaultPrevented) return false;
  if (pathHas(event, EDITABLE)) return false;
  if (pathHas(event, INTERACTIVE)) return false;
  return ![...document.querySelectorAll(FLOATING_LAYER)].some((layer) => !layer.contains(rail));
};

export const typesIntoComposer = (event: KeyboardEvent, rail: Element): boolean => {
  if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.key.length !== 1) return false;
  return redirectable(event, rail);
};

export const pastesInline = (event: KeyboardEvent, rail: Element, mac: boolean): boolean =>
  (mac ? event.metaKey : event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "v" && redirectable(event, rail);

export const pasteIntoComposer = (event: ClipboardEvent, rail: Element): string | null => {
  if (!event.clipboardData || event.clipboardData.files.length > 0) return null;
  if (!redirectable(event, rail)) return null;
  const text = event.clipboardData.getData("text/plain");
  return text.length > 0 ? text : null;
};
