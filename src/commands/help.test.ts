import { expect, test } from "bun:test";
import { LOCALES } from "../i18n.ts";
import { translator } from "../discord/text.ts";
import { cardText } from "../testing/playbackStubs.ts";
import { buildHelpCard } from "./help.ts";
import { commands } from "./index.ts";

test("lists every command except itself in every language, and nothing private", () => {
  const names = commands.map((command) => command.data.name).filter((name) => name !== "help").sort();
  for (const locale of LOCALES) {
    const text = cardText(buildHelpCard(translator(locale), { name: "Groovy *Cat*", avatarUrl: "https://cdn.example/a.png" }));
    // The introduction names /play once more.
    const listed = [...text.matchAll(/`\/([a-z0-9]+)`/g)].map((match) => match[1] ?? "");
    expect({ locale, listed: [...new Set(listed)].sort() }).toEqual({ locale, listed: names });
    expect(text.length).toBeLessThan(4000);
    expect(text).not.toMatch(/owner|`servers`/i);
  }
});
