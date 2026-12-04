import type { ArtifactSnapshot, NativeItemsAnswer, ShellStreamItem, UnframedError } from "@unframed/contracts";
import { chatsByShapeOf, nativeItemsOf, projectSlug, type CanvasRecord } from "@unframed/domain";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type { ChangeLogRow } from "../canvas/room.ts";

const SETTLE_MS = 100;

export interface ItemDeps {
  readonly read: (project: string) => Effect.Effect<ReadonlyArray<CanvasRecord>, UnframedError>;
  readonly changeLog: (project: string, clock: number) => Effect.Effect<ReadonlyArray<ChangeLogRow>, UnframedError>;
  readonly shell: (project: string) => Stream.Stream<ShellStreamItem, UnframedError>;
  readonly onCommit: (listener: (project: string) => void) => () => void;
  readonly fileUrl: (project: string, file: string) => string;
  readonly previewUrl: (project: string, file: string) => string | null;
  readonly snapshots: (project: string) => Stream.Stream<ArtifactSnapshot, UnframedError>;
  readonly refreshMs?: number;
}

export const commitListeners = () => {
  const listeners = new Set<(project: string) => void>();
  return {
    emit: (project: string) => {
      for (const listener of listeners) listener(project);
    },
    add: (listener: (project: string) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
};

const withQuery = (url: string, query: string) => `${url}${url.includes("?") ? "&" : "?"}${query}`;

const unsigned = (url: string | null) => url?.replace(/[?&]t=[^&]*/, "") ?? null;

export const nativeItemsStream = (deps: ItemDeps, project: string): Stream.Stream<NativeItemsAnswer, UnframedError> =>
  Stream.callback<NativeItemsAnswer, UnframedError>((queue) =>
    Effect.gen(function* () {
      const slug = projectSlug(project);
      const firstSeen = new Map<string, string>();
      const chatTags = new Map<string, ReadonlyArray<string>>();
      const stills = new Map<string, ArtifactSnapshot>();
      const stillUrl = (file: string) => {
        const still = stills.get(file);
        if (still === undefined) return null;
        const size = `${Math.round(still.w)}x${Math.round(still.h)}`;
        return withQuery(deps.fileUrl(project, file), `snapshot=${size}&mode=${encodeURIComponent(still.mode ?? "none")}&kit=${encodeURIComponent(still.kit ?? "none")}&v=${still.at}`);
      };
      let clock = 0;
      let last = "";
      let timer: NodeJS.Timeout | undefined;
      let building = false;
      let again = false;

      const build = Effect.gen(function* () {
        for (const row of yield* deps.changeLog(project, clock)) {
          clock = Math.max(clock, row.clock);
          for (const id of row.put) if (!firstSeen.has(id)) firstSeen.set(id, row.at);
        }
        const records = yield* deps.read(project);
        const items = nativeItemsOf(records, {
          firstSeen,
          chatsByShape: chatsByShapeOf([...chatTags].map(([id, tags]) => ({ id, tags }))),
          fileUrl: (file) => deps.fileUrl(project, file),
          previewUrl: (file) => deps.previewUrl(project, file),
          stillUrl,
        });
        const answer: NativeItemsAnswer = { project, items };
        const text = JSON.stringify(items.map((item) => ({ ...item, url: item.url?.split("?")[0] ?? null, still: unsigned(item.still) })));
        if (text === last) return;
        last = text;
        Queue.offerUnsafe(queue, answer);
      });

      const run = () => {
        if (building) {
          again = true;
          return;
        }
        building = true;
        void Effect.runPromiseExit(build).then((exit) => {
          building = false;
          if (Exit.isFailure(exit)) {
            Queue.failCauseUnsafe(queue, exit.cause);
            return;
          }
          if (again) {
            again = false;
            schedule();
          }
        });
      };

      const schedule = () => {
        if (timer !== undefined) return;
        timer = setTimeout(() => {
          timer = undefined;
          run();
        }, SETTLE_MS);
      };

      yield* build;
      const refresh =
        deps.refreshMs === undefined
          ? undefined
          : setInterval(() => {
              last = "";
              schedule();
            }, deps.refreshMs);
      refresh?.unref();
      const detach = deps.onCommit((committed) => {
        if (committed === slug || committed === project) schedule();
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          detach();
          if (timer !== undefined) clearTimeout(timer);
          if (refresh !== undefined) clearInterval(refresh);
        }),
      );
      yield* Effect.forkScoped(
        Stream.runForEach(deps.snapshots(project), (still) =>
          Effect.sync(() => {
            if ((stills.get(still.file)?.at ?? -Infinity) >= still.at) return;
            stills.set(still.file, still);
            schedule();
          }),
        ).pipe(Effect.ignore),
      );
      yield* Effect.forkScoped(
        Stream.runForEach(deps.shell(project), (item) =>
          Effect.sync(() => {
            if (item.kind === "snapshot") {
              chatTags.clear();
              for (const chat of item.chats) chatTags.set(chat.id, chat.tags);
            } else if (item.kind === "chat-upserted") chatTags.set(item.chat.id, item.chat.tags);
            else if (item.kind === "chat-removed") chatTags.delete(item.id);
            else return;
            schedule();
          }),
        ).pipe(Effect.ignore),
      );
    }),
  );
