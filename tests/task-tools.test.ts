import { beforeEach, describe, expect, it, vi } from "vitest";
import { ServerUpdateRequiredError } from "../src/api/errors";
import { getLocalToday } from "../src/lib/dates";
import completeTask from "../src/tools/complete-task";
import createNote from "../src/tools/create-note";
import createTask from "../src/tools/create-task";
import updateTask from "../src/tools/update-task";

const client = vi.hoisted(() => ({
  getTask: vi.fn(),
  updateTask: vi.fn(),
  createTask: vi.fn(),
  getMe: vi.fn(),
  listWorkspaces: vi.fn(),
  listProjects: vi.fn(),
  listLabels: vi.fn(),
  listNotes: vi.fn(),
  appendNote: vi.fn(),
}));

vi.mock("../src/api/instance", () => ({ getOpenTodoClient: () => client }));
vi.mock("../src/tools/get-workspaces", () => ({
  resolveToolWorkspace: async () => ({ id: "work", name: "Work" }),
}));

describe("task tools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    client.updateTask.mockResolvedValue({ id: "one" });
    client.getMe.mockResolvedValue({});
    client.listWorkspaces.mockResolvedValue([{ id: "work", name: "Work" }]);
    client.listProjects.mockResolvedValue([]);
    client.listLabels.mockResolvedValue([]);
    client.createTask.mockResolvedValue({ id: "one" });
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
