import { runMarkerOf, type RenderParams } from "@unframed/contracts";
import type { Editor, TLRecord } from "tldraw";
import type { EngineConnection } from "../rpc/engine.ts";

export const POLL_EVERY_MS = 4_000;
export const POLL_FOR_MS = 15 * 60_000;
export const LATE_CHECK_EVERY_MS = 2 * 60_000;

interface Loop {
  stop(): void;
}

const pollLoop = (engine: EngineConnection, project: string, jobId: string, params: RenderParams, onEnd: () => void): Loop => {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const check = async () => {
    timer = undefined;
    let ended = false;
    try {
      const answer = await engine.call("video.poll", { jobId, project, params });
      ended = answer.status === "completed" || answer.status === "failed";
    } catch {
    }
    if (stopped) return;
    if (ended) {
      stopped = true;
      onEnd();
      return;
    }
    timer = setTimeout(() => void check(), Date.now() - started < POLL_FOR_MS ? POLL_EVERY_MS : LATE_CHECK_EVERY_MS);
  };
  void check();
  return {
    stop: () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    },
  };
};

const durableOf = (record: TLRecord | undefined) => {
  if (record?.typeName !== "shape") return undefined;
  const marker = runMarkerOf(record);
  return marker?.durable ? { jobId: marker.runId, params: marker.durable.params } : undefined;
};

export const installRenderPolls = (editor: Editor, engine: EngineConnection, project: string): (() => void) => {
  const loops = new Map<string, Loop>();
  const markers = new Map<string, string>();

  const track = (record: TLRecord) => {
    const durable = durableOf(record);
    if (!durable) return untrack(record.id);
    markers.set(record.id, durable.jobId);
    if (loops.has(durable.jobId)) return;
    loops.set(
      durable.jobId,
      pollLoop(engine, project, durable.jobId, durable.params, () => loops.delete(durable.jobId)),
    );
  };

  const untrack = (id: string) => {
    const jobId = markers.get(id);
    if (jobId === undefined) return;
    markers.delete(id);
    if ([...markers.values()].includes(jobId)) return;
    loops.get(jobId)?.stop();
    loops.delete(jobId);
  };

  for (const shape of editor.getCurrentPageShapes()) track(shape as TLRecord);
  const stopListening = editor.store.listen(
    ({ changes }) => {
      for (const record of Object.values(changes.added)) track(record);
      for (const [, record] of Object.values(changes.updated)) track(record);
      for (const record of Object.values(changes.removed)) untrack(record.id);
    },
    { scope: "document" },
  );
  return () => {
    stopListening();
    for (const loop of loops.values()) loop.stop();
    loops.clear();
  };
};
