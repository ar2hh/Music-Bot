import { afterAll, expect, spyOn, test } from "bun:test";
import { logger } from "../logger.ts";
import { type EmojiStore, loadIcons } from "./icons.ts";
import { forgetIcons, icon } from "./theme.ts";

afterAll(forgetIcons);

function store(existing: string[] = [], fail = false) {
  const created: { name: string; size: number; png: boolean }[] = [];
  const emojis: EmojiStore = {
    fetch: () => Promise.resolve(new Map(existing.map((name, index) => [`${index}`, { id: `old-${name}`, name }]))),
    create: ({ name, attachment }) => {
      if (fail) return Promise.reject(new Error("Missing Access"));
      created.push({ name, size: attachment.length, png: attachment.subarray(1, 4).toString() === "PNG" });
      return Promise.resolve({ id: `new-${name}`, name });
    },
  };
  return { emojis, created };
}

test("buttons show normal emojis until the icons are there, also when Discord refuses them", async () => {
  const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
  await loadIcons(store([], true).emojis);
  expect(icon("skip")).toBe("⏭️");
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});

test("uploads only the icons that are missing", async () => {
  const { emojis, created } = store(["ui1_back", "someone_elses"]);
  await loadIcons(emojis);
  expect(icon("back")).toEqual({ id: "old-ui1_back", name: "ui1_back" });
  expect(icon("skip")).toEqual({ id: "new-ui1_skip", name: "ui1_skip" });
  expect(created).toHaveLength(19);
  // Discord takes emojis of at most 256 KB.
  expect(created.every(({ size, png }) => png && size > 0 && size < 256_000)).toBe(true);
});
