import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { copyText, Icon, useToast } from "@getpaseo/plugin/client/ui";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  hasPreviewChanges,
  type ModelDiffField,
  type PaseoModel,
  type PreviewModel,
} from "../../shared/model";
import type { CatalogStrategy } from "../../shared/settings";
import { filterModels, type ProviderCatalogState } from "../catalog";
import { formatDiagnostic, type TranslateFn } from "../diagnostics";
import {
  describeProviderOutcome,
  formatTimestamp,
  resultChangeNotices,
  type ProviderOperationEntry,
  type StatusTone,
} from "../format";
import { messages } from "../messages";
import { filterDiffModels, type DiffFilterKind } from "../workspace-state";
import {
  ActionButton,
  Badge,
  Callout,
  DiffChips,
  EmptyPanel,
  MONOSPACE_FONT,
  SearchField,
  toneColor,
} from "./ui";

const SEARCH_THRESHOLD = 6;

const CHANGE_TONE: Record<PreviewModel["change"], StatusTone> = {
  added: "success",
  changed: "warning",
  unchanged: "muted",
  removed: "danger",
};

function CopyIdButton({ modelId, theme }: { modelId: string; theme: PluginTheme }) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  function handleCopy() {
    void copyText(modelId)
      .then(() => {
        setCopied(true);
        clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setCopied(false), 1600);
        toast.show(t("catalog.copiedModelId", { id: modelId }), {
          variant: "info",
          durationMs: 1600,
        });
      })
      .catch(() => {
        toast.error(t("catalog.copyFailed"));
      });
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("catalog.copyModelId")}
      onPress={handleCopy}
      style={({ pressed }) => ({
        padding: 5,
        borderRadius: 6,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
        opacity: pressed ? 0.8 : 1,
      })}
    >
      <Icon
        name={copied ? "check" : "copy"}
        size={13}
        color={copied ? theme.colors.statusSuccess : theme.colors.foregroundMuted}
      />
    </Pressable>
  );
}

export function ModelItemRow({
  model,
  change,
  fields,
  theme,
}: {
  model: PaseoModel;
  change?: PreviewModel["change"];
  fields?: readonly ModelDiffField[];
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const isRemoved = change === "removed";
  const isDefault = model.isDefault === true;
  const changedFields = change === "changed" && fields ? fields : [];
  const thinkingOptions = model.thinkingOptions ?? [];

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 10,
        paddingVertical: 10,
      }}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Text
            selectable
            style={{
              color: isRemoved ? theme.colors.foregroundMuted : theme.colors.foreground,
              fontSize: 13,
              fontWeight: "600",
              lineHeight: 18,
              ...(isRemoved ? { textDecorationLine: "line-through" } : {}),
            }}
          >
            {model.label}
          </Text>
          {isDefault ? <Badge label={t("catalog.defaultBadge")} tone="accent" theme={theme} /> : null}
          {change && change !== "unchanged" ? (
            <Badge
              label={t(`diff.${change}`)}
              tone={CHANGE_TONE[change]}
              size="md"
              pill
              theme={theme}
            />
          ) : null}
        </View>

        {model.id !== model.label ? (
          <Text
            selectable
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: 12,
              lineHeight: 16,
              ...(MONOSPACE_FONT ? { fontFamily: MONOSPACE_FONT } : {}),
            }}
          >
            {model.id}
          </Text>
        ) : null}

        {model.description ? (
          <Text
            selectable
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: 12,
              lineHeight: 17,
            }}
          >
            {model.description}
          </Text>
        ) : null}

        {changedFields.length > 0 ? (
          <Text
            selectable
            style={{
              color: toneColor(theme, "warning"),
              fontSize: 12,
              lineHeight: 16,
            }}
          >
            {t("results.changedFields", {
              fields: changedFields.map((field) => t(`fields.${field}`)).join(" / "),
            })}
          </Text>
        ) : null}

        {thinkingOptions.length > 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5, paddingTop: 2 }}>
            {thinkingOptions.map((option) => (
              <Badge
                key={option.id}
                label={
                  option.isDefault
                    ? `${option.label} · ${t("catalog.defaultThinkingBadge")}`
                    : option.label
                }
                tone={option.isDefault ? "accent" : "muted"}
                theme={theme}
              />
            ))}
          </View>
        ) : null}
      </View>

      <CopyIdButton modelId={model.id} theme={theme} />
    </View>
  );
}

