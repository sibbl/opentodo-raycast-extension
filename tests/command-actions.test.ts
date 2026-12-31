import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../src/api/types";
import { TaskListItem } from "../src/components/TaskListItem";
import Habits from "../src/habits";
import MyTasks from "../src/my-tasks";
import Notes from "../src/notes";
import Objectives from "../src/objectives";
import Projects from "../src/projects";
import Search from "../src/search";
import SwitchWorkspace from "../src/switch-workspace";
import { WorkspacePartitioner } from "../src/lib/workspaces";
import { changeField, controls, pushedView } from "./raycast-ui";
import { taskState } from "./server";

const client = {
  getMe: vi.fn(),
  createTask: vi.fn(),
  createProject: vi.fn(),
  createSection: vi.fn(),
  createWorkspace: vi.fn(),
  createLabel: vi.fn(),
  createView: vi.fn(),
  createComment: vi.fn(),
  createObjective: vi.fn(),
  logHabit: vi.fn(),
  updateTask: vi.fn(),
  getRunningTimeEntry: vi.fn(),
  startTimer: vi.fn(),
  isWorkspaceScopedToken: false,
};
const workspaces = [
  { id: "home", name: "Home", default: true },
  { id: "work", name: "Work" },
];
const projects = [{ id: "p", name: "Project", workspace_id: "work" }];
const tasks = [{ id: "habit", habit: true, task_state: taskState("work") }];
const partitioner = new WorkspacePartitioner(workspaces, projects, tasks);
const workspace = {
  activeWorkspace: workspaces[1],
  selectedId: "work",
  isLoaded: true,
  setActiveWorkspace: vi.fn(),
};
const refresh = vi.fn();
const failure = vi.fn();
const { confirm, toast } = vi.hoisted(() => ({
  confirm: vi.fn(),
  toast: vi.fn(),
}));
const hooks: unknown[] = [];
let index = 0;

vi.mock("react", () => ({
  useMemo: (fn: () => unknown) => fn(),
  useEffect: vi.fn(),
  useState: (initial: unknown) => {
    const key = index++;
    if (!(key in hooks)) hooks[key] = initial;
    return [
      hooks[key],
      (value: unknown) => {
        hooks[key] = value;
      },
    ];
  },
}));
vi.mock("@raycast/api", () => ({
  List: { Dropdown: {}, Item: { Detail: { Metadata: { TagList: {} } } } },
  Detail: { Metadata: { TagList: {} } },
  Form: { Dropdown: {}, DatePicker: { Type: {} } },
  Action: { Style: {} },
  Alert: { ActionStyle: {} },
  confirmAlert: confirm,
  ActionPanel: {},
  Icon: {},
  Color: {},
  Keyboard: { Shortcut: { Common: {} } },
  Toast: { Style: {} },
  showToast: toast,
  getPreferenceValues: () => ({}),
  useNavigation: () => ({ pop: vi.fn() }),
}));
vi.mock("@raycast/utils", () => ({
  createDeeplink: vi.fn(),
  showFailureToast: (...args: unknown[]) => failure(...args),
  useCachedPromise: () => ({ revalidate: refresh }),
}));
vi.mock("../src/api/instance", () => ({
  getExtensionPreferences: () => ({ serverUrl: "https://example.org" }),
  getOpenTodoClient: () => client,
  celebrateIfEnabled: vi.fn(),
}));
vi.mock("../src/lib/cache", () => ({
  scopePrefix: () => "scope",
  clearLegacyCaches: vi.fn(),
}));
vi.mock("../src/hooks/useOpenTodoData", () => ({
  useOpenTodoData: () => ({
    data: {
      workspaces,
      projects,
      tasks,
      notes: [],
      labels: [],
      sections: [],
      views: [],
      me: { encryption: { enabled: false } },
    },
    partitioner,
    revalidate: refresh,
  }),
}));
vi.mock("../src/hooks/useWorkspace", () => ({
  useWorkspaceSelection: () => ({ selection: {}, resolve: () => workspace }),
  useFocusedTaskId: () => ({}),
  useActiveWorkspace: () => workspace,
}));
vi.mock("../src/hooks/useHabits", () => ({
  useHabits: () => ({
    today: "2026-12-24",
    records: new Map(),
    revalidate: refresh,
    habits: [{ id: "habit", untrusted_text: { title: "Walk" } }],
  }),
}));
vi.mock("../src/hooks/useTaskLists", () => ({
  useTaskLists: () => ({ revalidate: refresh }),
}));
vi.mock("../src/hooks/useMenuBarConfig", () => ({
  triggerMenuBarRefresh: vi.fn(),
}));

function row(task: Task, snapshot: Task[] = []) {
  return TaskListItem({
    task,
    allTasks: snapshot,
    workspaces,
    projects,
    selectedWorkspaceId: "home",
    sections: [],
    labels: [],
    fields: [],
    runningEntry: null,
    partitioner: new WorkspacePartitioner(workspaces, projects, snapshot),
    onSelectWorkspace: vi.fn(),
    onRefresh: refresh,
  });
}

function comments() {
  const detail = pushedView(row({ id: "one" }), "View Task Details")();
  return pushedView(detail, "Comments")();
}

function enterText(
  command: () => unknown,
  action: string,
  field: string,
  value: string,
) {
  const view = pushedView(command(), action);
  hooks.length = 0;
  index = 0;
  changeField(view(), field, value);
  index = 0;
  const submit = controls(view()).find((c) => c.onSubmit)?.onSubmit;
  if (!submit) throw new Error(`Missing submit action: ${action}`);
  return submit;
}

