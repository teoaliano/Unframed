import { unframedError } from "@unframed/contracts";
import { internalErrorMessage } from "@unframed/domain";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";
import { activity, activityOn } from "../activity.ts";
import { CLIENT_HEADER } from "../ipad/deviceSockets.ts";
import { errorText, logError, stackText } from "../log.ts";

const onDefect = (method: string, defect: unknown) => {
  logError(`${method} failed: ${stackText(defect)}`);
  return unframedError("internal", internalErrorMessage(errorText(defect)));
};

const UNRECORDED = new Set(["activity.record"]);

const projectOf = (payload: unknown): string | undefined => {
  if (typeof payload !== "object" || payload === null) return undefined;
  const { project, projectId } = payload as { project?: unknown; projectId?: unknown };
  return typeof project === "string" ? project : typeof projectId === "string" ? projectId : undefined;
};

const clientOf = (options: unknown): "device" | undefined => {
  const headers = (options as { headers?: Record<string, string> } | undefined)?.headers;
  return headers?.[CLIENT_HEADER] === "device" ? "device" : undefined;
};

const outcomeOf = (kind: "rpc" | "rpc.stream", exit: Exit.Exit<unknown, unknown>): Record<string, unknown> => {
  if (Exit.isSuccess(exit)) return { ok: true };
  if (Cause.hasInterruptsOnly(exit.cause)) return kind === "rpc.stream" ? { ok: true, closed: true } : { ok: false, error: "interrupted" };
  const error = Cause.squash(exit.cause);
  const code = typeof error === "object" && error !== null && "code" in error ? (error as { code: unknown }).code : undefined;
  return { ok: false, ...(typeof code === "string" ? { code } : {}), error: errorText(error) };
};

const recordCall = (method: string, payload: unknown, options: unknown) => {
  if (!activityOn() || UNRECORDED.has(method)) return undefined;
  const started = performance.now();
  const project = projectOf(payload);
  const client = clientOf(options);
  return (kind: "rpc" | "rpc.stream", exit: Exit.Exit<unknown, unknown>) =>
    activity(kind, { ...(project === undefined ? {} : { project }), method, ...(client === undefined ? {} : { client }), ms: Math.round(performance.now() - started), ...outcomeOf(kind, exit) });
};

/**
 * The RPC server boundary for defects: an unexpected throw inside a handler, or an
 * effect or stream that dies, is logged and answered `internal`, never let through as a
 * defect that would end the client's connection.
 */
export const guardHandlers = <H extends Record<string, (payload: any, options: any) => unknown>>(handlers: H): H => {
  const guarded: Record<string, (payload: unknown, options: unknown) => unknown> = {};
  for (const [method, handler] of Object.entries(handlers)) {
    guarded[method] = (payload, options) => {
      const record = recordCall(method, payload, options);
      let result: unknown;
      try {
        result = handler(payload, options);
      } catch (defect) {
        const failure = onDefect(method, defect);
        record?.("rpc", Exit.fail(failure));
        return Effect.fail(failure);
      }
      if (Stream.isStream(result)) {
        const stream = Stream.catchDefect(result as Stream.Stream<unknown, unknown>, (defect) => Stream.fail(onDefect(method, defect)));
        return record === undefined ? stream : Stream.onExit(stream, (exit) => Effect.sync(() => record("rpc.stream", exit)));
      }
      if (Effect.isEffect(result)) {
        const effect = Effect.catchDefect(result as Effect.Effect<unknown, unknown>, (defect) => Effect.fail(onDefect(method, defect)));
        return record === undefined ? effect : Effect.onExit(effect, (exit) => Effect.sync(() => record("rpc", exit)));
      }
      record?.("rpc", Exit.succeed(undefined));
      return result;
    };
  }
  return guarded as H;
};
