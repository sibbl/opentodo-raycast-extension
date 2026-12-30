import { beforeEach, describe, expect, it, vi } from "vitest";
import { ServerUpdateRequiredError } from "../src/api/errors";
import { getLocalToday } from "../src/lib/dates";
import completeTask from "../src/tools/complete-task";
import createNote, {
  confirmation as confirmNote,
} from "../src/tools/create-note";
import createTask from "../src/tools/create-task";
import logHabit from "../src/tools/log-habit";
import manageTimer, {
  confirmation as confirmTimer,
} from "../src/tools/manage-timer";
import updateTask, {
  confirmation as confirmUpdate,
} from "../src/tools/update-task";

const client = vi.hoisted(() => ({
  getTask: vi.fn(),
  updateTask: vi.fn(),
  createTask: vi.fn(),
  getMe: vi.fn(),
  listWorkspaces: vi.fn(),
  listProjects: vi.fn(),
  listLabels: vi.fn(),
  listNotes: vi.fn(),
  getOrCreateDailyNote: vi.fn(),
  isWorkspaceScopedToken: false,
  appendNote: vi.fn(),
  createNote: vi.fn(),
  startTimer: vi.fn(),
  logHabit: vi.fn(),
  parseQuickAdd: vi.fn(),
}));

vi.mock("../src/hooks/useMenuBarConfig", () => ({
  triggerMenuBarRefresh: vi.fn(),
}));
vi.mock("../src/api/instance", () => ({ getOpenTodoClient: () => client }));
vi.mock("../src/tools/get-workspaces", () => ({
  resolveToolWorkspace: async () => ({ id: "work", name: "Work" }),
}));