beforeEach(() => {
  vi.resetAllMocks();
  hooks.length = 0;
  index = 0;
  client.isWorkspaceScopedToken = false;
  workspace.isLoaded = true;
});

const myTasks = () => MyTasks({} as Parameters<typeof MyTasks>[0]);
const habits = () => Habits({} as Parameters<typeof Habits>[0]);

it.each([myTasks, Notes, Search, Projects, habits, Objectives])(
  "hides fallback workspace rows and actions while the selection loads in %s",
  (command) => {
    workspace.isLoaded = false;
    const list = command();
    expect(list.props.isLoading).toBe(true);
    expect(list.props.children).toBeNull();
    expect(JSON.stringify(list.props.searchBarAccessory)).not.toContain(
      '"Project"',
    );
  },
);

describe("plaintext writes from Raycast forms", () => {
  it.each([
    [myTasks, "Log a Win", "title", client.createTask],
    [myTasks, "Create Label", "name", client.createLabel],
    [myTasks, "Create Saved Filter", "name", client.createView],
    [habits, "Create New Habit", "title", client.createTask],
    [habits, "Log with Check-In", "note", client.logHabit],
    [Projects, "Create Project", "name", client.createProject],
    [Projects, "Create Section", "name", client.createSection],
    [SwitchWorkspace, "Create New Workspace", "name", client.createWorkspace],
    [Objectives, "Add Objective", "title", client.createObjective],
    [comments, "Add Comment", "body", client.createComment],
  ] as const)(
    "checks the current account before %s / %s",
    async (command, title, field, write) => {
      const submit = enterText(command, title, field, "private text");
      client.getMe
        .mockResolvedValueOnce({ encryption: { enabled: true } })
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce({ encryption: { enabled: false } });
      for (let i = 0; i < 3; i++) await submit();
      expect(failure).toHaveBeenCalledTimes(3);
      expect(write).not.toHaveBeenCalled();
      write.mockResolvedValue({ id: "created", name: "Created" });
      await submit();
      expect(client.getMe).toHaveBeenCalledTimes(4);
      expect(write).toHaveBeenCalledOnce();
      expect(JSON.stringify(write.mock.calls)).toContain("private text");
      expect(failure).toHaveBeenCalledTimes(3);
    },
  );

  it("allows a check-in without transmitting an empty note", async () => {
    client.getMe.mockResolvedValue({ encryption: { enabled: true } });
    await enterText(habits, "Log with Check-In", "note", "   ")();
    expect(client.logHabit).toHaveBeenCalledOnce();
    expect(client.logHabit.mock.calls[0][1]).not.toHaveProperty("note");
    expect(failure).not.toHaveBeenCalled();
  });

  it("does not pass arbitrary check-in text through the date field", async () => {
    await enterText(habits, "Log with Check-In", "date", "private text")();
    expect(client.logHabit).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledOnce();
  });

  it("masks ciphertext in a success toast", async () => {
    client.getMe.mockResolvedValue({ encryption: { enabled: false } });
    await enterText(myTasks, "Create Label", "name", "enc:v2:secret")();
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Created label @[Encrypted]" }),
    );
  });
});

it.each(["list", "detail"])(
  "asks before replacing a hidden timer from the task %s",
  async (view) => {
    const task = {
      id: "new",
      title: "New task",
      task_state: taskState("work"),
    };
    const item = row(task, [task]);
    const root =
      view === "detail" ? pushedView(item, "View Task Details")() : item;
    client.getRunningTimeEntry.mockResolvedValue({
      entry: { id: "hidden", taskId: "other", startedAt: 1 },
    });
    confirm.mockResolvedValue(false);
    await controls(root)
      .find((c) => c.title === "Start Time Tracker")
      ?.onAction?.();
    expect(confirm).toHaveBeenCalledOnce();
    expect(client.startTimer).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();
  },
);

describe("task move actions", () => {
  const live = { id: "new", title: "New task", project_id: "p" };
  it("can render a live row with OpenTodo’s minimal energy level", () => {
    const item = row({ ...live, energy: "minimal" });
    expect(item.props.accessories).toContainEqual(
      expect.objectContaining({ tooltip: "Minimal energy" }),
    );
  });
  it.each(
    [
      [],
      [{ ...live, task_state: taskState("unavailable") }],
      [{ ...live, project_id: "old", task_state: taskState("home") }],
      [{ ...live, parent_id: "old", task_state: taskState("home") }],
      [{ ...live, workspace_id: "old", task_state: taskState("home") }],
    ].map((snapshot) => ({ snapshot })),
  )(
    "hides both moves until ownership is resolved for $snapshot",
    async ({ snapshot }) => {
      const actions = controls(row(live, snapshot));
      expect(
        actions.some(
          (a) =>
            a.title === "Inbox" ||
            a.title === "Move to Project" ||
            a.title === "Move to Workspace (Inbox)",
        ),
      ).toBe(false);
      await actions
        .find((a) => a.title === "Refresh to Resolve Task Workspace")
        ?.onAction?.();
      expect(refresh).toHaveBeenCalledOnce();
      expect(client.updateTask).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["work", false, "work"],
    ["home", true, "home"],
    ["home", false, null],
  ] as const)(
    "sends the resolved %s Inbox for scoped=%s",
    async (owner, scoped, expected) => {
      client.isWorkspaceScopedToken = scoped;
      const actions = controls(
        row(live, [{ ...live, task_state: taskState(owner) }]),
      );
      await actions.find((a) => a.title === "Inbox")?.onAction?.();
      expect(client.updateTask).toHaveBeenCalledWith(live.id, {
        project_id: null,
        section_id: null,
        workspace_id: expected,
      });
    },
  );
});
