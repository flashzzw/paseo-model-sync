/** Only messages constructed without config values may cross the RPC boundary. */
export class ModelSyncError extends Error {}

export function safeErrorMessage(error: unknown, fallback: string): string {
  return error instanceof ModelSyncError ? error.message : fallback;
}
