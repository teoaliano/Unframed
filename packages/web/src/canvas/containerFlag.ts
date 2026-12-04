import { useEffect } from "react";
import type { Editor } from "tldraw";

export const useContainerFlag = (editor: Editor, name: string, on: boolean): void => {
  useEffect(() => {
    if (!on) return;
    const container = editor.getContainer();
    container.setAttribute(name, "");
    return () => container.removeAttribute(name);
  }, [editor, name, on]);
};