function ModelListBox({
  models,
  theme,
}: {
  models: readonly PaseoModel[];
  theme: PluginTheme;
}) {
  return (
    <View
      style={{
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
        paddingHorizontal: 12,
      }}
    >
      {models.map((model, index) => (
        <Fragment key={`${model.id}-${index}`}>
          {index > 0 ? <View style={{ height: 1, backgroundColor: theme.colors.border }} /> : null}
          <ModelItemRow model={model} theme={theme} />
        </Fragment>
      ))}
    </View>
  );
}

function SegmentedPill({
  label,
  active,
  onPress,
  theme,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  theme: PluginTheme;
}) {
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: active ? theme.colors.border : "transparent",
        backgroundColor: active ? theme.colors.surface1 : "transparent",
        opacity: pressed ? 0.75 : 1,
      })}
    >
      <Text
        style={{
          color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
          fontSize: 12,
          fontWeight: active ? "600" : "500",
          lineHeight: 16,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function CurrentCatalogView({
  catalog,
  strategy,
  loading,
  error,
  locale,
  onRetry,
  canPreview,
  previewPending,
  onPreview,
  canRefresh,
  refreshPending,
  onRefresh,
  theme,
}: {
  catalog: ProviderCatalogState;
  strategy: CatalogStrategy;
  loading: boolean;
  error?: string;
  locale: string;
  onRetry: () => void;
  canPreview: boolean;
  previewPending: boolean;
  onPreview: () => void;
  canRefresh: boolean;
  refreshPending: boolean;
  onRefresh: () => void;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<"list" | "json">("list");

  const effectiveCount = catalog.effectiveModels.length;
  const showSearch = viewMode === "list" && effectiveCount > SEARCH_THRESHOLD;
  const filteredEffective = useMemo(
    () => (showSearch ? filterModels(catalog.effectiveModels, search) : catalog.effectiveModels),
    [catalog.effectiveModels, search, showSearch],
  );

  function handleCopyJson() {
    void copyText(catalog.rawConfigJson)
      .then(() => {
        toast.show(t("catalog.copiedJson"), { variant: "success", durationMs: 1800 });
      })
      .catch(() => {
        toast.error(t("catalog.copyFailed"));
      });
  }

  if (loading) {
    return (
      <View style={{ paddingVertical: 20, alignItems: "center" }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
          {t("catalog.loading")}
        </Text>
      </View>
    );
  }

  if (error) {
    return (
      <Callout
        tone="danger"
        message={t("catalog.loadError", { error })}
        action={{ label: t("overview.retry"), icon: "refresh-cw", onPress: onRetry }}
        theme={theme}
      />
    );
  }

  const sourceBadge: { label: string; tone: StatusTone } =
    catalog.sourceKind === "configured"
      ? { label: t("catalog.sourceConfigured"), tone: "success" }
      : catalog.sourceKind === "discovered"
        ? { label: t("catalog.sourceDiscovered"), tone: "accent" }
        : catalog.sourceKind === "invalid"
          ? { label: t("catalog.sourceInvalid"), tone: "danger" }
          : { label: t("catalog.sourceEmpty"), tone: "muted" };

  const fetchedTime =
    catalog.sourceKind === "discovered" && catalog.paseoFetchedAt
      ? formatTimestamp(catalog.paseoFetchedAt, locale)
      : undefined;

  const emptyHint =
    strategy === "inspect-only"
      ? t("catalog.emptyInspectOnlyHint")
      : strategy === "discovery-refresh"
        ? t("catalog.emptyDiscoveryHint")
        : catalog.hasExplicitEmptyModels
          ? t("catalog.explicitEmptyNotice")
          : t("catalog.emptyHint");

  const emptyAction =
    strategy === "discovery-refresh" && canRefresh
      ? {
          label: refreshPending ? t("detail.refreshingNow") : t("catalog.runRefreshAction"),
          icon: "refresh-cw" as const,
          busy: refreshPending,
          disabled: refreshPending,
          onPress: onRefresh,
        }
      : strategy === "file-sync" && canPreview
        ? {
            label: previewPending ? t("overview.previewing") : t("catalog.runPreviewAction"),
            icon: "eye" as const,
            busy: previewPending,
            disabled: previewPending,
            onPress: onPreview,
          }
        : undefined;

  return (
    <View style={{ gap: 10 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", flex: 1 }}>
          <Badge label={sourceBadge.label} tone={sourceBadge.tone} size="md" pill theme={theme} />
          {effectiveCount > 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
              {t("catalog.modelCount", { count: effectiveCount })}
            </Text>
          ) : null}
          {catalog.defaultModel ? (
            <Text
              numberOfLines={1}
              style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}
            >
              · {t("catalog.defaultModelMeta", { model: catalog.defaultModel.label })}
            </Text>
          ) : null}
          {fetchedTime ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
              · {t("results.refreshFetchedAt", { time: fetchedTime })}
            </Text>
          ) : null}
        </View>

        <View
          style={{
            flexDirection: "row",
            padding: 2,
            gap: 2,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface2,
          }}
        >
          <SegmentedPill
            label={t("catalog.viewList")}
            active={viewMode === "list"}
            onPress={() => setViewMode("list")}
            theme={theme}
          />
          <SegmentedPill
            label={t("catalog.viewJson")}
            active={viewMode === "json"}
            onPress={() => setViewMode("json")}
            theme={theme}
          />
        </View>
      </View>

      {catalog.configured.state === "invalid" ? (
        <Callout
          tone="danger"
          message={t("catalog.invalidModelsError", { error: catalog.configured.error })}
          theme={theme}
        />
      ) : null}

      {catalog.additional.state === "invalid" ? (
        <Callout
          tone="danger"
          message={t("catalog.invalidAdditionalError", { error: catalog.additional.error })}
          theme={theme}
        />
      ) : null}

      {viewMode === "json" ? (
        <View style={{ gap: 8 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text
              selectable
              style={{
                color: theme.colors.foregroundMuted,
                fontSize: 12,
                lineHeight: 16,
                ...(MONOSPACE_FONT ? { fontFamily: MONOSPACE_FONT } : {}),
              }}
            >
              {t("catalog.jsonTarget", { provider: catalog.provider })}
            </Text>
            <ActionButton
              icon="copy"
              label={t("catalog.copyJson")}
              variant="secondary"
              compact
              onPress={handleCopyJson}
              theme={theme}
            />
          </View>
          <View
            style={{
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface2,
              padding: 12,
            }}
          >
            <Text
              selectable
              style={{
                color: theme.colors.foreground,
                fontSize: 12,
                lineHeight: 18,
                ...(MONOSPACE_FONT ? { fontFamily: MONOSPACE_FONT } : {}),
              }}
            >
              {catalog.rawConfigJson}
            </Text>
          </View>
        </View>
      ) : (
        <>
          {catalog.sourceKind === "discovered" ? (
            <Callout
              message={
                catalog.hasExplicitEmptyModels
                  ? t("catalog.explicitEmptyNotice")
                  : t("catalog.unsetNotice")
              }
              theme={theme}
            />
          ) : null}

          {catalog.hasAdditionalOverlay ? (
            <Callout
              tone="warning"
              title={t("catalog.additionalHeader", { count: catalog.additionalModels.length })}
              message={t("catalog.additionalHint")}
              theme={theme}
            />
          ) : null}

          {showSearch ? (
            <SearchField
              value={search}
              onChangeText={setSearch}
              placeholder={t("catalog.searchPlaceholder")}
              clearLabel={t("catalog.clearSearch")}
              theme={theme}
            />
          ) : null}

          {effectiveCount === 0 ? (
            <EmptyPanel
              icon="layers"
              title={t("catalog.emptyTitle")}
              hint={emptyHint}
              action={emptyAction}
              theme={theme}
            />
          ) : filteredEffective.length > 0 ? (
            <ModelListBox models={filteredEffective} theme={theme} />
          ) : (
            <View
              style={{
                paddingVertical: 16,
                paddingHorizontal: 12,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
                alignItems: "center",
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
                {t("catalog.searchNoMatches", { query: search.trim() })}
              </Text>
            </View>
          )}
        </>
      )}
    </View>
  );
}

export function DiffResultView({
  entry,
  strategy,
  enabled,
  canPreview,
  canApply,
  canRefresh,
  previewPending,
  syncPending,
  refreshPending,
  locale,
  onPreview,
  onApply,
  onRefresh,
  onRequestClearOverride,
  theme,
}: {
  entry?: ProviderOperationEntry;
  strategy: CatalogStrategy;
  enabled: boolean;
  canPreview: boolean;
  canApply: boolean;
  canRefresh: boolean;
  previewPending: boolean;
  syncPending: boolean;
  refreshPending: boolean;
  locale: string;
  onPreview: () => void;
  onApply: () => void;
  onRefresh: () => void;
  onRequestClearOverride?: () => void;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const translate = t as TranslateFn;
  const [search, setSearch] = useState("");
  const [filterKind, setFilterKind] = useState<DiffFilterKind>("all");
  const [showUnchanged, setShowUnchanged] = useState(false);

  const okModels = entry?.result.status === "ok" ? entry.result.models : undefined;
  const visible = useMemo(
    () => (okModels ? filterDiffModels(okModels, search, filterKind, showUnchanged) : []),
    [okModels, search, filterKind, showUnchanged],
  );

  if (!entry) {
    if (strategy === "discovery-refresh") {
      return (
        <EmptyPanel
          icon="refresh-cw"
          title={t("catalog.noRefreshTitle")}
          hint={enabled ? t("catalog.noRefreshHint") : t("catalog.noRefreshDisabledHint")}
          action={
            enabled
              ? {
                  label: refreshPending ? t("detail.refreshingNow") : t("catalog.runRefreshAction"),
                  icon: "refresh-cw",
                  disabled: !canRefresh,
                  busy: refreshPending,
                  onPress: onRefresh,
                }
              : undefined
          }
          theme={theme}
        />
      );
    }

    return (
      <EmptyPanel
        icon="eye"
        title={t("catalog.noPreviewTitle")}
        hint={
          strategy === "inspect-only"
            ? t("catalog.noInspectDiffHint")
            : enabled
              ? t("catalog.noPreviewHint")
              : t("catalog.noPreviewDisabledHint")
        }
        action={
          strategy === "file-sync" && enabled
            ? {
                label: previewPending ? t("overview.previewing") : t("catalog.runPreviewAction"),
                icon: "eye",
                disabled: !canPreview,
                busy: previewPending,
                onPress: onPreview,
              }
            : undefined
        }
        theme={theme}
      />
    );
  }

  const outcome = describeProviderOutcome(entry);
  const timestamp = formatTimestamp(new Date(entry.updatedAt).toISOString(), locale);
  const { result } = entry;

  if (result.status !== "ok") {
    return (
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Badge label={t(`results.${outcome.key}`)} tone={outcome.tone} size="md" pill theme={theme} />
          {timestamp ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{timestamp}</Text>
          ) : null}
        </View>
        {result.status === "error" ? (
          <Callout tone="danger" message={formatDiagnostic(result.error, translate)} theme={theme} />
        ) : (
          <Callout message={formatDiagnostic(result.reason, translate)} theme={theme} />
        )}
      </View>
    );
  }

  const { counts } = result;
  const hasChanges = hasPreviewChanges(result);
  const changeNotices = outcome.isRefresh ? [] : resultChangeNotices(result, outcome.isPreview);
  const totalModels = result.models.length;
  const showSearch = totalModels > SEARCH_THRESHOLD;
  const fetchedAt =
    outcome.isRefresh && "fetchedAt" in result && result.fetchedAt
      ? formatTimestamp(result.fetchedAt, locale)
      : undefined;
  const maskedByStaticOverride =
    outcome.isRefresh && "maskedByStaticOverride" in result && result.maskedByStaticOverride;

  const filterPills: { kind: DiffFilterKind; label: string }[] = [
    { kind: "all", label: t("results.filterAll", { count: totalModels }) },
    ...(counts.added > 0 ? [{ kind: "added" as const, label: t("results.filterAdded", { count: counts.added }) }] : []),
    ...(counts.changed > 0 ? [{ kind: "changed" as const, label: t("results.filterChanged", { count: counts.changed }) }] : []),
    ...(counts.removed > 0 ? [{ kind: "removed" as const, label: t("results.filterRemoved", { count: counts.removed }) }] : []),
    ...(counts.unchanged > 0 ? [{ kind: "unchanged" as const, label: t("results.filterUnchanged", { count: counts.unchanged }) }] : []),
  ];

  const headerInfo = outcome.isRefresh
    ? fetchedAt
      ? `${t("results.refreshInfo")} · ${t("results.refreshFetchedAt", { time: fetchedAt })}`
      : t("results.refreshInfo")
    : outcome.isPreview
      ? t("results.previewInfo")
      : t("results.syncInfo");

  return (
    <View style={{ gap: 10 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", flex: 1 }}>
          <Badge label={t(`results.${outcome.key}`)} tone={outcome.tone} size="md" pill theme={theme} />
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
            {headerInfo}
          </Text>
        </View>
        {timestamp ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{timestamp}</Text>
        ) : null}
      </View>

      {maskedByStaticOverride ? (
        <Callout
          tone="warning"
          message={t("results.refreshMaskedNotice")}
          action={
            onRequestClearOverride
              ? {
                  label: t("detail.clearOverrideAction"),
                  icon: "trash-2",
                  onPress: onRequestClearOverride,
                }
              : undefined
          }
          theme={theme}
        />
      ) : null}

      {outcome.isPreview && hasChanges ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.accent,
            backgroundColor: theme.colors.surface2,
          }}
        >
          <DiffChips counts={counts} theme={theme} />
          <ActionButton
            icon="check"
            label={syncPending ? t("overview.syncing") : t("detail.applyChanges")}
            variant="primary"
            compact
            disabled={!canApply}
            busy={syncPending}
            onPress={onApply}
            theme={theme}
          />
        </View>
      ) : (
        <DiffChips counts={counts} theme={theme} />
      )}

      {changeNotices.length > 0 ? (
        <View style={{ gap: 6 }}>
          {changeNotices.map((notice) => (
            <Callout key={notice} message={t(`results.changeNotices.${notice}`)} theme={theme} />
          ))}
        </View>
      ) : null}

      {totalModels === 0 ? (
        <Callout
          tone="warning"
          message={
            outcome.isRefresh
              ? t("results.noModelsInDiscovery")
              : t("results.noModelsInSource")
          }
          theme={theme}
        />
      ) : (
        <View style={{ gap: 8 }}>
          {filterPills.length > 2 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
              {filterPills.map((pill) => (
                <SegmentedPill
                  key={pill.kind}
                  label={pill.label}
                  active={filterKind === pill.kind}
                  onPress={() => setFilterKind(pill.kind)}
                  theme={theme}
                />
              ))}
            </View>
          ) : null}

          {showSearch ? (
            <SearchField
              value={search}
              onChangeText={setSearch}
              placeholder={t("catalog.searchPlaceholder")}
              clearLabel={t("catalog.clearSearch")}
              theme={theme}
            />
          ) : null}

          {filterKind === "all" && !hasChanges && !showUnchanged && !search.trim() ? (
            <Callout
              tone="success"
              message={
                outcome.isRefresh
                  ? t("catalog.allRefreshUnchangedBanner", { count: counts.unchanged })
                  : t("catalog.allUnchangedBanner", { count: counts.unchanged })
              }
              theme={theme}
            />
          ) : null}

          {visible.length > 0 ? (
            <View
              style={{
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
                paddingHorizontal: 12,
              }}
            >
              {visible.map((item, index) => (
                <Fragment key={`${item.model.id}-${item.change}-${index}`}>
                  {index > 0 ? <View style={{ height: 1, backgroundColor: theme.colors.border }} /> : null}
                  <ModelItemRow
                    model={item.model}
                    change={item.change}
                    fields={item.fields}
                    theme={theme}
                  />
                </Fragment>
              ))}
            </View>
          ) : search.trim().length > 0 ? (
            <View
              style={{
                paddingVertical: 16,
                paddingHorizontal: 12,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
                alignItems: "center",
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
                {t("catalog.searchNoMatches", { query: search.trim() })}
              </Text>
            </View>
          ) : null}

          {filterKind === "all" && counts.unchanged > 0 && !search.trim() ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: showUnchanged }}
              onPress={() => setShowUnchanged((value) => !value)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                alignSelf: "flex-start",
                paddingVertical: 4,
                opacity: pressed ? 0.65 : 1,
              })}
            >
              <Icon
                name={showUnchanged ? "chevron-down" : "chevron-right"}
                size={14}
                color={theme.colors.foregroundMuted}
              />
              <Text
                style={{
                  color: theme.colors.foregroundMuted,
                  fontSize: 12,
                  fontWeight: "500",
                  lineHeight: 17,
                }}
              >
                {showUnchanged
                  ? t("results.hideUnchanged")
                  : t("results.showUnchanged", { count: counts.unchanged })}
              </Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}
