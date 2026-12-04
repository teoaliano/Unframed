import type { NativeDevice, NativeStatus } from "@unframed/contracts";
import { nativeKindLabel, nativePairText, TAILSCALE_LINK, TAILSCALE_MISSING_LINE } from "@unframed/domain";
import { CircleAlert, QrCode } from "lucide-react";
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Label } from "~/components/ui/label";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { useEngine } from "../context.ts";
import { showNotice } from "../toasts.tsx";
import { linkClass } from "./fields.tsx";

const POLL_MS = 1000;

export const FUNNEL_LINE = "Tailscale Funnel exposes ports 443 or 8443 on this machine to the internet, so the device ports stay closed. Turn Funnel off for them.";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const countdownText = (expiresAt: string, now: number): string => {
  const left = Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left`;
};

const seenText = (lastSeenAt: string | null, now: number): string => {
  if (lastSeenAt === null) return "Never seen";
  const minutes = Math.max(0, Math.round((now - Date.parse(lastSeenAt)) / 60_000));
  if (minutes < 1) return "Seen just now";
  if (minutes < 60) return `Seen ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `Seen ${hours} h ago`;
  const days = Math.round(hours / 24);
  return `Seen ${days} ${days === 1 ? "day" : "days"} ago`;
};

const PairDialog = ({ open, onClose, onPaired }: { readonly open: boolean; readonly onClose: () => void; readonly onPaired: () => void }) => {
  const engine = useEngine();
  const [started, setStarted] = useState<{ code: string; machine: string; expiresAt: string } | undefined>(undefined);
  const [image, setImage] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!open) {
      setStarted(undefined);
      setImage(undefined);
      setError(undefined);
      return;
    }
    let live = true;
    engine.call("native.pairStart").then(
      (answer) => {
        if (!live) return;
        setStarted(answer);
        void QRCode.toDataURL(nativePairText(answer.machine, answer.code), { margin: 1, width: 220 }).then((data) => live && setImage(data));
      },
      (failure: unknown) => live && setError(messageOf(failure)),
    );
    return () => {
      live = false;
    };
  }, [open, engine]);

  useEffect(() => {
    if (!open || started === undefined) return;
    const known = new Set<string>();
    let first = true;
    const tick = () => {
      setNow(Date.now());
      void engine.call("native.devices").then(({ devices }) => {
        if (first) {
          for (const device of devices) known.add(device.id);
          first = false;
          return;
        }
        const paired = devices.find((device) => !known.has(device.id));
        if (paired === undefined) return;
        showNotice(`${paired.name} is paired.`, "info");
        onPaired();
        onClose();
      }, () => undefined);
    };
    const timer = setInterval(tick, POLL_MS);
    tick();
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, started, engine]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPopup className="max-w-(--ipad-pair-dialog-width)" data-testid="native-pair-dialog">
        <DialogHeader>
          <DialogTitle>Pair a device</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col items-center gap-4">
            {error !== undefined && (
              <Alert variant="error">
                <CircleAlert />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {started === undefined && error === undefined && <Spinner />}
            {started !== undefined && (
              <>
                <p className="m-0 text-center text-sm text-(--ipad-pair-dialog-description)">
                  In the Unframed app, tap Scan code. Or tap Type it in and enter {started.machine} and this code.
                </p>
                {image !== undefined && <img src={image} alt="Pairing code" width={220} height={220} className="rounded-lg border border-(--ipad-pair-dialog-qr-border)" data-testid="native-qr" />}
                <p className="m-0 font-mono text-3xl tracking-[0.3em] text-(--ipad-pair-dialog-code-foreground)" data-testid="native-code">
                  {started.code}
                </p>
                <p className="m-0 text-xs text-(--ipad-pair-dialog-description)" data-testid="native-countdown">
                  {countdownText(started.expiresAt, now)}
                </p>
              </>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
};

const DeviceRow = ({ device, now, confirming, onConfirm, onRemoved }: { readonly device: NativeDevice; readonly now: number; readonly confirming: boolean; readonly onConfirm: (id: string | undefined) => void; readonly onRemoved: () => void }) => {
  const engine = useEngine();
  const [busy, setBusy] = useState(false);
  const remove = () => {
    if (!confirming) {
      onConfirm(device.id);
      return;
    }
    setBusy(true);
    engine
      .call("native.revoke", { id: device.id })
      .catch(() => undefined)
      .finally(() => {
        setBusy(false);
        onConfirm(undefined);
        onRemoved();
      });
  };
  return (
    <div className="flex items-center gap-3 text-sm" data-testid="native-device">
      <span className="font-medium text-(--settings-dialog-foreground)">{device.name}</span>
      <span className="text-(--settings-dialog-description)">{nativeKindLabel(device.kind)}</span>
      <span className="min-w-0 flex-1 text-(--settings-dialog-description)" data-testid="native-device-seen">
        {seenText(device.lastSeenAt, now)}
      </span>
      <Button variant={confirming ? "destructive" : "ghost"} size="sm" disabled={busy} onClick={remove}>
        {busy && <Spinner />}
        {confirming ? "Yes, remove" : "Remove"}
      </Button>
    </div>
  );
};

export const NativeApp = ({ access, onAccess, canSwitch }: { readonly access: boolean; readonly onAccess: (on: boolean) => Promise<void>; readonly canSwitch: boolean }) => {
  const engine = useEngine();
  const [status, setStatus] = useState<NativeStatus | undefined>(undefined);
  const [devices, setDevices] = useState<ReadonlyArray<NativeDevice>>([]);
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [switching, setSwitching] = useState(false);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const [now, setNow] = useState(() => Date.now());

  const refresh = () => {
    setNow(Date.now());
    void engine.call("native.status").then(setStatus, () => undefined);
    void engine.call("native.devices").then(({ devices: list }) => setDevices(list), () => undefined);
  };
  useEffect(refresh, []);

  if (status === undefined) return null;

  const setAccess = (on: boolean) => {
    setSwitching(true);
    setError(undefined);
    onAccess(on)
      .then(() => undefined, (failure: unknown) => setError(messageOf(failure)))
      .finally(() => {
        setSwitching(false);
        refresh();
      });
  };

  const ready = status.tailscale === "ready";

  return (
    <section className="flex flex-col gap-3" data-testid="native-section">
      <p className="m-0 text-sm text-(--settings-dialog-description)">Use Unframed on your iPhone and iPad from anywhere, over Tailscale. Only devices you pair can connect.</p>
      {canSwitch && (
        <div className="flex items-center gap-2">
          <Switch id="native-access" checked={access} disabled={switching} onCheckedChange={setAccess} />
          <Label htmlFor="native-access">iPhone and iPad app</Label>
        </div>
      )}
      {access && !ready && (
        <p className="m-0 text-sm text-(--settings-dialog-description)" data-testid="native-tailscale-missing">
          {TAILSCALE_MISSING_LINE}{" "}
          <a className={linkClass} href={TAILSCALE_LINK} target="_blank" rel="noreferrer">
            Get Tailscale
          </a>
        </p>
      )}
      {access && ready && status.funnel && (
        <Alert variant="warning" data-testid="native-funnel">
          <CircleAlert />
          <AlertDescription>{FUNNEL_LINE}</AlertDescription>
        </Alert>
      )}
      {access && ready && !status.funnel && (
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={!status.listening} onClick={() => setPairing(true)}>
            <QrCode />
            Pair a device
          </Button>
        </div>
      )}
      {access && devices.length > 0 && (
        <div className="flex flex-col gap-2" data-testid="native-devices">
          <Label>Paired devices</Label>
          {devices.map((device) => (
            <DeviceRow key={device.id} device={device} now={now} confirming={confirming === device.id} onConfirm={setConfirming} onRemoved={refresh} />
          ))}
        </div>
      )}
      {error !== undefined && (
        <Alert variant="error">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <PairDialog open={pairing} onClose={() => setPairing(false)} onPaired={refresh} />
    </section>
  );
};
