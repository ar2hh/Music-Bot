import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { coverColor, isCoverHost, loadCoverColor, mainColor, pngPixels } from "./coverColor.ts";

type Rgb = [number, number, number];
const fill = (color: Rgb, count: number): Rgb[] => Array.from({ length: count }, () => color);
const parts = (color = 0): Rgb => [color >> 16, (color >> 8) & 255, color & 255];

function png(width: number, rows: number[][]): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length);
    out.write(type, 4);
    out.set(data, 8);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(rows.length, 4);
  header.set([8, 2], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.from(rows.flat()))), chunk("IEND", new Uint8Array())]);
}

test("reads every PNG row filter", () => {
  // The same two pixels in each row, written with filters none, sub, up, average and Paeth.
  const rows = [
    [0, 10, 20, 30, 40, 50, 60],
    [1, 10, 20, 30, 30, 30, 30],
    [2, 0, 0, 0, 0, 0, 0],
    [3, 5, 10, 15, 15, 15, 15],
    [4, 0, 0, 0, 0, 0, 0],
  ];
  expect(pngPixels(png(2, rows))).toEqual(Array.from({ length: 5 }, () => [[10, 20, 30], [40, 50, 60]] as Rgb[]).flat());
});

test("reads what Bun writes", async () => {
  const small = await new Bun.Image(png(1, [[0, 200, 30, 40]])).resize(4, 4, { filter: "box" }).png().bytes();
  expect(pngPixels(small)).toEqual(fill([200, 30, 40], 16));
});

describe("mainColor", () => {
  test("takes the strongest colour, not the black bars or the white text", () => {
    const [red, green, blue] = parts(mainColor([...fill([0, 0, 0], 300), ...fill([255, 255, 255], 100), ...fill([200, 30, 40], 100), ...fill([40, 60, 160], 20)]));
    expect(red).toBeGreaterThan(green + 60);
    expect(red).toBeGreaterThan(blue + 60);
  });

  test("brightens a dark cover so that it shows", () => {
    expect(Math.max(...parts(mainColor(fill([10, 10, 70], 50))))).toBeGreaterThan(120);
  });

  test("a grey cover has none", () => {
    expect(mainColor(fill([90, 90, 90], 50))).toBeUndefined();
    expect(mainColor([])).toBeUndefined();
  });
});

describe("loadCoverColor", () => {
  test("only asks the picture servers of music sites, over https", () => {
    expect(["https://i.ytimg.com/vi/x/hq.jpg", "https://i1.sndcdn.com/a.jpg", "https://i.scdn.co/image/a"].every(isCoverHost)).toBe(true);
    for (const url of ["http://i.ytimg.com/a", "https://127.0.0.1/a", "https://i.ytimg.com.evil.example/a", "https://evilsndcdn.com/a", "https://i.ytimg.com:8443/a", "nonsense"]) expect(isCoverHost(url)).toBe(false);
  });

  test("asks once per cover, also when it fails", async () => {
    let asked = 0;
    const read = (result: () => Promise<number | undefined>) => () => (asked++, result());
    const [good, bad] = ["https://i.ytimg.com/good", "https://i.ytimg.com/bad"];
    expect(await loadCoverColor(good, read(() => Promise.resolve(0xff0000)))).toBe(true);
    expect(await loadCoverColor(good, read(() => Promise.resolve(0xff0000)))).toBe(false);
    expect(coverColor(good)).toBe(0xff0000);
    expect(await loadCoverColor(bad, read(() => Promise.reject(new Error("404"))))).toBe(false);
    expect(await loadCoverColor(bad, read(() => Promise.resolve(1)))).toBe(false);
    expect([coverColor(bad), asked]).toEqual([undefined, 2]);
  });
});
