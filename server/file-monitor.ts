import { watch, type FSWatcher } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { diagnosticError, isMissingFile } from "./errors";

const WATCH_REATTACH_INTERVAL_MS = 30_000;

// The client typings also declare numeric timers, while the daemon returns Node timers.
export function unrefTimer(timer: number | NodeJS.Timeout): void {
  if (typeof timer !== "number") timer.unref();
}

/** Metadata only: never cache or log source contents, which may contain credentials. */
export async function sourceStamp(paths: string[]): Promise<string> {
  return JSON.stringify(await Promise.all(paths.map(async (path) => {
    try {
      const info = await stat(path, { bigint: true });
      return [info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String);
    } catch (error) {
      if (isMissingFile(error)) return "missing";
      throw diagnosticError("file_stat_failed", { path });
    }
  })));
}

/** Watch directories so atomic file replacement does not leave us watching the old inode. */
export function watchSourceFiles(paths: string[], changed: () => void): () => void {
  const directories = new Map<string, Set<string>>();
  for (const path of paths) {
    const directory = dirname(path);
    const names = directories.get(directory) ?? new Set<string>();
    names.add(basename(path));
    directories.set(directory, names);
  }

  const watchers = new Map<string, FSWatcher>();
  const attach = () => {
    for (const [directory, names] of directories) {
      if (watchers.has(directory)) continue;
      try {
        const watcher = watch(directory, { persistent: false }, (_event, filename) => {
          if (filename === null || names.has(filename.toString())) changed();
        });
        watcher.on("error", () => {
          watcher.close();
          watchers.delete(directory);
          changed();
        });
        watchers.set(directory, watcher);
      } catch {
        // A not-yet-created directory is retried by the periodic check below.
      }
    }
  };

  attach();
  const periodic = setInterval(() => {
    // Reattach even apparently healthy watchers: a renamed parent can otherwise strand one.
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
    attach();
    changed();
  }, WATCH_REATTACH_INTERVAL_MS);
  unrefTimer(periodic);

  return () => {
    clearInterval(periodic);
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
  };
}
