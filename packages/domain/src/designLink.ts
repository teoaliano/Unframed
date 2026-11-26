import { agentShapeId } from "./agent/turnText.ts";
import { projectSlug } from "./slug.ts";

export type DesignLink =
  | { readonly kind: "project"; readonly project: string }
  | { readonly kind: "page"; readonly project: string; readonly shape: string }
  | { readonly kind: "shapes"; readonly project: string; readonly shapes: ReadonlyArray<string> };

const SCHEME = "unframed://project/";

/**
 * A reference to a design the person pastes into a coding agent, which `link_read` resolves:
 * `unframed://project/<slug>`, `unframed://project/<slug>/page/<id>` or `unframed://project/<slug>/shapes/<id>,<id>`.
 * Shape ids are the agent's, without `shape:`.
 */
export const designLink = (link: DesignLink): string => {
  const base = `${SCHEME}${link.project}`;
  if (link.kind === "project") return base;
  if (link.kind === "page") return `${base}/page/${encodeURIComponent(agentShapeId(link.shape))}`;
  return `${base}/shapes/${link.shapes.map((shape) => encodeURIComponent(agentShapeId(shape))).join(",")}`;
};

const shapeIdOf = (part: string): string | undefined => {
  let id: string;
  try {
    id = agentShapeId(decodeURIComponent(part).trim());
  } catch {
    return undefined;
  }
  return id === "" || /[\s/,]/.test(id) ? undefined : id;
};

/** The design a link names, or `undefined` when the text is not an Unframed link. */
export const parseDesignLink = (text: string): DesignLink | undefined => {
  const trimmed = text.trim().replace(/\/+$/, "");
  if (trimmed.slice(0, SCHEME.length).toLowerCase() !== SCHEME) return undefined;
  const [project = "", kind, rest, ...extra] = trimmed.slice(SCHEME.length).split("/");
  if (project === "" || projectSlug(project) !== project || extra.length > 0) return undefined;
  if (kind === undefined) return { kind: "project", project };
  if (rest === undefined) return undefined;
  if (kind === "page") {
    const shape = shapeIdOf(rest);
    return shape === undefined ? undefined : { kind: "page", project, shape };
  }
  if (kind === "shapes") {
    const shapes = rest.split(",").map(shapeIdOf);
    if (shapes.some((shape) => shape === undefined)) return undefined;
    return { kind: "shapes", project, shapes: [...new Set(shapes as string[])] };
  }
  return undefined;
};
