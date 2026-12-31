import { beforeEach, describe, expect, it, vi } from "vitest";
import { startTimerForTask } from "../src/actions/start-timer";

const confirm = vi.hoisted(() => vi.fn());
vi.mock("@raycast/api", () => ({
  confirmAlert: confirm,
  Alert: { ActionStyle: { Destructive: "destructive" } },
}));

const task = { id: "new", title: "Next task" };
const running = {
  id: "entry",
  taskId: "other",
  taskTitle: "Private task in another workspace",
  startedAt: 123,
  endedAt: null,
};
const saved = { ...running, id: "new-entry", taskId: task.id };
const client = { getRunningTimeEntry: vi.fn(), startTimer: vi.fn() };
const mutate = vi.fn();

describe("interactive timer starts", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    client.startTimer.mockResolvedValue(saved);
    client.getRunningTimeEntry.mockResolvedValue({ entry: running });
    mutate.mockImplementation((request) => request);
  });

  it("starts immediately after a fresh check when the account is idle", async () => {
    client.getRunningTimeEntry.mockResolvedValue({ entry: null });
    await expect(startTimerForTask(client, task)).resolves.toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(client.startTimer).toHaveBeenCalledWith(task.id);
    expect(client.getRunningTimeEntry).toHaveBeenCalledBefore(
      client.startTimer,
    );
  });

  it("cancels without disclosing the other task or showing an optimistic start", async () => {
    confirm.mockResolvedValue(false);
    await expect(startTimerForTask(client, task, mutate)).resolves.toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    expect(JSON.stringify(confirm.mock.calls)).not.toContain(running.taskTitle);
    expect(client.startTimer).not.toHaveBeenCalled();
    expect(mutate).not.toHaveBeenCalled();
  });

  it("only starts after consent and a second matching check, then commits the saved entry", async () => {
    confirm.mockResolvedValue(true);
    await expect(startTimerForTask(client, task, mutate)).resolves.toBe(true);
    expect(client.getRunningTimeEntry).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledBefore(client.startTimer);
    expect(client.startTimer).toHaveBeenCalledOnce();
    const [, optimistic, { commitUpdater }] = mutate.mock.calls[0];
    expect(optimistic({}).runningEntry.taskId).toBe(task.id);
    expect(commitUpdater({}, saved).runningEntry).toBe(saved);
  });

  it.each([
    null,
    { ...running, id: "replacement" },
    { ...running, startedAt: 456 },
    { ...running, taskId: "changed" },
  ])("aborts if a timer changes during confirmation (%j)", async (entry) => {
    confirm.mockResolvedValue(true);
    client.getRunningTimeEntry
      .mockResolvedValueOnce({ entry: running })
      .mockResolvedValueOnce({ entry });
    await expect(startTimerForTask(client, task, mutate)).rejects.toThrow(
      /changed/,
    );
    expect(client.startTimer).not.toHaveBeenCalled();
    expect(mutate).not.toHaveBeenCalled();
  });

  it("never restarts the same task or guesses on failed reads", async () => {
    client.getRunningTimeEntry
      .mockResolvedValueOnce({ entry: saved })
      .mockRejectedValueOnce(new Error("offline"));
    await expect(startTimerForTask(client, task)).rejects.toThrow(
      /already running/,
    );
    await expect(startTimerForTask(client, task)).rejects.toThrow(/offline/);
    expect(confirm).not.toHaveBeenCalled();
    expect(client.startTimer).not.toHaveBeenCalled();
  });

  it("ignores duplicate clicks and allows retry after a failed start", async () => {
    client.getRunningTimeEntry.mockResolvedValue({ entry: null });
    client.startTimer.mockRejectedValueOnce(new Error("offline"));
    const first = startTimerForTask(client, task);
    await expect(startTimerForTask(client, task)).resolves.toBe(false);
    await expect(first).rejects.toThrow(/offline/);
    expect(client.startTimer).toHaveBeenCalledOnce();
    await expect(startTimerForTask(client, task)).resolves.toBe(true);
  });
});
