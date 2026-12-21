import { hostname } from "node:os";
import {
  NATIVE_API_LEVEL,
  NATIVE_APP_HTTPS_PORT,
  NATIVE_PREVIEW_HTTPS_PORT,
  NativePairRequest,
  unframedError,
  type NativeDevice,
  type NativeHello,
  type NativeStatus,
  type UnframedError,
} from "@unframed/contracts";
import { nativeAddress, nativeHostPage, type TailscaleReading } from "@unframed/domain";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { Route, UpgradeRoute } from "../http/api.ts";
import { previewPrefix } from "../http/signedPreview.ts";
import { Presence } from "../ipad/presence.ts";
import { errorText, logError, logInfo } from "../log.ts";
import { Config } from "../services.ts";
import { SettingsStore } from "../settingsStore.ts";
import { NativeDeviceStore } from "./deviceStore.ts";
import { startNativeListener, type NativeListener } from "./listener.ts";
import { devicePreviewBase, startNativePreviewListener, type NativePreviewListener } from "./previewListener.ts";
import { makeTailscale, tailscaleCommand } from "./tailscale.ts";

const CHECK_MS = 60_000;

export interface NativeRoutes {
  readonly routes: ReadonlyArray<Route>;
  readonly upgrades: ReadonlyArray<UpgradeRoute>;
  readonly outputDir: () => Promise<string>;
}

export class NativeAccess extends Context.Service<
  NativeAccess,
  {
    readonly status: Effect.Effect<NativeStatus>;
    readonly hello: Effect.Effect<NativeHello>;
    readonly install: (routes: NativeRoutes) => Effect.Effect<void>;
    readonly apply: Effect.Effect<void>;
    readonly pairStart: Effect.Effect<{ code: string; machine: string; expiresAt: string }, UnframedError>;
    readonly devices: Effect.Effect<ReadonlyArray<NativeDevice>>;
    readonly revoke: (id: string) => Effect.Effect<void, UnframedError>;
    readonly signPath: (deviceId: string, path: string) => string | undefined;
    readonly previewUrl: (deviceId: string, project: string, file: string) => string | null;
    readonly previewBase: (deviceId: string, project: string) => string | null;
    readonly stop: Effect.Effect<void>;
  }
>()("unframed/engine/NativeAccess") {}

const decodePair = Schema.decodeUnknownExit(NativePairRequest);

const shortHostname = (): string => hostname().replace(/\.local$/i, "").toLowerCase();

