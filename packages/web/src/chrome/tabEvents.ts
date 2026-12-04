export const OPEN_PROJECT_LIST = "unframed:open-project-list";

export const PROJECT_ACTION = "unframed:project-action";

export interface ProjectActionDetail {
  readonly action: "rename" | "delete";
  readonly name: string;
}

export const PROJECTS_CHANGED = "unframed:projects-changed";

export const announceProjectsChanged = (): boolean => window.dispatchEvent(new Event(PROJECTS_CHANGED));
