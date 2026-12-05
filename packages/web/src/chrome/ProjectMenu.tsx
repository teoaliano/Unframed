import { UnframedError, type ProjectKind } from "@unframed/contracts";
import { projectSlug, repositoryAlreadyAdded, repositoryNameTaken, repositoryProjectName } from "@unframed/domain";
import { Check, FileText, FolderGit2, FolderSearch, Link, Plus, Wrench } from "lucide-react";
import { useEffect, useState, type FormEvent, type MouseEvent } from "react";
import { useValue } from "tldraw";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Dialog, DialogClose, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuRadioItemIndicator, MenuTrigger } from "~/components/ui/menu";
import { useActivation, useEngine } from "../context.ts";
import { useIsDevice } from "../deviceMode.ts";
import { useFeature } from "../features.ts";
import { refreshRepository, repositoryState } from "../repositories/store.ts";
import { reportState, useReportState } from "../legacy/reportState.ts";
import { announceProjectsChanged, OPEN_PROJECT_LIST, PROJECT_ACTION, type ProjectActionDetail } from "./tabEvents.ts";
import { useActiveProject } from "../project/activation.ts";
import { showError, showNotice } from "../toasts.tsx";
import { copyLink } from "./copyLink.ts";

const messageOf = (error: unknown) => (error instanceof UnframedError || error instanceof Error ? error.message : String(error));

/** Answers the problem to show on the field, or nothing once it is done (having closed the dialog when it should). */
type SubmitName = (name: string, slug: string, close: () => void) => Promise<string | undefined>;

/**
 * The one project name dialog: "New project" (spec 02) and "Rename project" (spec 10), so
 * the two never disagree about what a valid name is. The name is slugged; an empty slug is refused here.
 */
