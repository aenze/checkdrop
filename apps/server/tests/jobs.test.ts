import { describe, expect, it } from "vitest";
import {
  dailyMinute,
  isDue,
  type Job,
  resumeSchedule,
  runDue,
  runJob,
  type Schedule,
  summary,
} from "../src/jobs.js";

describe("installation jobs", () => {
  it("reads the daily time and falls back to 03:35 UTC", () => {
    expect(dailyMinute("04:10")).toBe(250);
    expect(dailyMinute(undefined)).toBe(215);
    expect(dailyMinute("25:00")).toBe(215);
  });

  it("runs once a day after the configured time", () => {
    const minute = dailyMinute("03:35");
    expect(isDue(new Date("2026-11-12T03:34:00Z"), minute, null)).toBe(false);
    expect(isDue(new Date("2026-11-12T03:35:00Z"), minute, null)).toBe(true);
    expect(isDue(new Date("2026-11-12T23:00:00Z"), minute, "2026-11-12")).toBe(false);
    expect(isDue(new Date("2026-11-13T03:40:00Z"), minute, "2026-11-12")).toBe(true);
  });

  it("tries a failed cleanup again every hour, not every minute and not the next night", async () => {
    const minute = dailyMinute("03:35");
    const failing = new Set(["address-data", "observation-cleanup"]);
    const ran: string[] = [];
    const job = (name: string, retry = false): Job => ({ name, run: async () => "", retry });
    const daily = [
      job("address-data"),
      job("observation-cleanup", true),
      job("session-cleanup", true),
    ];
    const schedule: Schedule = { lastRunDay: "2026-11-11", retry: null };
    // The loop looks at the clock once a minute.
    const minutes = async (from: string, count: number) => {
      ran.length = 0;
      for (let index = 0; index < count; index += 1)
        await runDue(
          schedule,
          minute,
          daily,
          async (due) => {
            ran.push(due.name);
            return !failing.has(due.name);
          },
          () => false,
          () => new Date(Date.parse(from) + index * 60_000),
        );
      return [...ran];
    };
    expect(await minutes("2026-11-12T03:35:00Z", 1)).toEqual([
      "address-data",
      "observation-cleanup",
      "session-cleanup",
    ]);
    // Nothing for the next 59 minutes, then only the cleanup that failed; the addresses wait.
    expect(await minutes("2026-11-12T03:36:00Z", 59)).toEqual([]);
    expect(await minutes("2026-11-12T04:35:00Z", 60)).toEqual(["observation-cleanup"]);
    expect(await minutes("2026-11-12T05:35:00Z", 1)).toEqual(["observation-cleanup"]);
    // Once it passes, it is left alone until the next night.
    failing.delete("observation-cleanup");
    expect(await minutes("2026-11-12T06:35:00Z", 1)).toEqual(["observation-cleanup"]);
    expect(await minutes("2026-11-12T06:36:00Z", 20 * 60)).toEqual([]);
    expect(await minutes("2026-11-13T03:35:00Z", 1)).toEqual([
      "address-data",
      "observation-cleanup",
      "session-cleanup",
    ]);
  });

  it("starts the daily run instead of a waiting retry and stops when asked to", async () => {
    const minute = dailyMinute("03:35");
    const ran: string[] = [];
    const cleanup: Job = { name: "observation-cleanup", run: async () => "", retry: true };
    const sessions: Job = { name: "session-cleanup", run: async () => "", retry: true };
    const schedule: Schedule = {
      lastRunDay: "2026-11-12",
      retry: { at: Date.parse("2026-11-13T03:30:00Z"), jobs: [cleanup] },
    };
    let stopping = false;
    await runDue(
      schedule,
      minute,
      [cleanup, sessions],
      async (due) => {
        ran.push(due.name);
        stopping = true;
        return true;
      },
      () => stopping,
      () => new Date("2026-11-13T03:35:00Z"),
    );
    expect(ran).toEqual(["observation-cleanup"]);
    expect(schedule).toEqual({ lastRunDay: "2026-11-13", retry: null });
  });

  it("counts the hour from the end of a long run", async () => {
    const cleanup: Job = { name: "observation-cleanup", run: async () => "", retry: true };
    const schedule: Schedule = { lastRunDay: null, retry: null };
    const clock = ["2026-11-12T03:35:00Z", "2026-11-12T06:50:00Z"];
    await runDue(
      schedule,
      dailyMinute("03:35"),
      [cleanup],
      async () => false,
      () => false,
      () => new Date(clock.shift() ?? ""),
    );
    expect(schedule.retry).toEqual({ at: Date.parse("2026-11-12T07:50:00Z"), jobs: [cleanup] });
  });

  it("picks a failed cleanup up again after a restart", () => {
    const address: Job = { name: "address-data", run: async () => "" };
    const cleanup: Job = { name: "observation-cleanup", run: async () => "", retry: true };
    const known = (state: "succeeded" | "failed") => [
      { name: "address-data", state: "failed" as const, finishedAt: "2026-11-12T03:36:00.000Z" },
      { name: "observation-cleanup", state, finishedAt: "2026-11-12T03:37:00.000Z" },
    ];
    expect(resumeSchedule(known("failed"), [address, cleanup])).toEqual({
      lastRunDay: "2026-11-12",
      retry: { at: 0, jobs: [cleanup] },
    });
    expect(resumeSchedule(known("succeeded"), [address, cleanup])).toEqual({
      lastRunDay: "2026-11-12",
      retry: null,
    });
    expect(resumeSchedule([], [address, cleanup])).toEqual({ lastRunDay: null, retry: null });
  });

  it("records success and failure for the administration", async () => {
    const calls: unknown[][] = [];
    const store = {
      jobStarted: async (...args: unknown[]) => void calls.push(["started", ...args]),
      jobFinished: async (...args: unknown[]) => void calls.push(["finished", ...args]),
    };
    const at = () => new Date("2026-11-12T03:35:00Z");
    expect(await runJob(store as never, { name: "ok", run: async () => "done" }, at)).toBe(true);
    expect(
      await runJob(
        store as never,
        {
          name: "broken",
          run: async () => {
            throw new Error("ČÚZK unavailable");
          },
        },
        at,
      ),
    ).toBe(false);
    expect(calls.filter((call) => call[0] === "finished")).toEqual([
      ["finished", "ok", at(), true, "done"],
      ["finished", "broken", at(), false, "ČÚZK unavailable"],
    ]);
  });

  it("keeps a one-line summary of a command's output", () => {
    expect(
      summary('{"event":"progress"}\n{\n  "status": "activated",\n  "rowCount": 3023704\n}\n'),
    ).toBe('{"status":"activated","rowCount":3023704}');
    expect(summary("first\nNo newer snapshot\n")).toBe("No newer snapshot");
  });
});
