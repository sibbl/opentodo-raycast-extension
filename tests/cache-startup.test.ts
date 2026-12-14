import { expect, it, vi } from "vitest";

const opened: string[] = [];
let missingJournal = true;

vi.mock("@raycast/api", () => ({
  Cache: class extends Map<string, string> {
    constructor({ namespace }: { namespace: string }) {
      super();
      opened.push(namespace);
      if (namespace === "opentodo-focus-v1" && missingJournal) {
        throw new Error(
          "ENOENT: no such file or directory, stat 'opentodo-focus-v1/journal'",
        );
      }
    }

    get isEmpty() {
      return this.size === 0;
    }
  },
}));

it("keeps widget startup independent of legacy journals and retries cleanup only until it succeeds", async () => {
  const { clearLegacyCaches, readCachedSnapshot } = await import(
    "../src/lib/cache"
  );
  expect(opened).toEqual(["opentodo-v2"]);

  clearLegacyCaches();
  expect(opened.at(-1)).toBe("opentodo-focus-v1");
  expect(readCachedSnapshot(false, "widget")).toBeUndefined();

  missingJournal = false;
  opened.length = 0;
  clearLegacyCaches();
  clearLegacyCaches();
  expect(opened).toEqual(["opentodo-v1", "opentodo-focus-v1"]);
});
