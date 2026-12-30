import { expect, it, vi } from "vitest";
import { changedText } from "../src/lib/e2ee";
import { taskState } from "./server";
import NotesCommand from "../src/notes";
import { WorkspacePartitioner } from "../src/lib/workspaces";

vi.mock("@raycast/api", () => ({
  Action: { Style: {} },
  ActionPanel: {},
  Icon: {},
  Color: {},
  Keyboard: { Shortcut: { Common: {} } },
  List: { Dropdown: {}, Item: { Detail: { Metadata: {} } } },
}));
vi.mock("@raycast/utils", () => ({}));
vi.mock("react", () => ({
  useMemo: (fn: () => unknown) => fn(),
  useState: (value: unknown) => [value, vi.fn()],
}));
vi.mock("../src/api/instance", () => ({
  getExtensionPreferences: () => ({ serverUrl: "https://todo.example" }),
}));
vi.mock("../src/lib/ui", () => ({
  commandShortcut: vi.fn(),
  shortcutLabels: {},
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
  ...sources.map((source) => ({ ...source, title: source.id + " note" })),
];

vi.mock("../src/hooks/useWorkspace", () => ({
  useWorkspaceSelection: () => ({
    selection: { id: "work" },
    resolve: () => ({ activeWorkspace: workspaces[1], selectedId: "work" }),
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
