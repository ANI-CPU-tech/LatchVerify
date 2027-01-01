import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BANNER_LEFT, BANNER_TEXT, bannerPlane } from "../../web/src/art/landscape.js";
import { EGG_TAPS, EGG_WORD, FLIGHT_MS, tapped, typed } from "../../web/src/lib/easterEgg.js";

describe("the hidden plane", () => {
  it("answers to the word in any case, after other letters, but not with another key inside it", () => {
    const type = (keys: string[]) => keys.reduce(typed, "");
    expect(type([..."xxFoSs"])).toBe(EGG_WORD);
    expect(type(["f", "o", "Escape", "s", "s"])).not.toBe(EGG_WORD);
  });

  it("counts quick taps only", () => {
    const run = (gap: number) => Array.from({ length: EGG_TAPS }, (_, i) => i * gap).reduce<number[]>(tapped, []);
    expect(run(300)).toHaveLength(EGG_TAPS);
    expect(run(2000)).toHaveLength(1);
  });

  it("tows a legible banner: every letter drawn, all frames inside the canvas", () => {
    expect(BANNER_TEXT).toBe("MANGALORE FOSS");
    const art = bannerPlane();
    expect(art.layers.map((layer) => layer.name)).toEqual(["plane-a", "plane-b", "plane-c", "plane-d"]);
    for (const { runs } of art.layers) {
      for (const run of runs) expect(run.x + run.w <= art.width && run.y < art.height).toBe(true);
      [...BANNER_TEXT].forEach((letter, i) => {
        const inside = runs.filter((run) => run.color === "tree" && run.w < 6 && run.x >= BANNER_LEFT + i * 6 && run.x < BANNER_LEFT + 5 + i * 6);
        expect(inside.length > 4, `${letter} at ${i}`).toBe(letter !== " ");
      });
    }
  });

  it("is removed when its crossing ends", () => {
    const css = readFileSync(new URL("../../web/src/index.css", import.meta.url), "utf8");
    expect(css).toContain(`plane-cross ${FLIGHT_MS / 1000}s`);
  });
});
