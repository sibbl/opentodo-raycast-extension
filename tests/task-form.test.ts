import { beforeEach, describe, expect, it, vi } from "vitest";
import { TaskForm } from "../src/components/TaskForm";
import type { Task } from "../src/api/types";
import { WorkspacePartitioner } from "../src/lib/workspaces";
import { changeField, controls } from "./raycast-ui";
import { taskState } from "./server";

const { client, showToast, pop } = vi.hoisted(() => ({
  client: {
    getMe: vi.fn(),
    createTask: vi.fn(),
    updateTask: vi.fn(),
    isWorkspaceScopedToken: true,
  },
  showToast: vi.fn(),
  pop: vi.fn(),
}));

vi.mock("../src/api/instance", () => ({ getOpenTodoClient: () => client }));
vi.mock("@raycast/utils", () => ({ showFailureToast: vi.fn() }));
vi.mock("@raycast/api", () => ({
  Action: { SubmitForm: "SubmitForm" },
  ActionPanel: "ActionPanel",
  Form: {
    Dropdown: { Item: "Item" },
    TagPicker: { Item: "Tag" },
    DatePicker: { Type: { Date: "date" } },
  },
  Icon: {},
  Toast: { Style: { Failure: "failure", Success: "success" } },
  showToast,
  useNavigation: () => ({ pop }),
}));
const hooks: unknown[] = [];
let index = 0;
vi.mock("react", () => ({
  useState: (value: unknown) => {
    const key = index++;
    if (!(key in hooks)) hooks[key] = value;
    return [
      hooks[key],
      (next: unknown) => {
        hooks[key] = next;
      },
    ];
  },
  useRef: (value: unknown) => (hooks[index++] ??= { current: value }),
  useMemo: (fn: () => unknown) => fn(),
  useEffect: (fn: () => void) => fn(),
}));

const workspaces = [
  { id: "home", name: "Home", default: true },
  { id: "work", name: "Work" },
];

function render(
  overrides: Partial<Parameters<typeof TaskForm>[0]> = {},
  rerender = false,
) {
  if (!rerender) hooks.length = 0;
  index = 0;
  return TaskForm({
    mode: "create",
    initialTitle: "Draft",
    activeWorkspaceId: "work",
    workspaces,
    labels: [],
    sections: [],
    projects: [],
    partitioner: new WorkspacePartitioner(
      overrides.workspaces ?? workspaces,
      [],
      [],
    ),
    ...overrides,
  });
}

function submit(
  overrides: Partial<Parameters<typeof TaskForm>[0]> = {},
  rerender = false,
) {
  const form = render(overrides, rerender);
  const actions = form.props.actions.props.children;
  const submitAction = Array.isArray(actions) ? actions[0] : actions;
  return submitAction.props.onSubmit() as Promise<void>;
}

function edit(task: Task, changes: Record<string, unknown>, refreshed = task) {
  const props = { mode: "edit" as const, task };
  let form = render(props);
  for (const [field, value] of Object.entries(changes)) {
    changeField(form, field, value);
    form = render(props, true);
  }
  return submit({ ...props, task: refreshed }, true);
}

