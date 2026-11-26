import { designLink, type DesignLink } from "@unframed/domain";
import { showError, showNotice } from "../toasts.tsx";

/** Puts a design link on the clipboard for the person to paste into a coding agent, and says so. */
export const copyLink = (link: DesignLink): Promise<void> =>
  navigator.clipboard.writeText(designLink(link)).then(
    () => void showNotice("Link copied", "info"),
    () => void showError("Could not copy that link to the clipboard."),
  );
