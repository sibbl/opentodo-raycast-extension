import { describe, expect, it, vi } from "vitest";
import { testClient } from "./server";

const config = { serverUrl: "https://todo.example/base", apiToken: "ot_demo" };
const entry = {
  id: "timer/one",
  taskId: "task",
  startedAt: 1000,
  endedAt: null,
};
const range = {
  from: "2026-12-01",
  to: "2026-12-07",
  tz: "Europe/Berlin",
  limit: 200,
};

describe("entry-specific timer controls", () => {
  it.each([
    null,
    { ...entry, id: "new" },
    { ...entry, taskId: "another" },
    { ...entry, startedAt: 2000 },
  ])(
    "leaves a replacement or stopped timer untouched (%j)",
    async (running) => {
      const fetchImpl = vi
        .fn()
        .mockResolvedValue(Response.json({ entry: running, serverTime: 3000 }));
      const client = testClient({ ...config, fetchImpl });
      await expect(client.stopTimer(entry)).rejects.toThrow(
        /changed|no opentodo timer/i,
      );
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(fetchImpl).toHaveBeenCalledWith(
        config.serverUrl + "/api/v1/time-entries/running",
        expect.objectContaining({ method: "GET" }),
      );
    },
  );

  it("only patches the observed entry, using the server clock", async () => {
    const stopped = { ...entry, endedAt: 4000 };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ entry, serverTime: 4000 }))
      .mockResolvedValueOnce(Response.json(stopped));
    const client = testClient({ ...config, fetchImpl });
    await expect(client.stopTimer(entry)).resolves.toEqual(stopped);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenLastCalledWith(
      config.serverUrl + "/api/v1/time-entries/timer%2Fone",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ endedAt: 4000 }),
        redirect: "manual",
      }),
    );
  });

  it("does not act on a running entry with no id", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        Response.json({ entry: { ...entry, id: "" }, serverTime: 3000 }),
      );
    const client = testClient({ ...config, fetchImpl });
    await expect(client.stopTimer("current")).rejects.toThrow(
      /update your opentodo/i,
    );
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});

describe("time entries across workspaces", () => {
  it("keeps the range, zone and deadline across pages and includes tasks after the first 200", async () => {
    const other = Array.from({ length: 200 }, (_, i) => ({
      ...entry,
      id: String(i),
      taskId: "other",
      endedAt: 2000,
    }));
    const cursor = "a/b+=&";
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ entries: other, nextCursor: cursor }),
      )
      .mockResolvedValueOnce(Response.json({ entries: [entry] }));
    const client = testClient({ ...config, fetchImpl });
    const result = await client.listTimeEntries(range);
    expect(result.entries).toEqual([...other, entry]);
    const [first, second] = fetchImpl.mock.calls;
    expect(first[1]?.signal).toBe(second[1]?.signal);
    expect(Object.fromEntries(new URL(String(second[0])).searchParams)).toEqual(
      { ...range, limit: "200", cursor },
    );
  });

  it("rejects repeating cursors without returning partial totals", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ entries: [entry], nextCursor: "loop" }),
    );
    const client = testClient({ ...config, fetchImpl });
    await expect(client.listTimeEntries(range)).rejects.toThrow(/cursor/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([{}, { entries: [null] }, { entries: [], nextCursor: 3 }])(
    "rejects incomplete pages (%j)",
    async (page) => {
      const fetchImpl = vi.fn().mockResolvedValue(Response.json(page));
      await expect(
        testClient({ ...config, fetchImpl }).listTimeEntries(range),
      ).rejects.toThrow(/update your opentodo/i);
    },
  );
});

describe("time entry write responses", () => {
  it.each([{}, { ...entry, taskId: "other" }, { ...entry, endedAt: 5000 }])(
    "requires a running entry for the requested task (%j)",
    async (response) => {
      const fetchImpl = vi.fn().mockResolvedValue(Response.json(response));
      await expect(
        testClient({ ...config, fetchImpl }).startTimer("task"),
      ).rejects.toThrow(/update your opentodo/i);
    },
  );
  it.each([
    entry,
    { ...entry, id: "another", endedAt: 5000 },
    { ...entry, endedAt: 4000 },
  ])("rejects a stale or unrelated stop response (%j)", async (response) => {
    const fetchImpl = vi.fn().mockResolvedValue(Response.json(response));
    await expect(
      testClient({ ...config, fetchImpl }).updateTimeEntry(entry.id, {
        endedAt: 5000,
      }),
    ).rejects.toThrow(/update your opentodo/i);
  });
});
