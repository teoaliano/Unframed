import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { askShell, updateView, useDesktopUpdates } from "./desktopUpdates.ts";
import { SectionHeading } from "./fields.tsx";

export const Updates = () => {
  const state = useDesktopUpdates();
  if (!state) return null;
  const view = updateView(state);
  const checking = state.status === "checking";
  return (
    <section className="flex flex-col gap-2 border-t border-(--settings-dialog-divider) pt-4" aria-label="Updates">
      <SectionHeading>Updates</SectionHeading>
      <p className="m-0 text-sm text-(--settings-dialog-foreground)" data-testid="app-version">
        Unframed {state.currentVersion}
      </p>
      {(view.action || view.line) && (
        <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2">
          {view.action && (
            <Button variant="outline" className="shrink-0" aria-busy={checking || undefined} disabled={checking} onClick={() => view.action && askShell(view.action.kind)}>
              {checking && <Spinner aria-hidden />}
              {view.action.label}
            </Button>
          )}
          {view.line && (
            <p className="m-0 flex items-center gap-1.5 text-xs text-(--settings-dialog-description)" role="status" data-update-status={state.status}>
              {view.busy && <Spinner size="xs" aria-hidden />}
              {view.line}
            </p>
          )}
        </div>
      )}
    </section>
  );
};
