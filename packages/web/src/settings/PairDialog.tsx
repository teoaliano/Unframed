import { CircleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { showNotice } from "../toasts.tsx";

const POLL_MS = 1000;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const countdownText = (expiresAt: string, now: number): string => {
  const left = Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left`;
};

export interface PairingStart {
  readonly code: string;
  readonly qr: string;
  readonly hint: string;
  readonly expiresAt: string;
}

export const PairDialog = ({
  open,
  title,
  testId,
  start,
  devices,
  onClose,
  onPaired,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly testId: string;
  readonly start: () => Promise<PairingStart>;
  readonly devices: () => Promise<ReadonlyArray<{ readonly id: string; readonly name: string }>>;
  readonly onClose: () => void;
  readonly onPaired: () => void;
}) => {
  const [started, setStarted] = useState<PairingStart | undefined>(undefined);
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
    start().then(
      (answer) => {
        if (!live) return;
        setStarted(answer);
        void QRCode.toDataURL(answer.qr, { margin: 1, width: 220 }).then((data) => live && setImage(data));
      },
      (failure: unknown) => live && setError(messageOf(failure)),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open || started === undefined) return;
    const known = new Set<string>();
    let first = true;
    const tick = () => {
      setNow(Date.now());
      void devices().then((list) => {
        if (first) {
          for (const device of list) known.add(device.id);
          first = false;
          return;
        }
        const paired = list.find((device) => !known.has(device.id));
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
  }, [open, started]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPopup className="max-w-(--ipad-pair-dialog-width)" data-testid={`${testId}-pair-dialog`}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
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
                <p className="m-0 text-center text-sm text-(--ipad-pair-dialog-description)">{started.hint}</p>
                {image !== undefined && <img src={image} alt="Pairing code" width={220} height={220} className="rounded-lg border border-(--ipad-pair-dialog-qr-border)" data-testid={`${testId}-qr`} />}
                <p className="m-0 font-mono text-3xl tracking-[0.3em] text-(--ipad-pair-dialog-code-foreground)" data-testid={`${testId}-code`}>
                  {started.code}
                </p>
                <p className="m-0 text-xs text-(--ipad-pair-dialog-description)" data-testid={`${testId}-countdown`}>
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
