import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { describe, expect, it } from "vitest";
import { PLUGIN_VERSION } from "../server/coordinator";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function readJson<T>(relPath: string): T {
  return JSON.parse(readFileSync(join(repoRoot, relPath), "utf8")) as T;
}

function listCodeFiles(relDir: string): string[] {
  const base = join(repoRoot, relDir);
  if (!existsSync(base)) return [];
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (/\.(ts|tsx)$/.test(entry)) {
        files.push(full);
      }
    }
  };
  walk(base);
  return files;
}

describe("Paseo plugin release hygiene", () => {
  it("keeps package.json, package-lock.json, and PLUGIN_VERSION synchronized", () => {
    const pkg = readJson<{ version: string; files?: string[] }>("package.json");
    const lock = readJson<{
      version: string;
      packages?: Record<string, { version?: string }>;
    }>("package-lock.json");

    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(PLUGIN_VERSION).toBe(pkg.version);
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages?.[""]?.version).toBe(pkg.version);
  });

  it("declares valid paseo-plugin.json assets that exist on disk and are non-SVG", () => {
    const manifest = readJson<{
      id: string;
      name: string;
      description: string;
      icon?: string;
      media?: string[];
      build?: string[][];
      requirements?: { paseo?: string };
      translations?: Record<string, { name?: string; description?: string; media?: string[] }>;
    }>("paseo-plugin.json");

    expect(manifest.id).toBe("model-sync");
    expect(manifest.requirements?.paseo).toBeTruthy();
    expect(manifest.build).toEqual([["npm", "ci", "--omit=dev", "--ignore-scripts"]]);

    const assetPaths = [
      ...(manifest.icon ? [manifest.icon] : []),
      ...(manifest.media ?? []),
      ...Object.values(manifest.translations ?? {}).flatMap((entry) => entry.media ?? []),
    ];

    expect(assetPaths.length).toBeGreaterThan(0);
    for (const asset of assetPaths) {
      expect(asset).not.toContain("\\");
      expect(extname(asset).toLowerCase()).not.toBe(".svg");
      const abs = resolve(repoRoot, asset);
      expect(abs.startsWith(repoRoot)).toBe(true);
      expect(existsSync(abs)).toBe(true);
    }
  });

  it("keeps OVERVIEW.md compliant with Paseo registry listing validator rules", () => {
    const overviews = readdirSync(repoRoot).filter((name) => /^OVERVIEW(\.[A-Za-z0-9-]+)?\.md$/.test(name));
    expect(overviews).toContain("OVERVIEW.md");

    for (const file of overviews) {
      const content = readFileSync(join(repoRoot, file), "utf8");
      expect(content.trim().length).toBeGreaterThan(0);
      // Paseo registry validator rejects install commands anywhere in OVERVIEW*.md.
      expect(content).not.toMatch(/\bpaseo\s+plugin\s+add\b/i);
      expect(content).not.toMatch(/\bnpm\s+install\b/i);
      expect(content).not.toMatch(/\bnpm\s+i(?:\s|$)/i);
    }
  });

  it("enforces client/server/shared runtime import and cross-platform UI boundaries", () => {
    const clientFiles = [...listCodeFiles("client"), join(repoRoot, "index.client.tsx")];
    const serverFiles = [...listCodeFiles("server"), join(repoRoot, "index.server.ts")];
    const sharedFiles = listCodeFiles("shared");

    const forbiddenDomPattern = /\b(?:document|window|localStorage|navigator)\.|className=|onClick=/;
    const clientForbiddenImport = /from\s+["'](?:node:|\.\.\/server(?:\/|["'])|\.\/server(?:\/|["']))/;
    const serverForbiddenImport = /from\s+["'](?:react|react-native|\.\.\/client(?:\/|["'])|\.\/client(?:\/|["']))/;

    for (const file of clientFiles) {
      const rel = relative(repoRoot, file);
      const source = readFileSync(file, "utf8");
      if (rel !== "client/web.ts") {
        expect(source, `${rel} must not use DOM/browser-only APIs`).not.toMatch(forbiddenDomPattern);
      }
      expect(source, `${rel} must not import node: or server/ modules`).not.toMatch(clientForbiddenImport);
    }

    for (const file of [...serverFiles, ...sharedFiles]) {
      const rel = relative(repoRoot, file);
      const source = readFileSync(file, "utf8");
      expect(source, `${rel} must not import react, react-native, or client/ modules`).not.toMatch(
        serverForbiddenImport,
      );
    }
  });
});
