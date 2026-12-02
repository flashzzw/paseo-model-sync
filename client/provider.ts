import type { SourceProvider } from "../shared/settings";

export type ProviderSourceFormat = "json" | "toml-or-json";
export type SourcePathIssue = "absolute" | "format";

export function sourceFormatForKind(kind: SourceProvider): ProviderSourceFormat {
  return kind === "codex" ? "toml-or-json" : "json";
}

export function validateSourcePathOverride(
  value: string,
  kind: SourceProvider,
): { sourcePath?: string; issue?: SourcePathIssue } {
  const sourcePath = value.trim();
  if (!sourcePath) return {};

  const isAbsolute =
    sourcePath.startsWith("/") ||
    /^~[\\/]/.test(sourcePath) ||
    /^[a-zA-Z]:[\\/]/.test(sourcePath) ||
    sourcePath.startsWith("\\\\");
  if (!isAbsolute) return { issue: "absolute" };

  const lowerPath = sourcePath.toLowerCase();
  const hasAcceptedExtension =
    lowerPath.endsWith(".json") ||
    (kind === "codex" && lowerPath.endsWith(".toml"));
  if (!hasAcceptedExtension) return { issue: "format" };

  return { sourcePath };
}
