import { readFile } from "node:fs/promises";
import WebSocket from "ws";
import { discoveryFilePath } from "../paths.ts";

export class EngineCallError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const NOT_RUNNING = "Unframed is not running. Start it with: systemctl --user start unframed";

export interface EngineCalls {
  readonly call: (tag: string, payload?: unknown) => Promise<any>;
  readonly close: () => void;
}

export const connectToEngine = async (dataDir: string): Promise<EngineCalls> => {
  let port: number;
  try {
    port = Number((JSON.parse(await readFile(discoveryFilePath(dataDir), "utf8")) as { port?: unknown }).port);
  } catch {
    throw new EngineCallError("not_running", NOT_RUNNING);
  }
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { host: `127.0.0.1:${port}` } });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", () => reject(new EngineCallError("not_running", NOT_RUNNING)));
  });
  let nextId = 0;
  const waiting = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  socket.on("message", (data) => {
    let message: { _tag?: string; requestId?: string; exit?: { _tag?: string; value?: unknown; cause?: Array<{ _tag?: string; error?: { code?: string; message?: string } }> } };
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    if (message._tag !== "Exit" || message.requestId === undefined) return;
    const entry = waiting.get(message.requestId);
    if (!entry) return;
    waiting.delete(message.requestId);
    if (message.exit?._tag === "Success") entry.resolve(message.exit.value);
    else {
      const failure = message.exit?.cause?.find((reason) => reason._tag === "Fail")?.error;
      entry.reject(new EngineCallError(failure?.code ?? "internal", failure?.message ?? "Unframed could not answer."));
    }
  });
  socket.on("close", () => {
    for (const entry of waiting.values()) entry.reject(new EngineCallError("not_running", NOT_RUNNING));
    waiting.clear();
  });
  return {
    call: (tag, payload = null) =>
      new Promise((resolve, reject) => {
        const id = String(++nextId);
        waiting.set(id, { resolve, reject });
        socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
      }),
    close: () => socket.close(),
  };
};
