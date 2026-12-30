import { expect, it, vi } from "vitest";
import { changedText } from "../src/lib/e2ee";
import { taskState } from "./server";
import NotesCommand from "../src/notes";
import { getLocalToday } from "../src/lib/dates";
import { WorkspacePartitioner } from "../src/lib/workspaces";

const { push, fresh, confirm, revalidate, failure, client } = vi.hoisted(
  () => ({
    push: vi.fn(),
    fresh: vi.fn(),
    confirm: vi.fn(),
    revalidate: vi.fn(),
    failure: vi.fn(),
    client: {
      scope: "connection",
      listNotes: vi.fn(),
      getOrCreateDailyNote: vi.fn(),
      createNote: vi.fn(),
    },
  }),
);

vi.mock("@raycast/api", () => ({
  Action: { Style: {} },
  ActionPanel: {},
  Icon: {},
  Color: {},
  Keyboard: { Shortcut: { Common: {} } },
  useNavigation: () => ({ push }),
  List: { Dropdown: {}, Item: { Detail: { Metadata: {} } } },
}));
vi.mock("@raycast/utils", () => ({ showFailureToast: failure }));
vi.mock("react", () => ({
  useMemo: (fn: () => unknown) => fn(),
  useState: (value: unknown) => [value, vi.fn()],
}));
vi.mock("../src/api/instance", () => ({
  getOpenTodoClient: () => client,
  getExtensionPreferences: () => ({ serverUrl: "https://todo.example" }),
}));
vi.mock("../src/lib/ui", () => ({
  commandShortcut: vi.fn(),
  confirmDailyCreation: confirm,
  shortcutLabels: {},
}));
vi.mock("../src/hooks/useWorkspaceMetadata", () => ({
  fetchWorkspaceMetadata: fresh,
}));
vi.mock("../src/components/OpenTodoErrorView", () => ({}));
vi.mock("../src/components/WorkspaceFeatureDisabledView", () => ({}));
vi.mock("../src/components/WorkspaceSwitcherAction", () => ({
  WorkspaceSwitcherAction: "WorkspaceSwitcher",
}));

const workspaces = [
  { id: "home", name: "Home", default: true },
  { id: "work", name: "Work" },
];
const description = "[Target](?note=target)";
const sources = workspaces.map(({ id }) => ({
  id,
  workspace_id: id,
  description,
}));
const projects = sources.map((source) => ({
  ...source,
  name: source.id + " project",
}));
const notes = [
  { id: "target", title: "Target", workspace_id: "work" },
  { id: "untitled", description: "Body only", workspace_id: "work" },
  ...sources.map((source) => ({ ...source, title: source.id + " note" })),
];

vi.mock("../src/hooks/useWorkspace", () => ({
  useWorkspaceSelection: () => ({
    selection: { id: "work" },
    resolve: () => ({
      isLoaded: true,
      activeWorkspace: workspaces[1],
      selectedId: "work",
    }),
  }),
}));
vi.mock("../src/hooks/useOpenTodoData", () => ({
  useOpenTodoData: ({ workspace }: { workspace?: { id?: string } }) => {
    const tasks = sources
      .filter(
        (source) => !workspace?.id || source.workspace_id === workspace.id,
      )
      .map((source) => ({
        ...source,
        title: source.id + " task",
        task_state: taskState(source.id),
      }));
    return {
      revalidate,
      data: { workspaces, notes, projects, tasks, labels: [] },
      partitioner: new WorkspacePartitioner(workspaces, projects, tasks),
    };
  },
}));

it("keeps notes, project and task backlinks inside the selected workspace", () => {
  const rows = NotesCommand().props.children;
  const target = rows.find((row: { key: string }) => row.key === "target");
  const preview = target.props.detail.props.markdown;
  expect(preview).toContain("work task");
  expect(preview).toContain("work project");
  expect(preview).toContain("work note");
  expect(preview).not.toContain("home");
});

it("displays an untitled note and omits the fallback label on edit", () => {
  const rows = NotesCommand().props.children;
  const row = rows.find((item: { key: string }) => item.key === "untitled");
  expect(row.props.title).toBe("Untitled Note");
  expect(row.props.detail.props.markdown).toContain("# Untitled Note");
  expect(row.props.detail.props.markdown).toContain("Body only");
  expect(changedText({ description: "Body only" }, "", "Updated")).toEqual({
    description: "Updated",
  });
});

it("writes only changed, readable fields of a task or note", () => {
  expect(
    changedText(
      { title: "enc:v1:a", description: "old" },
      "[Encrypted]",
      "new",
    ),
  ).toEqual({ description: "new" });
  expect(
    changedText(
      { title: "old", description: "enc:v2:b" },
      " new ",
      "[Encrypted]",
    ),
  ).toEqual({ title: "new" });
  expect(
    changedText({ title: "Title", description: "Body" }, "Title", ""),
  ).toEqual({ description: "" });
  expect(changedText({ title: "Title " }, "Title ", "")).toEqual({});
});

it("opens the server's daily note in the edit form after confirmation", async () => {
  const day = getLocalToday();
  const note = {
    id: "daily",
    day,
    title: day,
    description: "Plan",
    body_version: "v1",
    project_id: "work",
  };
  fresh.mockResolvedValue({
    me: { encryption: { enabled: false } },
    workspaces,
    projects,
  });
  client.listNotes.mockResolvedValue([]);
  client.getOrCreateDailyNote.mockResolvedValue(note);
  confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const section =
    NotesCommand().props.children[0].props.actions.props.children[0];
  const daily = section.props.children.at(-1);
  await daily.props.onAction();
  expect(client.getOrCreateDailyNote).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
  await daily.props.onAction();
  expect(fresh).toHaveBeenCalledWith(client.scope);
  expect(client.getOrCreateDailyNote).toHaveBeenCalledWith(day);
  expect(client.createNote).not.toHaveBeenCalled();
  expect(push.mock.calls[0][0].props).toMatchObject({ mode: "edit", note });
  expect(revalidate).toHaveBeenCalledOnce();
  expect(failure).not.toHaveBeenCalled();
  fresh.mockResolvedValue({ workspaces: [workspaces[0]], projects: [] });
  await daily.props.onAction();
  expect(failure).toHaveBeenCalledOnce();
  expect(push).toHaveBeenCalledOnce();
  expect(client.getOrCreateDailyNote).toHaveBeenCalledOnce();
});
