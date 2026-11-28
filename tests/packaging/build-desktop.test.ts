import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isTransientDownloadError, pruneLocales, withDownloadRetries } from "../../packaging/build-desktop.js";

describe("build-desktop's Electron download", () => {
  it("tells a flaky download from a real failure", () => {
    expect(isTransientDownloadError(new Error("Response code 504 (Gateway Time-out) for https://github.com/electron/electron/releases/download/v44.7.2/SHASUMS256.txt"))).toBe(true);
    expect(isTransientDownloadError(Object.assign(new Error("connect"), { code: "ECONNRESET" }))).toBe(true);
    expect(isTransientDownloadError(new Error("Response code 404 (Not Found)"))).toBe(false);
    expect(isTransientDownloadError(new Error("electron packager built nothing"))).toBe(false);
  });

  it("retries transient failures only, then gives up", async () => {
    let calls = 0;
    const flaky = () => (++calls < 3 ? Promise.reject(new Error("Response code 504")) : Promise.resolve("ok"));
    expect(await withDownloadRetries(flaky, [0, 0], () => undefined)).toBe("ok");
    expect(calls).toBe(3);

    calls = 0;
    await expect(withDownloadRetries(() => (calls++, Promise.reject(new Error("Response code 503"))), [0], () => undefined)).rejects.toThrow("503");
    expect(calls).toBe(2);

    calls = 0;
    await expect(withDownloadRetries(() => (calls++, Promise.reject(new Error("Response code 404"))), [0, 0], () => undefined)).rejects.toThrow("404");
    expect(calls).toBe(1);
  });
});

describe("pruneLocales", () => {
  it("keeps en-US.pak only and leaves other files alone", () => {
    const desktop = mkdtempSync(join(tmpdir(), "latch-locales-"));
    try {
      mkdirSync(join(desktop, "locales"));
      for (const file of ["en-US.pak", "de.pak", "fr.pak", "zh-CN.pak", "README.txt"]) writeFileSync(join(desktop, "locales", file), "");
      expect(pruneLocales(desktop)).toBe(3);
      expect(readdirSync(join(desktop, "locales")).sort()).toEqual(["README.txt", "en-US.pak"]);
    } finally {
      rmSync(desktop, { recursive: true, force: true });
    }
  });

  it("refuses to strip a build that has no en-US.pak, rather than leave Chromium without a locale", () => {
    const desktop = mkdtempSync(join(tmpdir(), "latch-locales-"));
    try {
      mkdirSync(join(desktop, "locales"));
      writeFileSync(join(desktop, "locales", "de.pak"), "");
      expect(() => pruneLocales(desktop)).toThrow(/no en-US locale/);
      expect(readdirSync(join(desktop, "locales"))).toEqual(["de.pak"]);
    } finally {
      rmSync(desktop, { recursive: true, force: true });
    }
  });

  it("is called on every build", () => {
    expect(readFileSync(new URL("../../packaging/build-desktop.ts", import.meta.url), "utf8")).toMatch(/renameSync\(built, desktop\);\n\s*pruneLocales\(desktop\);/);
  });
});
