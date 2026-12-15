import { z } from "zod";

export const DIAGNOSTIC_CODES = [
  "invalid_settings",
  "paseo_config_read_failed",
  "paseo_status_read_failed",
  "paseo_connection_failed",
  "paseo_invalid_listen",
  "paseo_non_local_host",
  "auto_discovery_failed",
  "auto_sync_failed",
  "auto_refresh_failed",
  "file_stat_failed",
  "source_path_not_absolute",
  "source_path_invalid_format",
  "source_format_unknown",
  "source_path_required",
  "source_args_override",
  "source_custom_command",
  "source_env_not_absolute",
  "source_env_invalid_profile",
  "source_inline_config_override",
  "source_unbound",
  "watch_path_not_absolute",
  "file_missing",
  "file_read_failed",
  "invalid_json",
  "invalid_toml",
  "invalid_yaml",
  "invalid_source_schema",
  "invalid_config_field",
  "provider_unavailable_for_sync",
  "provider_disabled_in_paseo",
  "provider_disabled_in_settings",
  "provider_catalog_only",
  "provider_inspect_only",
  "provider_not_file_sync",
  "provider_not_discovery_refresh",
  "static_override_masking",
  "source_changed_cancelled",
  "empty_source_paused",
  "duplicate_model_ids",
  "invalid_paseo_catalog",
  "paseo_read_failed",
  "paseo_write_failed",
  "paseo_readback_mismatch",
  "paseo_refresh_failed",
  "paseo_refresh_error",
  "codex_direct_refresh_failed",
  "clear_override_failed",
  "models_dev_fetch_failed",
  "models_dev_invalid_payload",
] as const;

export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[number];

export const DiagnosticParamsSchema = z.record(z.string(), z.union([z.string(), z.number()]));
export type DiagnosticParams = z.output<typeof DiagnosticParamsSchema>;

/** Structured, secret-free diagnostic that crosses the server ↔ client seam for localization. */
export const DiagnosticSchema = z.object({
  code: z.enum(DIAGNOSTIC_CODES),
  params: DiagnosticParamsSchema.optional(),
});
export type Diagnostic = z.output<typeof DiagnosticSchema>;

export function diag(code: DiagnosticCode, params?: DiagnosticParams): Diagnostic {
  return params && Object.keys(params).length > 0 ? { code, params } : { code };
}
