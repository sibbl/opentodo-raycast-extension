import { beforeEach, expect, it, vi } from "vitest";
import { useFocusTimer } from "../src/hooks/useFocusTimer";

const { cache, client, usePromise } = vi.hoisted(() => ({
  cache: new Map<string, string>(),
  client: {
    getRunningTimeEntry: vi.fn(),
    startTimer: vi.fn(),
    updateTimeEntry: vi.fn(),
  },
  usePromise: vi.fn(),
}));
vi.mock("@raycast/api", () => ({
  Cache: class {
    get(key: string) {
      return cache.get(key);
    }
    set(key: string, value: string) {
      cache.set(key, value);
    }
    remove(key: string) {
      cache.delete(key);
    }
  },
}));
vi.mock("@raycast/utils", () => ({ usePromise }));
vi.mock("react", () => ({
  useEffect: vi.fn(),
  useRef: (initial: boolean) => ({ current: initial }),
}));
vi.mock("../src/api/instance", () => ({ getOpenTodoClient: () => client }));
vi.mock("../src/lib/cache", () => ({ scopePrefix: () => "connection" }));
vi.mock("../src/hooks/useMenuBarConfig", () => ({
  triggerMenuBarRefresh: vi.fn(),
}));

const paused = {
  taskId: "A",
  entryId: null,
  durationMs: 1500000,
  elapsedMs: 200000,
};
const other = { taskId: "B", id: "timer-B", startedAt: 1000, endedAt: null };
const mutate = (pending: Promise<void>) => pending;

beforeEach(() => {
  vi.resetAllMocks();
  cache.set("connection", JSON.stringify(paused));
  usePromise.mockReturnValue({
    data: { entry: null, block: paused, offset: 0 },
    mutate,
  });
  client.getRunningTimeEntry.mockResolvedValue({
    entry: null,
    serverTime: 5000,
  });
});

it("preserves paused A when stopping a normal timer for B, and resumes only A", async () => {
  usePromise.mockReturnValueOnce({ data: { entry: other, offset: 0 }, mutate });
  client.getRunningTimeEntry.mockResolvedValueOnce({
    entry: other,
    serverTime: 5000,
  });
  await useFocusTimer().finish();
  expect(client.updateTimeEntry).toHaveBeenCalledWith(
    "timer-B",
    expect.objectContaining({ endedAt: expect.any(Number) }),
  );
  expect(cache.get("connection")).toBe(JSON.stringify(paused));
  client.startTimer.mockResolvedValue({ id: "resumed" });
  const timer = useFocusTimer();
  expect(() => timer.start("B", 60000)).toThrow(/finish/i);
  await timer.resume();
  expect(client.startTimer).toHaveBeenCalledWith("A");
  expect(JSON.parse(cache.get("connection")!)).toEqual({
    ...paused,
    entryId: "resumed",
  });
});

it("clears a pause only when explicitly finished and refuses stale start actions", async () => {
  usePromise.mockReturnValueOnce({ data: { entry: null, offset: 0 }, mutate });
  await expect(useFocusTimer().start("B", 60000)).rejects.toThrow(/changed/i);
  expect(client.startTimer).not.toHaveBeenCalled();
  await useFocusTimer().finish();
  expect(cache.has("connection")).toBe(false);
  expect(client.updateTimeEntry).not.toHaveBeenCalled();
});
