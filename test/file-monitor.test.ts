import { mkdtemp, writeFile, rename, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { sourceStamp, watchSourceFiles } from "../server/file-monitor";

const dirs: string[] = [];
const stops: (() => void)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  await Promise.all(dirs.splice(0).map(dir => rm(dir,{recursive:true,force:true})));
});

it("observes multiple atomic replacements without losing the watch, then closes it", async () => {
  const dir = await mkdtemp(join(tmpdir(),"model-sync-watch-")); dirs.push(dir);
  const path = join(dir,"settings.json");
  await writeFile(path,"initial");
  const seen = vi.fn();
  const stop = watchSourceFiles([path],seen); stops.push(stop);
  const before = await sourceStamp([path]);
  for (const text of ["first", "second"]) {
    seen.mockClear();
    await writeFile(join(dir,"temporary"),text);
    await rename(join(dir,"temporary"),path);
    await vi.waitFor(()=>expect(seen).toHaveBeenCalled());
  }
  expect(await sourceStamp([path])).not.toBe(before);
  stop(); seen.mockClear();
  await writeFile(path,"closed");
  await new Promise(resolve=>setTimeout(resolve,60));
  expect(seen).not.toHaveBeenCalled();
});

it("distinguishes missing and recreated files and ignores unrelated names", async () => {
  const dir = await mkdtemp(join(tmpdir(),"model-sync-watch-")); dirs.push(dir);
  const path=join(dir,"settings.json");
  const missing=await sourceStamp([path]);
  const seen=vi.fn(); stops.push(watchSourceFiles([path],seen));
  await mkdir(join(dir,"unrelated"));
  await new Promise(resolve=>setTimeout(resolve,60));
  expect(seen).not.toHaveBeenCalled();
  await writeFile(path,"{}");
  await vi.waitFor(()=>expect(seen).toHaveBeenCalled());
  expect(await sourceStamp([path])).not.toBe(missing);
});