export const nativeLayer = Layer.effect(
  NativeAccess,
  Effect.gen(function* () {
    const config = yield* Config;
    const settings = yield* SettingsStore;
    const presence = yield* Presence;
    const tailscale = makeTailscale(tailscaleCommand(config.tailscalePath, config.platform));
    const store = new NativeDeviceStore(config.nativeDevicesPath);
    const flagOn = config.features.has("native-app");
    const kind = config.platform === "darwin" ? "mac" : "linux";

    let reading: TailscaleReading = { state: "missing" };
    let read = false;
    let funnel = false;
    let installed: NativeRoutes | undefined;
    let listener: NativeListener | undefined;
    let preview: NativePreviewListener | undefined;
    let served = false;
    let previewServed = false;
    let checkTimer: NodeJS.Timeout | undefined;
    let applying: Promise<void> = Promise.resolve();

    const machine = (): string => (reading.state === "ready" ? reading.name : shortHostname());

    const hello = (): NativeHello => ({ apiLevel: NATIVE_API_LEVEL, machine: machine(), kind });

    const closeDeviceSockets = async () => {
      await Promise.all(store.list().map((device) => presence.closeDevice(device.id, 1001)));
    };

    let serveError: string | null = null;
    let lastNote = "";
    const note = (line: string) => {
      if (line === lastNote) return;
      lastNote = line;
      logInfo(line);
    };

    const stopWatch = () => {
      if (checkTimer === undefined) return;
      clearInterval(checkTimer);
      checkTimer = undefined;
    };

    const startWatch = () => {
      if (checkTimer !== undefined) return;
      checkTimer = setInterval(
        () => void (listener === undefined ? apply() : check()).catch((error: unknown) => logError(`native: check failed: ${errorText(error)}`)),
        config.testNativeCheckMs ?? CHECK_MS,
      );
      checkTimer.unref();
    };

    const stopAll = async () => {
      const running = listener;
      listener = undefined;
      preview?.stop();
      preview = undefined;
      if (served) {
        served = false;
        await tailscale.unserve(NATIVE_APP_HTTPS_PORT);
      }
      if (previewServed) {
        previewServed = false;
        await tailscale.unserve(NATIVE_PREVIEW_HTTPS_PORT);
      }
      if (running === undefined) return;
      running.stop();
      await closeDeviceSockets();
    };

    const pair = async (body: unknown): Promise<{ status: number; body: unknown }> => {
      const decoded = decodePair(body);
      if (Exit.isFailure(decoded)) return { status: 400, body: { error: "Send the code, a name and the device kind." } };
      const outcome = await store.pair(decoded.value, machine());
      return outcome.ok ? { status: 200, body: { deviceId: outcome.device.id, key: outcome.key } } : { status: 400, body: { error: outcome.message } };
    };

    const exposedByFunnel = (name: string) => tailscale.funnelOn(name, [NATIVE_APP_HTTPS_PORT, NATIVE_PREVIEW_HTTPS_PORT]);

    const check = async () => {
      const before = machine();
      reading = await tailscale.status();
      if (reading.state !== "ready") {
        note("  iPhone and iPad app: Tailscale is off or signed out, so the device ports stay closed.");
        await stopAll();
        return;
      }
      if (await exposedByFunnel(reading.name)) {
        funnel = true;
        note("  iPhone and iPad app: Tailscale Funnel exposes the device ports to the internet, so they stay closed.");
        await stopAll();
        return;
      }
      if (reading.name !== before) {
        await stopAll();
        await apply();
      }
    };

    const startListener = async (name: string) => {
      if (installed === undefined) return;
      const started = await startNativeListener({
        machine,
        httpsPort: NATIVE_APP_HTTPS_PORT,
        auth: {
          resolve: (key) => store.resolve(key),
          touch: (id) => store.touch(id),
          verifyPath: (path, token) => store.verifyPath(path, token),
          pair,
          hello,
        },
        routes: installed.routes,
        upgrades: installed.upgrades,
        hostPage: () => nativeHostPage(nativeAddress(machine(), NATIVE_PREVIEW_HTTPS_PORT)),
        anyPort: config.testNativeAnyPort,
      });
      if (!started.ok) {
        logInfo(`  iPhone and iPad app: the device listener could not start: ${started.error}`);
        return;
      }
      const servedNow = await tailscale.serve(NATIVE_APP_HTTPS_PORT, started.listener.port);
      if (!servedNow.ok) {
        started.listener.stop();
        serveError = servedNow.error;
        note(`  iPhone and iPad app: tailscale serve refused: ${servedNow.error}`);
        return;
      }
      serveError = null;
      served = true;
      listener = started.listener;
      const previewStarted = await startNativePreviewListener({
        machine,
        outputDir: installed.outputDir,
        verify: (prefix, token) => store.verifyPath(prefix, token) !== undefined,
        anyPort: config.testNativeAnyPort,
      });
      if (previewStarted.ok) {
        const previewServing = await tailscale.serve(NATIVE_PREVIEW_HTTPS_PORT, previewStarted.listener.port);
        if (previewServing.ok) {
          previewServed = true;
          preview = previewStarted.listener;
        } else {
          previewStarted.listener.stop();
          logInfo(`  iPhone and iPad app: tailscale serve refused the preview port: ${previewServing.error}`);
        }
      } else logInfo(`  iPhone and iPad app: the preview listener could not start: ${previewStarted.error}`);
      lastNote = "";
      logInfo(`  devices:  ${nativeAddress(name)}`);
    };

    const applyNow = async (): Promise<void> => {
      const view = await Effect.runPromise(settings.view);
      if (!flagOn || !view.nativeAccess) {
        stopWatch();
        await stopAll();
        return;
      }
      startWatch();
      reading = await tailscale.status();
      read = true;
      if (reading.state !== "ready") {
        await stopAll();
        return;
      }
      funnel = await exposedByFunnel(reading.name);
      if (funnel) {
        note("  iPhone and iPad app: Tailscale Funnel exposes the device ports to the internet, so they stay closed.");
        await stopAll();
        return;
      }
      if (listener !== undefined) return;
      await startListener(reading.name);
    };

    const apply = (): Promise<void> => {
      applying = applying.then(applyNow, applyNow);
      return applying;
    };

    const status = Effect.promise(async (): Promise<NativeStatus> => {
      if (flagOn && !read) {
        reading = await tailscale.status();
        read = true;
      }
      return {
        tailscale: reading.state,
        machine: reading.state === "ready" ? reading.name : null,
        listening: listener !== undefined,
        funnel,
        appPort: listener?.port ?? null,
        previewPort: preview?.port ?? null,
        serveError,
      };
    });

    return NativeAccess.of({
      status,
      hello: Effect.sync(hello),
      install: (routes) =>
        Effect.promise(() => {
          installed = routes;
          return apply();
        }),
      apply: Effect.promise(apply),
      pairStart: Effect.flatMap(status, (view) =>
        !view.listening || view.machine === null
          ? Effect.fail(unframedError("unavailable", "Turn on the iPhone and iPad app, with Tailscale signed in, before pairing a device."))
          : Effect.sync(() => ({ ...store.startPairing(), machine: view.machine! })),
      ),
      devices: Effect.sync(() => store.list()),
      revoke: (id) =>
        Effect.flatMap(
          Effect.tryPromise({ try: () => store.revoke(id), catch: (error) => unframedError("internal", errorText(error)) }),
          (removed) =>
            removed ? Effect.promise(() => presence.closeDevice(id, 1008)) : Effect.fail(unframedError("not_found", "That device is not paired any more.")),
        ),
      signPath: (deviceId, path) => store.signPath(deviceId, path, config.signedUrlTtlMs),
      previewBase: (deviceId, project) => {
        if (preview === undefined || reading.state !== "ready") return null;
        const token = store.signPath(deviceId, previewPrefix(project), config.signedUrlTtlMs);
        return token === undefined ? null : devicePreviewBase(reading.name, token, project);
      },
      previewUrl: (deviceId, project, file) => {
        if (preview === undefined || reading.state !== "ready") return null;
        const token = store.signPath(deviceId, previewPrefix(project), config.signedUrlTtlMs);
        return token === undefined ? null : `${devicePreviewBase(reading.name, token, project)}/${encodeURIComponent(file)}`;
      },
      stop: Effect.promise(() => {
        stopWatch();
        return stopAll();
      }),
    });
  }),
);
