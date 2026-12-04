import type { IpadDevice, IpadStatus } from "@unframed/contracts";
import { availability, deviceAddress, licenseHosts } from "@unframed/domain";
import { CircleAlert, QrCode, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { useEngine } from "../context.ts";
import { PairDialog } from "./PairDialog.tsx";
import { tldrawLicenseKey } from "../license.ts";
import { lastUsedText } from "./fields.tsx";

const COPIED_MS = 1200;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const takenPortWarning = (port: number): string => `Port ${port} is in use by another app. Choose another port and save.`;

const SETUP_STEPS: ReadonlyArray<string> = [
  "Trust the certificate: export the profile, AirDrop it to the iPad, install it in Settings > General > VPN & Device Management, then turn on full trust in Settings > General > About > Certificate Trust Settings.",
  "Pair: open the address on the iPad and scan the code, or type the six digits.",
  "Add to Home Screen, so Unframed opens full screen. Optional.",
];

const Address = ({ address }: { readonly address: string }) => {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded-md border border-(--settings-dialog-address-border) bg-(--settings-dialog-address-surface)/(--settings-dialog-address-surface-opacity) px-2.5 py-1.5 font-mono text-xs" data-testid="ipad-address">
        {address}
      </code>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          void navigator.clipboard.writeText(address).then(() => {
            setCopied(true);
            timer.current = setTimeout(() => setCopied(false), COPIED_MS);
          });
        }}
      >
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
};

const DeviceRow = ({
  device,
  now,
  confirming,
  onConfirm,
  onRevoked,
}: {
  readonly device: IpadDevice;
  readonly now: number;
  readonly confirming: boolean;
  readonly onConfirm: (id: string | undefined) => void;
  readonly onRevoked: () => void;
}) => {
  const engine = useEngine();
  const [busy, setBusy] = useState(false);
  const revoke = () => {
    if (!confirming) {
      onConfirm(device.id);
      return;
    }
    setBusy(true);
    engine
      .call("ipad.revoke", { id: device.id })
      .catch(() => undefined)
      .finally(() => {
        setBusy(false);
        onConfirm(undefined);
        onRevoked();
      });
  };
  return (
    <div className="flex items-center gap-3 text-sm" data-testid="ipad-device">
      <span className="font-medium text-(--settings-dialog-foreground)">{device.name}</span>
      <span className="min-w-0 flex-1 text-(--settings-dialog-description)" data-testid="ipad-device-seen">
        {lastUsedText(device.lastSeenAt, now)}
      </span>
      <Button variant={confirming ? "destructive" : "ghost"} size="sm" disabled={busy} onClick={revoke}>
        {busy && <Spinner />}
        {confirming ? "Yes, revoke" : "Revoke"}
      </Button>
    </div>
  );
};

const coveredHere = (status: IpadStatus): boolean =>
  availability({ platform: status.platform, hosted: status.hosted, localName: status.localName ?? undefined, hosts: status.testHosts ?? licenseHosts(tldrawLicenseKey) }).available;

export const useIpadAvailable = (): boolean => {
  const engine = useEngine();
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let live = true;
    engine.call("ipad.status").then(
      (status) => live && setAvailable(coveredHere(status)),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [engine]);
  return available;
};

export const IpadAccess = ({
  access,
  onAccess,
  port,
  onPort,
}: {
  readonly access: boolean;
  readonly onAccess: (on: boolean) => Promise<void>;
  readonly port: string;
  readonly onPort: (value: string) => void;
}) => {
  const engine = useEngine();
  const [status, setStatus] = useState<IpadStatus | undefined>(undefined);
  const [devices, setDevices] = useState<ReadonlyArray<IpadDevice>>([]);
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [switching, setSwitching] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const [now, setNow] = useState(() => Date.now());

  const refresh = () => {
    setNow(Date.now());
    void engine.call("ipad.status").then(setStatus, () => undefined);
    void engine.call("ipad.devices").then(({ devices: list }) => setDevices(list), () => undefined);
  };
  useEffect(refresh, []);

  if (status === undefined || !coveredHere(status)) return null;
  const localName = status.localName ?? "";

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

  const exportProfile = () => {
    setExporting(true);
    setError(undefined);
    engine
      .call("ipad.exportProfile")
      .then(() => undefined, (failure: unknown) => setError(messageOf(failure)))
      .finally(() => setExporting(false));
  };

  return (
    <section className="flex flex-col gap-3" data-testid="ipad-section">
      <p className="m-0 text-sm text-(--settings-dialog-description)">Draw on this canvas from your iPad over your home Wi-Fi. Only devices you pair can connect.</p>
      <div className="flex items-center gap-2">
        <Switch id="ipad-access" checked={access} disabled={switching} onCheckedChange={setAccess} />
        <Label htmlFor="ipad-access">iPad access</Label>
      </div>

      {access && (
        <>
          {status.portTaken && (
            <Alert variant="warning" data-testid="ipad-port-taken">
              <CircleAlert />
              <AlertDescription>{takenPortWarning(status.port)}</AlertDescription>
            </Alert>
          )}
          <Address address={deviceAddress(localName, status.port)} />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ipad-port">Port</Label>
            <Input id="ipad-port" font="mono" inputMode="numeric" spellCheck={false} autoComplete="off" value={port} onChange={(event) => onPort(event.target.value)} />
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={exporting} onClick={exportProfile}>
              {exporting ? <Spinner /> : <ShieldCheck />}
              Export iPad profile
            </Button>
            <Button variant="outline" size="sm" disabled={!status.listening} onClick={() => setPairing(true)}>
              <QrCode />
              Pair an iPad
            </Button>
          </div>
          <ol className="m-0 flex list-decimal flex-col gap-1 pl-5 text-xs text-(--settings-dialog-description)" data-testid="ipad-steps">
            {SETUP_STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          {devices.map((device) => (
            <DeviceRow key={device.id} device={device} now={now} confirming={confirming === device.id} onConfirm={setConfirming} onRevoked={refresh} />
          ))}
        </>
      )}
      {error !== undefined && (
        <Alert variant="error">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <PairDialog
        open={pairing}
        title="Pair an iPad"
        testId="ipad"
        start={() => engine.call("ipad.pairStart").then((answer) => ({ code: answer.code, qr: answer.url, expiresAt: answer.expiresAt, hint: "Scan this on the iPad, or open the address and type the code." }))}
        devices={() => engine.call("ipad.devices").then(({ devices: list }) => list)}
        onClose={() => setPairing(false)}
        onPaired={refresh}
      />
    </section>
  );
};