describe("task form placement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.getMe.mockResolvedValue({ encryption: { enabled: false } });
    client.createTask.mockResolvedValue({ id: "one", title: "Draft" });
    client.updateTask.mockResolvedValue({ id: "one", title: "Draft" });
  });

  it("keeps the form open without writing to a fallback while the selection is pending", async () => {
    await submit({ activeWorkspaceId: "home", isLoadingMetadata: true });
    expect(client.createTask).not.toHaveBeenCalled();
    expect(pop).not.toHaveBeenCalled();
    await submit();
    expect(client.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Draft", workspace_id: "work" }),
      expect.anything(),
    );
    expect(pop).toHaveBeenCalledOnce();
  });

  it("does not submit after a failed workspace load or for an unavailable project", async () => {
    await submit({ workspaces: [], metadataError: new Error("Offline") });
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Offline" }),
    );
    await submit({ initialProjectId: "unavailable" });
    expect(client.createTask).not.toHaveBeenCalled();
    expect(pop).not.toHaveBeenCalled();
  });

  it.each(["enc:v1:secret", "enc:v2:secret"])(
    "omits encrypted fields on metadata-only edits (%s)",
    async (ciphertext) => {
      client.getMe.mockResolvedValue({ encryption: { enabled: true } });
      await edit(
        {
          id: "one",
          title: ciphertext,
          description: ciphertext,
          priority: 2,
        },
        { priority: "1" },
      );
      expect(client.updateTask).toHaveBeenCalledOnce();
      const patch = client.updateTask.mock.calls[0][1];
      expect(patch).toEqual({ priority: 1 });
      expect(patch).not.toHaveProperty("title");
      expect(patch).not.toHaveProperty("description");
      expect(JSON.stringify(patch)).not.toContain("[Encrypted]");
    },
  );

  it("edits an untitled task without adding a title or using prefill", async () => {
    await edit({ id: "untitled", priority: 1 }, { priority: "2" });
    expect(client.updateTask).toHaveBeenCalledOnce();
    expect(client.updateTask.mock.calls[0][1].priority).toBe(2);
    expect(client.updateTask.mock.calls[0][1]).not.toHaveProperty("title");
    expect(client.getMe).not.toHaveBeenCalled();
  });

  it("does not reapply the initial clipboard title after submission and re-render", async () => {
    const props = { isRootCommand: true, initialTitle: "Clipboard" };
    await submit(props);
    await submit(props, true);
    await submit(props, true);
    expect(client.createTask).toHaveBeenCalledOnce();
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Title is required" }),
    );
  });

  it("waits for a selection instead of writing to a fallback for an ambiguous preferred name", async () => {
    await submit({ requireWorkspaceChoice: true });
    expect(client.createTask).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Choose a workspace" }),
    );
  });

  it("still permits edits of saved results with unknown placement", async () => {
    const task = { id: "one", title: "Draft", project_id: "proj" };
    const rows = controls(render({ mode: "edit", task }));
    expect(rows.some((r) => r.id === "workspace" || r.id === "project")).toBe(
      false,
    );
    await edit(task, { title: "Edited" });
    expect(client.updateTask.mock.calls[0][1]).toEqual({ title: "Edited" });
  });

  it("never creates a subtask in a fallback workspace when the parent owner is unknown", async () => {
    await submit({ initialParentId: "parent", activeWorkspaceId: "" });
    expect(client.createTask).not.toHaveBeenCalled();
    expect(pop).not.toHaveBeenCalled();
  });

  const original: Task = {
    id: "one",
    task_state: taskState("work"),
    project_id: "p",
    section_id: "s",
    title: "Original",
    description: "Body",
    body_version: "v1",
    priority: 2,
    due: { date: "2026-12-24", time: "15:30", tz: "Europe/Berlin" },
    deadline: "2027-01-03",
    start: "2026-12-12",
    start_time: "08:00",
    day_part: "morning",
    energy: "deep",
    sector: "2026-Q4",
    estimate_minutes: 45,
    recurrence: "every day ",
    labels: ["b", "a"],
    billable: true,
  };

  it("keeps a title-only edit sparse even if the task refreshes as the user types", async () => {
    await edit(
      original,
      { title: "New title" },
      {
        ...original,
        description: "Other device",
        body_version: "v2",
        priority: 1,
        billable: false,
        due: null,
        labels: ["c"],
        project_id: "another",
      },
    );
    expect(client.updateTask.mock.calls[0][1]).toEqual({ title: "New title" });
    expect(client.getMe).toHaveBeenCalledOnce();
  });

  it("preserves the server's minimal energy level during unrelated edits", async () => {
    const task = { ...original, energy: "minimal" as const };
    const form = render({ mode: "edit", task });
    expect(controls(form).some((c) => c.title === "Minimal Energy")).toBe(true);
    await edit(task, { title: "Rename" });
    expect(client.updateTask.mock.calls[0][1]).toEqual({ title: "Rename" });
  });

  it("does not submit a no-op, including missing defaults or a reordered label set", async () => {
    await edit({ id: "empty" }, {});
    await edit(original, { priority: "2", title: "Original" });
    const props = {
      mode: "edit" as const,
      task: original,
      labels: ["a", "b"].map((id) => ({ id, name: id, workspace_id: "work" })),
    };
    changeField(render(props), "labels", ["a", "b"]);
    await submit(props, true);
    expect(client.updateTask).not.toHaveBeenCalled();
    expect(client.getMe).not.toHaveBeenCalled();
    expect(pop).toHaveBeenCalledTimes(3);
  });

  it("uses the original body version, retains unsaved edits on conflict and refuses missing versions", async () => {
    client.updateTask.mockRejectedValueOnce(new Error("body_changed"));
    await edit(
      original,
      { description: "New body" },
      { ...original, body_version: "v2" },
    );
    expect(client.updateTask).toHaveBeenCalledWith(
      "one",
      { description: "New body" },
      { ifMatch: "v1" },
    );
    await edit({ ...original, body_version: null }, { description: "" });
    expect(client.updateTask).toHaveBeenCalledOnce();
    expect(pop).not.toHaveBeenCalled();
  });

  it.each([
    [
      { dueDate: new Date("2026-12-25T12:00:00") },
      { due: { ...original.due, date: "2026-12-25" } },
    ],
    [{ dueTime: "" }, { due: { date: "2026-12-24" } }],
    [{ dueDate: null }, { due: null }],
    [{ deadlineDate: null }, { deadline: null }],
    [{ startTime: "" }, { start_time: null }],
    [{ startMode: "someday" }, { start: "someday", start_time: null }],
    [{ startMode: "none" }, { start: null, start_time: null }],
    [{ dayPart: "evening" }, { evening: true, day_part: null }],
    [{ billable: false }, { billable: false }],
    [
      { energy: "", sector: "", estimate: "" },
      { energy: null, sector: null, estimate_minutes: null },
    ],
    [{ recurrence: "" }, { recurrence: null }],
  ])(
    "sends only the changed value and its required companions for %j",
    async (changes, patch) => {
      await edit(original, changes);
      expect(client.updateTask.mock.calls[0][1]).toEqual(patch);
    },
  );

  it("rechecks encryption for user-entered task text and recurrence", async () => {
    client.getMe.mockResolvedValue({ encryption: { enabled: true } });
    await edit(original, { recurrence: "every Friday" });
    await edit(original, { title: "Private" });
    await edit(original, { description: "Private" });
    expect(client.updateTask).not.toHaveBeenCalled();
    expect(pop).not.toHaveBeenCalled();
  });

  it("keeps the command title on root forms and shows context in pushed forms", () => {
    expect(render({ isRootCommand: true }).props).not.toHaveProperty(
      "navigationTitle",
    );
    expect(render({ mode: "edit", task: original }).props.navigationTitle).toBe(
      "Edit Task · Work",
    );
  });
});
