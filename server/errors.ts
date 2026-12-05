import { diag, type Diagnostic, type DiagnosticCode, type DiagnosticParams } from "../shared/diagnostics";

/**
 * Only structured diagnostics without config values or secrets may cross the RPC boundary.
 */
export class ModelSyncError extends Error {
  readonly diagnostic: Diagnostic;

  constructor(diagnostic: Diagnostic) {
    super(diagnostic.code);
    this.name = "ModelSyncError";
    this.diagnostic = diagnostic;
  }
}

export function diagnosticError(code: DiagnosticCode, params?: DiagnosticParams): ModelSyncError {
  return new ModelSyncError(diag(code, params));
}

export function safeDiagnostic(error: unknown, fallback: Diagnostic): Diagnostic {
  return error instanceof ModelSyncError ? error.diagnostic : fallback;
}

export function fsErrorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

export function isMissingFile(error: unknown): boolean {
  return fsErrorCode(error) === "ENOENT";
}
