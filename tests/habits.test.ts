import { testClient, taskState } from "./server";
import { WorkspacePartitioner, ALL_WORKSPACES_ID } from "../src/lib/workspaces";
import { describe, expect, it } from "vitest";
import type { HabitSummary } from "../src/api/types";
import {
  habitCheckIns,
  habitTodayState,
  optimisticHabitLog,
  habitTargetProgress,
  isHabitDueToday,
} from "../src/lib/habits";

const today = "2026-12-12";
const daily: HabitSummary = {
  id: "daily",
  untrusted_text: { title: "Read" },
  rule: "every day",
  current_date: today,
  pending: true,
  kept: 6,
  kept_of: 7,
  strength: 90,
  streak: 6,
  best_streak: 10,
};

describe("habit status", () => {
  it("counts only the remaining habit when the others have advanced or reached their goals", () => {
    const habits: HabitSummary[] = [
      { ...daily, id: "advanced", current_date: "2026-12-13" },
      { ...daily, id: "amount", amount: 1, today_amount: 1 },
      {
        ...daily,
        id: "target",
        target: 10,
        period: "month",
        kept: 10,
        met: true,
      },
      daily,
    ];
    expect(
      habits.filter((h) => isHabitDueToday(h, today)).map((h) => h.id),
    ).toEqual(["daily"]);
  });

  it("shows the count kept toward a target", () => {
    expect(
      habitTargetProgress({
        ...daily,
        period: "month",
        target: 10,
        kept: 11,
        met: true,
      }),
    ).toBe("11 of 10 this month");
  });
});

describe("today's check-ins", () => {
  it("uses OpenTodo's logical day even after local midnight", async () => {
    const client = testClient({
      serverUrl: "https://todo.example.com",
      apiToken: "ot_demo",
      fetchImpl: async () =>
        Response.json({ today: "2026-12-11", habits: [daily] }),
    });
    const data = await client.listHabits({ timezone: "Europe/Berlin" });
    expect(isHabitDueToday(data.habits[0], data.today)).toBe(false);
  });
  it("recognizes skips, tiny check-ins and completions without selecting a row", () => {
    const records = habitCheckIns(
      [
        {
          id: "1",
          title: "",
          series_id: "a",
          completed_at: 1,
          occurrence_date: today,
        },
        {
          id: "2",
          title: "",
          series_id: "b",
          completed_at: 1,
          occurrence_date: today,
          tiny: true,
        },
        {
          id: "3",
          title: "",
          series_id: "c",
          completed_at: 1,
          due: { date: today },
          skipped: true,
        },
        {
          id: "4",
          title: "",
          series_id: "d",
          completed_at: 1,
          occurrence_date: "2026-12-11",
        },
        {
          id: "5",
          title: "",
          series_id: "e",
          completed_at: 1,
          occurrence_date: today,
          deleted_at: 1,
        },
      ],
      today,
    );
    expect([...records.values()]).toEqual(["done", "tiny", "skipped"]);
    for (const state of records.values()) {
      expect(
        habitTodayState({ ...daily, current_date: "2026-12-13" }, today, state),
      ).toBe(state);
      expect(isHabitDueToday(daily, today, state)).toBe(false);
    }
  });
  it("keeps overdue and partial entries due until an amount reaches its goal", () => {
    const overdue = {
      ...daily,
      overdue: true,
      current_date: "2026-12-11",
      amount: 8,
      today_amount: 6,
    };
    const partial = optimisticHabitLog(overdue, { amount: 1 }, today);
    expect(habitTodayState(partial, today)).toBe("partial");
    expect(isHabitDueToday(partial, today)).toBe(true);
    expect(
      isHabitDueToday(optimisticHabitLog(partial, { amount: 1 }, today), today),
    ).toBe(false);
    expect(
      isHabitDueToday(
        { ...daily, graduated_at: "2026-12-10T12:00:00Z" },
        today,
      ),
    ).toBe(false);
  });
  it("respects flexible targets and disabled workspaces", () => {
    const weekly: HabitSummary = {
      ...daily,
      period: "week",
      target: 3,
      kept: 2,
      current_date: "2026-12-13",
    };
    expect(isHabitDueToday(weekly, today)).toBe(true);
    expect(isHabitDueToday({ ...weekly, pending: false }, today)).toBe(false);
    const partitioner = new WorkspacePartitioner(
      [
        { id: "a", name: "A", default: true },
        { id: "b", name: "B", features: { habits: false } },
      ],
      [],
      [
        { id: daily.id, title: "", task_state: taskState("a") },
        { id: "hidden", title: "", task_state: taskState("b") },
      ],
    );
    expect(
      partitioner.filterHabits(
        [daily, { ...weekly, id: "hidden" }],
        ALL_WORKSPACES_ID,
      ),
    ).toEqual([daily]);
  });
});
