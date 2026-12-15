import { errorText } from "../log.ts";
import { refusal, type ToolAnswer } from "./mcp.ts";

export class Refused extends Error {}

export const answerOrRefusal = async (run: () => Promise<ToolAnswer>): Promise<ToolAnswer> => {
  try {
    return await run();
  } catch (error) {
    return refusal(errorText(error));
  }
};

export const toolSchema = (properties: Record<string, Record<string, unknown>>, descriptions: Readonly<Record<string, string>>, required: ReadonlyArray<string> = []) => ({
  type: "object",
  properties: Object.fromEntries(Object.entries(properties).map(([key, shape]) => [key, { ...shape, description: descriptions[key] ?? "" }])),
  ...(required.length === 0 ? {} : { required: [...required] }),
  additionalProperties: false,
});
