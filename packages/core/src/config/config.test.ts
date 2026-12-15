import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DesktopConfig } from "@remoterelay/shared";
import { BoundedLog, DesktopConfigRepository, JsonFileStore, resolveDataDir } from "./index.js";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "rr-config-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

interface Fake {
  n: number;
  updatedAt: string;
}
const asConfig = (value: Fake): DesktopConfig => value as unknown as DesktopConfig;
const asFake = (value: DesktopConfig): Fake => value as unknown as Fake;
const normalize = (raw: unknown): DesktopConfig => {
  const rec = raw as { n?: unknown };
  if (typeof rec !== "object" || rec === null || typeof rec.n !== "number") {
    throw new Error("bad");
  }
  return asConfig({ n: rec.n, updatedAt: "" });
};
const createDefault = (): DesktopConfig => asConfig({ n: 0, updatedAt: "" });

describe("resolveDataDir", () => {
  it("honours the env override", () => {
    expect(resolveDataDir({ env: { REMOTERELAY_DATA_DIR: "/x/y" }, platform: "win32", role: "service" })).toBe("/x/y");
  });
  it("resolves windows dirs", () => {
    const env = { ProgramData: "D:\\PD", APPDATA: "D:\\Roam" };
    expect(resolveDataDir({ env, platform: "win32", role: "service" })).toBe("D:\\PD\\RemoteRelay\\service");
    expect(resolveDataDir({ env, platform: "win32", role: "user" })).toBe("D:\\Roam\\RemoteRelay");
  });
  it("resolves linux and darwin dirs", () => {
    expect(resolveDataDir({ platform: "linux", role: "service" })).toBe("/var/lib/remoterelay");
    expect(resolveDataDir({ platform: "linux", role: "user", homeDir: "/home/u" })).toBe("/home/u/.config/remoterelay");
    expect(resolveDataDir({ platform: "darwin", role: "service" })).toBe("/Library/Application Support/RemoteRelay");
    expect(resolveDataDir({ platform: "darwin", role: "user", homeDir: "/Users/u" })).toBe(
      "/Users/u/Library/Application Support/RemoteRelay",
    );
  });
});

describe("JsonFileStore", () => {
  const make = (file: string) =>
    new JsonFileStore<{ a: number }>({
      filePath: file,
      parse: (raw) => {
        const rec = raw as { a?: unknown };
        if (typeof rec?.a !== "number") throw new Error("bad");
        return { a: rec.a };
      },
      fallback: () => ({ a: -1 }),
    });

  it("returns the fallback when missing", async () => {
    expect(await make(path.join(dir, "none.json")).load()).toEqual({ a: -1 });
  });
  it("saves atomically (creating dirs) and reloads", async () => {
    const file = path.join(dir, "sub", "s.json");
    const store = make(file);
    await store.save({ a: 5 });
    expect(await store.load()).toEqual({ a: 5 });
    expect((await fs.readdir(path.join(dir, "sub"))).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
  it("quarantines corrupt files", async () => {
    const file = path.join(dir, "c.json");
    await fs.writeFile(file, "{not json");
    expect(await make(file).load()).toEqual({ a: -1 });
    const names = await fs.readdir(dir);
    expect(names.some((n) => n.startsWith("c.json.corrupt-"))).toBe(true);
    expect(names).not.toContain("c.json");
  });
  it("quarantines files failing parse", async () => {
    const file = path.join(dir, "p.json");
    await fs.writeFile(file, JSON.stringify({ a: "x" }));
    expect(await make(file).load()).toEqual({ a: -1 });
    expect((await fs.readdir(dir)).some((n) => n.startsWith("p.json.corrupt-"))).toBe(true);
  });
});

describe("DesktopConfigRepository", () => {
  it("serializes concurrent updates and fires onChange", async () => {
    const repo = new DesktopConfigRepository({ filePath: path.join(dir, "cfg.json"), normalize, createDefault });
    const seen: number[] = [];
    const off = repo.onChange((c) => seen.push(asFake(c).n));
    await Promise.all(
      Array.from({ length: 10 }, () =>
        repo.update(async (cur) => {
          await new Promise((r) => setTimeout(r, 2));
          return asConfig({ ...asFake(cur), n: asFake(cur).n + 1 });
        }),
      ),
    );
    expect(asFake(await repo.load()).n).toBe(10);
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    off();
    await repo.save(asConfig({ n: 99, updatedAt: "" }));
    expect(seen).toHaveLength(10);
  });
  it("stamps updatedAt and loads default when missing", async () => {
    const repo = new DesktopConfigRepository({ filePath: path.join(dir, "d.json"), normalize, createDefault });
    expect(asFake(await repo.load()).n).toBe(0);
    const saved = await repo.save(asConfig({ n: 3, updatedAt: "" }));
    expect(Date.parse(asFake(saved).updatedAt)).not.toBeNaN();
  });
});

describe("BoundedLog", () => {
  it("caps at max and notifies", async () => {
    const log = new BoundedLog<number>({ max: 3 });
    let last: number[] = [];
    log.onChange((e) => (last = e));
    for (let i = 1; i <= 5; i++) await log.append(i);
    expect(log.list()).toEqual([3, 4, 5]);
    expect(last).toEqual([3, 4, 5]);
    await log.clear();
    expect(log.list()).toEqual([]);
  });
  it("persists and reloads, trimming to max", async () => {
    const file = path.join(dir, "log.json");
    const a = new BoundedLog<number>({ max: 3, filePath: file });
    for (let i = 1; i <= 4; i++) await a.append(i);
    const b = new BoundedLog<number>({ max: 2, filePath: file });
    await b.load();
    expect(b.list()).toEqual([3, 4]);
  });
  it("starts empty on a corrupt file", async () => {
    const file = path.join(dir, "bad.json");
    await fs.writeFile(file, "###");
    const log = new BoundedLog<number>({ max: 3, filePath: file });
    await log.load();
    expect(log.list()).toEqual([]);
  });
});
