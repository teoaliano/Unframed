import { OUTSIDE_LINK_READ_DESCRIPTION, parseDesignLink } from "@unframed/domain";
import type { McpBinding, McpTool, ToolAnswer } from "./mcp.ts";
import { refusal } from "./mcp.ts";

export const LINK_READ = "link_read";

export const notALink = (text: string) =>
  `${text === "" ? "That" : `"${text}"`} is not an Unframed link. Ask the person to use Copy link in Unframed; a link starts with unframed://project/.`;

const linkText = (args: Record<string, unknown>) => (typeof args.link === "string" ? args.link.trim() : "");

const errorOf = (answer: ToolAnswer): string | undefined => (answer.isError ? String((answer.value as { error?: unknown }).error ?? "") : undefined);

/**
 * The outside tool that opens a design link (spec 14). It reads through the tools an outside
 * session already has, so a link answers what canvas_read and page_read do, pictured by the preview or canvas_snapshot.
 */
export const linkReadTool = (tools: () => ReadonlyArray<McpTool>): McpTool => {
  const call = (name: string, binding: McpBinding, args: Record<string, unknown>): Promise<ToolAnswer> => {
    const tool = tools().find((candidate) => candidate.name === name);
    return tool === undefined ? Promise.resolve(refusal(`${name} is not available`)) : tool.call(binding, args);
  };
  const picture = async (binding: McpBinding, shapeIds: ReadonlyArray<string>) => {
    const shot = await call("canvas_snapshot", binding, { shapeIds });
    const error = errorOf(shot);
    return error === undefined ? { snapshot: { from: "canvas", ...(shot.value as object) }, images: shot.images ?? [] } : { snapshot: { from: "canvas", error }, images: [] };
  };
  const pagePicture = async (binding: McpBinding, shapeId: string) => {
    const opened = await call("preview_open", binding, { shapeId });
    if (!opened.isError) {
      const shot = await call("preview_snapshot", binding, { includeImage: true });
      const screenshot = (shot.value as { screenshot?: { width?: number; height?: number } }).screenshot;
      if (!shot.isError && shot.images !== undefined && shot.images.length > 0) return { snapshot: { from: "preview", width: screenshot?.width, height: screenshot?.height }, images: shot.images };
    }
    return picture(binding, [shapeId]);
  };
  return {
    name: LINK_READ,
    description: OUTSIDE_LINK_READ_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: { link: { type: "string", description: "The link as the person pasted it, such as unframed://project/default/page/landing." } },
      required: ["link"],
      additionalProperties: false,
    },
    projectOf: (args) => {
      const link = parseDesignLink(linkText(args));
      return link === undefined ? { error: notALink(linkText(args)) } : { project: link.project };
    },
    call: async (binding, args): Promise<ToolAnswer> => {
      const link = parseDesignLink(linkText(args));
      if (link === undefined) return refusal(notALink(linkText(args)));
      if (link.kind === "project") {
        const read = await call("canvas_read", binding, {});
        return read.isError ? read : { value: { link, canvas: read.value } };
      }
      if (link.kind === "page") {
        const page = await call("page_read", binding, { shapeId: link.shape });
        if (page.isError) return page;
        const { snapshot, images } = await pagePicture(binding, link.shape);
        return { value: { link, page: page.value, snapshot }, images };
      }
      const read = await call("canvas_read", binding, {});
      if (read.isError) return read;
      const listed = ((read.value as { shapes?: Array<{ id?: unknown }> }).shapes ?? []).filter((shape) => link.shapes.includes(String(shape.id)));
      const missing = link.shapes.filter((id) => !listed.some((shape) => shape.id === id));
      if (missing.length > 0) return refusal(`no shape with the id ${missing.join(", ")} in ${binding.project}; it may have been deleted. Call canvas_read for the ids.`);
      const { snapshot, images } = await picture(binding, link.shapes);
      return { value: { link, shapes: listed, snapshot }, images };
    },
  };
};