describe("task tools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    client.isWorkspaceScopedToken = false;
    client.updateTask.mockResolvedValue({ id: "one" });
    client.getMe.mockResolvedValue({ encryption: { enabled: false } });
    client.listWorkspaces.mockResolvedValue([{ id: "work", name: "Work" }]);
    client.listProjects.mockResolvedValue([]);
    client.listLabels.mockResolvedValue([]);
    client.createTask.mockResolvedValue({ id: "one" });
  });

  it.each([{ encryption: { enabled: true } }, {}])(
    "blocks all AI text writes before parsing or posting when encryption is enabled or unknown (%j)",
    async (me) => {
      client.getMe.mockResolvedValue(me);
      client.getTask.mockResolvedValue({ title: "Work", body_version: "0" });
      for (const operation of [
        () => createTask({ text: "Private" }),
        () => createTask({ text: "Private", rawTitle: true }),
        () => createNote({ title: "Private" }),
        () => createNote({ title: "Daily", body: "Private", isDaily: true }),
        () => updateTask({ taskId: "one", title: "Private" }),
        () => updateTask({ taskId: "one", description: "" }),
        () => manageTimer({ action: "start", taskId: "one", note: "Private" }),
        () => logHabit({ habitId: "one", note: "Private" }),
      ])
        await expect(operation()).rejects.toThrow(/encrypt/i);
      for (const write of [
        client.createTask,
        client.parseQuickAdd,
        client.createNote,
        client.appendNote,
        client.getOrCreateDailyNote,
        client.startTimer,
        client.logHabit,
        client.updateTask,
      ])
        expect(write).not.toHaveBeenCalled();
      await updateTask({ taskId: "one", priority: 2 });
      expect(client.updateTask).toHaveBeenCalledWith("one", { priority: 2 });
    },
  );

  it("never edits a previously encrypted field even if the account now allows plaintext", async () => {
    client.getTask.mockResolvedValue({
      title: "enc:v1:t",
      description: "enc:v2:d",
      body_version: "0",
    });
    await expect(
      updateTask({ taskId: "one", title: "Changed" }),
    ).rejects.toThrow(/encrypt/i);
    await expect(
      updateTask({ taskId: "one", description: "" }),
    ).rejects.toThrow(/encrypt/i);
    client.listNotes.mockResolvedValue([
      {
        id: "n",
        day: getLocalToday(),
        workspace_id: "work",
        description: "enc:v2:d",
      },
    ]);
    await expect(
      createNote({ title: "Daily", isDaily: true, body: "Append" }),
    ).rejects.toThrow(/encrypt/i);
    expect(client.updateTask).not.toHaveBeenCalled();
    expect(client.appendNote).not.toHaveBeenCalled();
  });

  it("requires a fresh body version before replacing or clearing a task description", async () => {
    client.getTask
      .mockResolvedValueOnce({ title: "Task" })
      .mockResolvedValueOnce({ body_version: "0" })
      .mockResolvedValueOnce({ body_version: "newer" });
    await expect(
      updateTask({ taskId: "one", description: "new" }),
    ).rejects.toThrow(/update your opentodo/i);
    expect(client.updateTask).not.toHaveBeenCalled();
    await updateTask({ taskId: "one", description: "new" });
    expect(client.updateTask).toHaveBeenLastCalledWith(
      "one",
      { description: "new" },
      { ifMatch: "0" },
    );
    await updateTask({ taskId: "one", description: "" });
    expect(client.updateTask).toHaveBeenLastCalledWith(
      "one",
      { description: "" },
      { ifMatch: "newer" },
    );
  });

  it("explains destructive task changes and timer replacement before confirmation", async () => {
    const message = (
      await confirmUpdate({
        taskId: "one",
        title: "New title",
        description: "",
        dueDate: "",
        deadline: "",
        start: "someday",
        priority: 1,
      })
    )?.message;
    for (const change of [
      "New title",
      "Clear description",
      "Clear due date and time",
      "Clear deadline",
      "clear start time",
      "P1",
    ])
      expect(message).toContain(change);
    expect(
      (await confirmTimer({ action: "start", taskId: "one" }))?.message,
    ).toMatch(/stop any running timer/i);
    expect(await confirmTimer({ action: "status" })).toBeUndefined();
  });

  it("rejects no-op edits and empty appends without reporting a successful write", async () => {
    client.listNotes.mockResolvedValue([
      { id: "n", day: getLocalToday(), workspace_id: "work" },
    ]);
    for (const body of [undefined, "  "])
      await expect(
        createNote({ title: "Daily", isDaily: true, body }),
      ).rejects.toThrow(/body to append/i);
    await expect(updateTask({ taskId: "one" })).rejects.toThrow(/change/i);
    await expect(updateTask({ taskId: "one", priority: 99 })).rejects.toThrow(
      /priority/i,
    );
    expect(client.updateTask).not.toHaveBeenCalled();
    expect(client.createNote).not.toHaveBeenCalled();
    expect(client.appendNote).not.toHaveBeenCalled();
  });

  it("uses the server daily note and appends without replacing its template", async () => {
    const day = getLocalToday();
    client.listNotes.mockResolvedValue([]);
    client.listProjects.mockResolvedValue([
      { id: "child", parent_id: "root" },
      { id: "root", workspace_id: "work" },
    ]);
    client.getOrCreateDailyNote.mockResolvedValue({
      id: "daily",
      day,
      title: day,
      description: "Template",
      project_id: "child",
    });
    const input = { title: "Ignored", body: "Entry", isDaily: true };
    expect((await confirmNote(input))?.message).toMatch(/create or restore/i);
    await expect(createNote(input)).resolves.toMatchObject({
      id: "daily",
      day,
      title: day,
      appended: true,
    });
    expect(client.getOrCreateDailyNote).toHaveBeenCalledWith(day);
    expect(client.createNote).not.toHaveBeenCalled();
    expect(client.appendNote).toHaveBeenCalledWith("daily", "Entry");
    await expect(
      createNote({ ...input, body: undefined }),
    ).resolves.toMatchObject({ id: "daily", appended: false });
    expect(client.appendNote).toHaveBeenCalledTimes(1);
  });

  it.each([
    { workspace_id: "home" },
    { workspace_id: "removed" },
    { project_id: "missing" },
    { project_id: "foreign" },
    { project_id: "orphan" },
    { project_id: "cycle" },
  ])(
    "keeps daily capture text out of other and unknown workspaces (%j)",
    async (fields) => {
      client.listWorkspaces.mockResolvedValue([
        { id: "work", name: "Work", default: true },
        { id: "home", name: "Home" },
      ]);
      client.listProjects.mockResolvedValue([
        { id: "foreign", workspace_id: "removed" },
        { id: "orphan", parent_id: "missing" },
        { id: "cycle", parent_id: "cycle" },
      ]);
      const note = { id: "n", day: getLocalToday(), ...fields };
      client.listNotes.mockResolvedValueOnce([note]).mockResolvedValueOnce([]);
      client.getOrCreateDailyNote.mockResolvedValue(note);
      const input = { title: "Daily", body: "Private", isDaily: true };
      await expect(createNote(input)).rejects.toThrow(/outside the selected/);
      expect(client.getOrCreateDailyNote).not.toHaveBeenCalled();
      await expect(createNote(input)).rejects.toThrow(/outside the selected/);
      expect(client.getOrCreateDailyNote).toHaveBeenCalledTimes(1);
      expect(client.createNote).not.toHaveBeenCalled();
      expect(client.appendNote).not.toHaveBeenCalled();
    },
  );

  it("never chooses between multiple daily notes by list order", async () => {
    const day = getLocalToday();
    client.listNotes.mockResolvedValue([
      { id: "a", day, workspace_id: "work" },
      { id: "b", day, workspace_id: "work" },
    ]);
    await expect(
      createNote({ title: "Daily", body: "Private", isDaily: true }),
    ).rejects.toThrow(/multiple daily notes/i);
    expect(client.getOrCreateDailyNote).not.toHaveBeenCalled();
    expect(client.appendNote).not.toHaveBeenCalled();
  });

  it("allows standalone notes but blocks daily creation and appending for scoped tokens", async () => {
    client.isWorkspaceScopedToken = true;
    client.listNotes
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "n", day: getLocalToday(), workspace_id: "work" },
      ]);
    const input = { title: "Daily", body: "Private", isDaily: true };
    await expect(createNote(input)).rejects.toThrow(/account-wide/);
    await expect(createNote(input)).rejects.toThrow(/account-wide/);
    expect(client.getOrCreateDailyNote).not.toHaveBeenCalled();
    expect(client.appendNote).not.toHaveBeenCalled();
    client.createNote.mockResolvedValue({ id: "s", title: "Standalone" });
    await createNote({ title: "Standalone" });
    expect(client.createNote).toHaveBeenCalledWith({
      title: "Standalone",
      workspace_id: "work",
    });
  });

  it("does not submit an edit after a failed read", async () => {
    client.getTask.mockRejectedValue(new ServerUpdateRequiredError());
    await expect(
      updateTask({ taskId: "one", dueDate: "2026-12-25" }),
    ).rejects.toThrow(/update your opentodo server/i);
    expect(client.updateTask).not.toHaveBeenCalled();
  });

  it.each(["enc:v1:secret", "enc:v2:secret"])(
    "keeps encrypted task and daily note titles out of tool results (%s)",
    async (title) => {
      client.updateTask.mockResolvedValue({ id: "one", title });
      client.createTask.mockResolvedValue({ id: "two", title });
      client.listNotes.mockResolvedValue([
        { id: "note", title, day: getLocalToday(), workspace_id: "work" },
      ]);
      const masked = { title: "[Encrypted]" };
      expect(await updateTask({ taskId: "one", priority: 1 })).toMatchObject(
        masked,
      );
      expect(await completeTask({ taskId: "one" })).toMatchObject(masked);
      expect(await createTask({ text: "Task", rawTitle: true })).toMatchObject(
        masked,
      );
      expect(
        await createNote({ title: "Daily", isDaily: true, body: "Entry" }),
      ).toMatchObject(masked);
      expect(client.appendNote).toHaveBeenCalledWith("note", "Entry");
    },
  );

  it("keeps the time and zone on a date-only edit and removes both when clearing the time", async () => {
    client.getTask.mockResolvedValue({
      due: { date: "2026-12-24", time: "16:00", tz: "Europe/Berlin" },
    });
    await updateTask({ taskId: "one", dueDate: "2026-12-25" });
    expect(client.updateTask).toHaveBeenLastCalledWith("one", {
      due: { date: "2026-12-25", time: "16:00", tz: "Europe/Berlin" },
    });
    await updateTask({ taskId: "one", dueTime: "" });
    expect(client.updateTask).toHaveBeenLastCalledWith("one", {
      due: { date: "2026-12-24" },
    });
  });

  it("keeps the explicit start time on creation and allows changing just the time", async () => {
    await createTask({
      text: "Review",
      start: "2026-12-25",
      startTime: "09:00",
    });
    expect(client.createTask).toHaveBeenCalledWith({
      title: "Review",
      workspace_id: "work",
      start: "2026-12-25",
      start_time: "09:00",
    });
    client.getTask.mockResolvedValue({ start: "2026-12-25" });
    await updateTask({ taskId: "one", startTime: "09:15" });
    expect(client.updateTask).toHaveBeenCalledWith("one", {
      start_time: "09:15",
    });
  });

  it("rejects orphaned start times", async () => {
    await expect(
      createTask({ text: "Review", startTime: "10:00" }),
    ).rejects.toThrow(/start date/);
    client.getTask.mockResolvedValue({ start: "someday" });
    await expect(
      updateTask({ taskId: "one", startTime: "10:00" }),
    ).rejects.toThrow(/start date/);
    expect(client.createTask).not.toHaveBeenCalled();
    expect(client.updateTask).not.toHaveBeenCalled();
  });
});