const ProjectNameDialog = ({
  open,
  onOpenChange,
  title,
  action,
  initial,
  submit,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly action: string;
  readonly initial: string;
  readonly submit: SubmitName;
}) => {
  const [name, setName] = useState(initial);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setName(initial);
  }, [open, initial]);

  const close = (next: boolean) => {
    if (!next) {
      setName("");
      setProblem(undefined);
    }
    onOpenChange(next);
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const slug = projectSlug(name);
    if (slug === "") return setProblem("Enter a project name.");
    setBusy(true);
    try {
      const found = await submit(name, slug, () => close(false));
      if (found !== undefined) setProblem(found);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      {/* The popup is the form, so its header, panel and footer stay the popup's own column. */}
      <DialogPopup className="max-w-(--project-dialog-width)" render={<form onSubmit={onSubmit} />}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium text-(--project-dialog-label)">Project name</span>
            <Input
              autoFocus
              placeholder="e.g. product-shots"
              value={name}
              aria-invalid={problem !== undefined || undefined}
              onChange={(event) => {
                setName(event.target.value);
                setProblem(undefined);
              }}
            />
          </label>
          {problem !== undefined && (
            <p role="alert" className="m-0 text-sm text-(--project-dialog-problem-foreground)">
              {problem}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button type="submit" disabled={busy}>
            {action}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
};

/** A destructive confirm: title, description, Cancel and the action. */
const Confirm = ({
  open,
  title,
  description,
  action,
  busy,
  onCancel,
  onConfirm,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly description: string;
  readonly action: string;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) => (
  <AlertDialog open={open} onOpenChange={(next) => !next && onCancel()}>
    <AlertDialogPopup className="max-w-(--project-confirm-dialog-width)">
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
        <Button variant="destructive" disabled={busy} onClick={onConfirm}>
          {action}
        </Button>
      </AlertDialogFooter>
    </AlertDialogPopup>
  </AlertDialog>
);

type Deleting = { readonly project: string; readonly pendingRenders?: number };

export const ProjectMenu = () => {
  const engine = useEngine();
  const activation = useActivation();
  const active = useActiveProject(activation);
  const [projects, setProjects] = useState<ReadonlyArray<string>>([]);
  const [kinds, setKinds] = useState<Readonly<Record<string, ProjectKind>>>({});
  const repositoriesOn = useFeature("repositories");
  const device = useIsDevice();
  const [menuOpen, setMenuOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<string>();
  const [deleting, setDeleting] = useState<Deleting>();
  const [busy, setBusy] = useState(false);
  const imported = useReportState();
  const missing = useValue("repository missing", () => active !== undefined && repositoryState(active).repository.get()?.status === "missing", [active]);

  const refresh = () =>
    engine.call("projects.list").then(
      (answer) => {
        setProjects(answer.projects);
        setKinds(answer.kinds);
        return answer.projects;
      },
      (error: unknown) => {
        showError(`Could not list your projects: ${messageOf(error)}. Reload to try again.`);
        return undefined;
      },
    );

  useEffect(() => {
    if (active !== undefined) void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // Cmd+T and the start state's button open this list (spec 17).
  useEffect(() => {
    const open = () => setMenuOpen(true);
    window.addEventListener(OPEN_PROJECT_LIST, open);
    // A tab's right-click menu asks for Rename or Delete here, so the dialogs live in one place.
    const action = (event: Event) => {
      const { action: kind, name } = (event as CustomEvent<ProjectActionDetail>).detail;
      if (kind === "rename") setRenaming(name);
      else setDeleting({ project: name });
    };
    window.addEventListener(PROJECT_ACTION, action);
    return () => {
      window.removeEventListener(OPEN_PROJECT_LIST, open);
      window.removeEventListener(PROJECT_ACTION, action);
    };
  }, []);

  const create: SubmitName = async (name, slug, close) => {
    try {
      const { projects: listed } = await engine.call("projects.list");
      if (listed.includes(slug)) return `A project named “${slug}” already exists.`;
      const created = await engine.call("projects.create", { name });
      close();
      await activation.activate(created.name);
    } catch (error) {
      if (error instanceof UnframedError && error.code === "conflict") return `A project named “${slug}” already exists.`;
      if (error instanceof UnframedError && error.code === "bad_request") return error.message;
      showError(`Could not open “${slug}”: ${messageOf(error)}`);
    }
    return undefined;
  };

  const addRepository = async () => {
    try {
      const { path } = await engine.call("repositories.pickFolder");
      if (path === "") return;
      const added = await engine.call("repositories.add", { path });
      const folderName = repositoryProjectName(added.repository.root);
      if (added.existing) showNotice(repositoryAlreadyAdded(added.name), "info");
      else if (added.name !== folderName) showNotice(repositoryNameTaken(added.name, folderName), "info");
      if (added.uncommitted && !added.existing) showNotice("Uncommitted changes in your checkout are not carried into Instances.", "info");
      await activation.activate(added.name);
    } catch (error) {
      showError(messageOf(error));
    }
  };

  const locateRepository = async (project: string) => {
    try {
      const { path } = await engine.call("repositories.pickFolder");
      if (path === "") return;
      const { repository } = await engine.call("repositories.locate", { project, path });
      repositoryState(project).repository.set(repository);
      showNotice(`Found the Repository at ${repository.root}.`, "info");
    } catch (error) {
      showError(messageOf(error));
    }
  };

  const runSetup = async (project: string) => {
    try {
      const { chatId } = await engine.call("repositories.setup", { project });
      await refreshRepository(engine, project);
      showNotice(chatId === null ? "Setup needs Claude or Codex: set one up in Settings, then run Setup again." : "Setup is running in a new chat.", "info");
    } catch (error) {
      showError(messageOf(error));
    }
  };

  const rename: SubmitName = async (name, slug, close) => {
    const from = renaming;
    if (from === undefined) return undefined;
    if (slug === from) {
      close();
      return undefined;
    }
    try {
      // The open canvas's edits reach the engine before its room closes for the rename.
      if (from === active) await activation.settle();
      const renamed = await engine.call("projects.rename", { name: from, to: name });
      close();
      setProjects((current) => [...current.map((project) => (project === from ? renamed.name : project))].sort());
      setKinds(({ [from]: kind, ...rest }) => (kind === undefined ? rest : { ...rest, [renamed.name]: kind }));
      activation.renameTab(from, renamed.name);
      announceProjectsChanged();
      if (from === active) await activation.activate(renamed.name, { reveal: false });
    } catch (error) {
      return messageOf(error);
    }
    return undefined;
  };

  /**
   * After a delete: the project leaves the list; an active one gives way to the first left,
   * or a new `default`, mounted afresh since the new one may have the old one's name.
   */
  const deleted = async (project: string) => {
    setDeleting(undefined);
    setProjects((current) => current.filter((each) => each !== project));
    announceProjectsChanged();
    // The deleted project's tab leaves the strip; an active one gives way to its neighbour (spec 17).
    if (project === active) await activation.closeTab(project);
    else activation.forgetTab(project);
    const left = await refresh();
    // The last project in the folder is gone: a new default replaces it, as spec 10 says.
    if (left !== undefined && left.length === 0 && activation.tabState().order.length === 0) {
      const created = await engine.call("projects.create", { name: "default" }).catch(() => undefined);
      if (created !== undefined) {
        announceProjectsChanged();
        await activation.activate(created.name, { reveal: false });
      }
    }
  };

  const remove = async (confirmRenders: boolean) => {
    const target = deleting;
    if (target === undefined || busy) return;
    setBusy(true);
    try {
      if (target.project === active) await activation.settle();
      await engine.call("projects.delete", { name: target.project, ...(confirmRenders ? { confirmRenders: true } : {}) });
      await deleted(target.project);
    } catch (error) {
      const pendingRenders = error instanceof UnframedError && error.code === "conflict" ? error.details?.pendingRenders : undefined;
      if (typeof pendingRenders === "number" && !confirmRenders) setDeleting({ project: target.project, pendingRenders });
      else {
        setDeleting(undefined);
        showError(messageOf(error));
      }
    } finally {
      setBusy(false);
    }
  };


  const renders = deleting?.pendingRenders ?? 0;

  return (
    <>
      <Menu
        open={menuOpen}
        onOpenChange={(open) => {
          setMenuOpen(open);
          if (open) void refresh();
        }}
      >
        <MenuTrigger aria-label="All projects" render={<Button variant="ghost" size="icon-xs" />}>
          <Plus aria-hidden />
        </MenuTrigger>
        <MenuPopup sideOffset={8} align="end" className="min-w-(--project-menu-width)">
          {/* The current project is the kit's checked radio item: its check and its tint. */}
          <MenuRadioGroup value={active ?? ""}>
            {projects.map((project) => (
              <MenuRadioItem key={project} value={project} closeOnClick data-active={project === active ? "true" : undefined} data-kind={kinds[project] ?? "whiteboard"} onClick={() => void activation.activate(project)}>
                <span className="flex min-w-0 items-center gap-2">
                  <span className="flex size-4 shrink-0 items-center justify-center">
                    <MenuRadioItemIndicator>
                      <Check aria-label="Active" />
                    </MenuRadioItemIndicator>
                  </span>
                  <span className="min-w-0 flex-1 truncate">{project}</span>
                  {kinds[project] === "repository" && <FolderGit2 aria-label="Repository" className="shrink-0" />}
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
          {imported.project === active && imported.report !== null && (
            <MenuItem onClick={() => reportState.open()}>
              <FileText aria-hidden />
              Import report
            </MenuItem>
          )}
          {active !== undefined && (
            <MenuItem onClick={() => void copyLink({ kind: "project", project: active })}>
              <Link aria-hidden />
              Copy link
            </MenuItem>
          )}
          <MenuItem onClick={() => setCreating(true)}>
            <Plus aria-hidden />
            {repositoriesOn ? "New Whiteboard" : "Add project"}
          </MenuItem>
          {repositoriesOn && !device && active !== undefined && kinds[active] === "repository" && missing && (
            <MenuItem onClick={() => void locateRepository(active)}>
              <FolderSearch aria-hidden />
              Locate Repository…
            </MenuItem>
          )}
          {repositoriesOn && active !== undefined && kinds[active] === "repository" && !missing && (
            <MenuItem onClick={() => void runSetup(active)}>
              <Wrench aria-hidden />
              Run Setup again
            </MenuItem>
          )}
          {repositoriesOn && !device && (
            <MenuItem onClick={() => void addRepository()}>
              <FolderGit2 aria-hidden />
              Add Repository…
            </MenuItem>
          )}
        </MenuPopup>
      </Menu>
      <ProjectNameDialog open={creating} onOpenChange={setCreating} title="New project" action="Create" initial="" submit={create} />
      <ProjectNameDialog
        open={renaming !== undefined}
        onOpenChange={(open) => !open && setRenaming(undefined)}
        title="Rename project"
        action="Rename"
        initial={renaming ?? ""}
        submit={rename}
      />
      <Confirm
        open={deleting !== undefined && deleting.pendingRenders === undefined}
        title="Delete project?"
        description={`This permanently removes "${deleting?.project ?? ""}" and its generated images. This can't be undone.`}
        action="Delete project"
        busy={busy}
        onCancel={() => setDeleting(undefined)}
        onConfirm={() => void remove(false)}
      />
      <Confirm
        open={deleting?.pendingRenders !== undefined}
        title="Stop renders and delete?"
        description={`This stops tracking ${renders} video render${renders === 1 ? "" : "s"}. They may still complete upstream, but their results will not be saved here.`}
        action="Stop renders and delete"
        busy={busy}
        onCancel={() => setDeleting(undefined)}
        onConfirm={() => void remove(true)}
      />
    </>
  );
};
