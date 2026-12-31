import { beforeEach, expect, it, vi } from "vitest";
import { WorkspacePartitioner } from "../src/lib/workspaces";
import Routines from "../src/routines";

const workspaces = [
  { id: "home", name: "Home", default: true },
  { id: "work", name: "Work" },
];
const partitioner = new WorkspacePartitioner(
  workspaces,
  [
    { id: "parent", name: "Parent", workspace_id: "work" },
    { id: "child", name: "Child", parent_id: "parent" },
    { id: "orphan", name: "Orphan", parent_id: "missing" },
  ],
  [],
);
const rules = [
  { id: "Personal", workspace_id: "home" },
  { id: "Business", workspace_id: "work" },
  { id: "Global", workspace_id: null },
  { id: "Nested", project_id: "child" },
  { id: "Missing", project_id: "unknown" },
  { id: "Orphan", project_id: "orphan" },
  { id: "Inaccessible", workspace_id: "foreign" },
  { id: "Deleted", deleted_at: 1 },
].map((r) => ({ ...r, name: r.id }));
const related = rules.map(({ id }) => ({
  id,
  rule_id: id,
  rule_name: id,
  created_at: Date.now(),
  started_at: Date.now(),
}));
const result = { scope: "account", rules, proposals: related, runs: related };
let tab = "rules";
const core = vi.fn();
const selection = vi.fn();
vi.mock("@raycast/api", () => ({
  List: { Dropdown: {} },
  Action: { Style: {} },
  ActionPanel: {},
  Icon: {},
  Color: {},
  Keyboard: { Shortcut: { Common: {} } },
}));
vi.mock("@raycast/utils", () => ({
  useCachedPromise: () => ({ data: result }),
}));
vi.mock("react", () => ({
  useState: () => [tab, vi.fn()],
  useMemo: (fn: () => unknown) => fn(),
}));
vi.mock("../src/api/instance", () => ({
  getExtensionPreferences: () => ({ serverUrl: "https://example.org" }),
}));
vi.mock("../src/lib/cache", () => ({ scopePrefix: () => "account" }));
vi.mock("../src/hooks/useOpenTodoData", () => ({
  useOpenTodoData: () => core(),
}));
vi.mock("../src/hooks/useWorkspace", () => ({
  useActiveWorkspace: () => selection(),
}));

beforeEach(() => {
  result.scope = "account";
  core.mockReturnValue({ data: { workspaces }, partitioner });
  selection.mockReturnValue({ isLoaded: true, activeWorkspace: workspaces[1] });
});

it.each(["rules", "proposals", "runs"])(
  "keeps %s private until both the workspace and account match",
  (section) => {
    tab = section;
    core.mockReturnValueOnce({ isLoading: true });
    const pending = Routines();
    expect(pending.props.isLoading).toBe(true);
    expect(pending.props.children).toBeNull();
    expect(JSON.stringify(pending.props.searchBarAccessory)).not.toContain(
      "(8)",
    );
    selection.mockReturnValueOnce({
      isLoaded: false,
      activeWorkspace: workspaces[0],
    });
    expect(Routines().props.children).toBeNull();
    result.scope = "previous-account";
    expect(Routines().props.children).toBeNull();
    result.scope = "account";
    const titles = () =>
      Routines().props.children.map(
        (row: { props: { title: string } }) => row.props.title,
      );
    expect(titles()).toEqual(["Business", "Global", "Nested"]);
    selection.mockReturnValue({
      isLoaded: true,
      activeWorkspace: workspaces[0],
    });
    expect(titles()).toEqual(["Personal", "Global"]);
  },
);
