import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { copyText, Icon, useToast } from "@getpaseo/plugin/client/ui";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  applyThinkingDefaults,
  sortCatalogModels,
  type ManualCatalogDrift,
} from "../../shared/catalog-transform";
import {
  hasPreviewChanges,
  restoreModelMetadata,
  type ModelDiffField,
  type PaseoModel,
  type PreviewModel,
} from "../../shared/model";
import type { ModelsDevSearchOutput } from "../../shared/rpc";
import type { AutoSyncMode, CatalogStrategy, ModelSortMode, SyncProvider } from "../../shared/settings";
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
import type { ProviderSourcePatch } from "../use-model-sync";
import { filterDiffModels, type DiffFilterKind } from "../workspace-state";
import { ModelEditorPanel } from "./model-editor-panel";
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

function IconActionButton({
  icon,
  label,
  disabled,
  onPress,
  theme,
}: {
  icon: string;
  label: string;
  disabled?: boolean;
  onPress: () => void;
  theme: PluginTheme;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        padding: 5,
        borderRadius: 6,
        backgroundColor: pressed && !disabled ? theme.colors.surface2 : "transparent",
        opacity: disabled ? 0.3 : pressed ? 0.8 : 1,
      })}
    >
      <Icon name={icon} size={13} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

export interface ModelRowReorderControls {
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMoveTop: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
}

export function ModelItemRow({
  model,
  change,
  fields,
  isCustom,
  editable,
  editDisabled,
  onEdit,
  onDeleteOrHide,
  thinkingEditable,
  thinkingDisabled,
  customThinkingEffort,
  onSelectThinkingEffort,
  onResetThinkingEffort,
  reorderControls,
  theme,
}: {
  model: PaseoModel;
  change?: PreviewModel["change"];
  fields?: readonly ModelDiffField[];
  isCustom?: boolean;
  editable?: boolean;
  editDisabled?: boolean;
  onEdit?: () => void;
  onDeleteOrHide?: () => void;
  thinkingEditable?: boolean;
  thinkingDisabled?: boolean;
  customThinkingEffort?: string;
  onSelectThinkingEffort?: (effortId: string) => void;
  onResetThinkingEffort?: () => void;
  reorderControls?: ModelRowReorderControls;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const isRemoved = change === "removed";
  const isDefault = model.isDefault === true;
  const changedFields = change === "changed" && fields ? fields : [];
  const thinkingOptions = model.thinkingOptions ?? [];
  const hasCustomThinking =
    Boolean(customThinkingEffort) &&
    thinkingOptions.some((option) => option.id === customThinkingEffort);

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
          {isCustom ? <Badge label={t("catalog.customModelBadge")} tone="accent" theme={theme} /> : null}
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
            {thinkingOptions.map((option) => {
              const isSelected = option.isDefault === true;
              const chipLabel = isSelected
                ? hasCustomThinking && customThinkingEffort === option.id
                  ? `${option.label} · ${t("catalog.thinkingCustomBadge")}`
                  : `${option.label} · ${t("catalog.defaultThinkingBadge")}`
                : option.label;

              if (thinkingEditable && onSelectThinkingEffort) {
                return (
                  <Pressable
                    key={option.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSelected, disabled: thinkingDisabled }}
                    accessibilityLabel={t("catalog.thinkingSelectA11y", {
                      model: model.label,
                      effort: option.label,
                    })}
                    disabled={thinkingDisabled}
                    onPress={() => onSelectThinkingEffort(option.id)}
                    style={({ pressed }) => ({
                      paddingHorizontal: 7,
                      paddingVertical: 2,
                      borderRadius: 5,
                      borderWidth: 1,
                      borderColor: isSelected ? theme.colors.accent : theme.colors.border,
                      backgroundColor: isSelected ? theme.colors.surface1 : theme.colors.surface2,
                      opacity: thinkingDisabled ? 0.5 : pressed ? 0.72 : 1,
                    })}
                  >
                    <Text
                      style={{
                        color: isSelected ? theme.colors.accent : theme.colors.foregroundMuted,
                        fontSize: 11,
                        fontWeight: isSelected ? "600" : "500",
                        lineHeight: 15,
                      }}
                    >
                      {chipLabel}
                    </Text>
                  </Pressable>
                );
              }

              return (
                <Badge
                  key={option.id}
                  label={chipLabel}
                  tone={isSelected ? "accent" : "muted"}
                  theme={theme}
                />
              );
            })}
            {thinkingEditable && hasCustomThinking && onResetThinkingEffort ? (
              <IconActionButton
                icon="rotate-ccw"
                label={t("catalog.thinkingResetModel", { model: model.label })}
                disabled={thinkingDisabled}
                onPress={onResetThinkingEffort}
                theme={theme}
              />
            ) : null}
          </View>
        ) : null}
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
        {reorderControls ? (
          <>
            <IconActionButton
              icon="chevrons-up"
              label={t("catalog.sortMoveTop", { model: model.label })}
              disabled={!reorderControls.canMoveUp}
              onPress={reorderControls.onMoveTop}
              theme={theme}
            />
            <IconActionButton
              icon="arrow-up"
              label={t("catalog.sortMoveUp", { model: model.label })}
              disabled={!reorderControls.canMoveUp}
              onPress={reorderControls.onMoveUp}
              theme={theme}
            />
            <IconActionButton
              icon="arrow-down"
              label={t("catalog.sortMoveDown", { model: model.label })}
              disabled={!reorderControls.canMoveDown}
              onPress={reorderControls.onMoveDown}
              theme={theme}
            />
          </>
        ) : null}
        {editable && !isRemoved && onEdit ? (
          <IconActionButton
            icon="pencil"
            label={t("catalog.editModelA11y", { model: model.label })}
            disabled={editDisabled}
            onPress={onEdit}
            theme={theme}
          />
        ) : null}
        {editable && !isRemoved && onDeleteOrHide ? (
          <IconActionButton
            icon={isCustom ? "trash-2" : "eye-off"}
            label={
              isCustom
                ? t("catalog.deleteCustomModelA11y", { model: model.label })
                : t("catalog.hideModelA11y", { model: model.label })
            }
            disabled={editDisabled}
            onPress={onDeleteOrHide}
            theme={theme}
          />
        ) : null}
        <CopyIdButton modelId={model.id} theme={theme} />
      </View>
    </View>
  );
}

function ModelListBox({
  models,
  customModelIds,
  editable,
  editDisabled,
  onEditModel,
  onDeleteOrHideModel,
  thinkingEditable,
  thinkingDisabled,
  modelThinkingDefaults,
  onSelectThinkingEffort,
  onResetThinkingEffort,
  reorderEnabled,
  onMoveModel,
  theme,
}: {
  models: readonly PaseoModel[];
  customModelIds?: ReadonlySet<string>;
  editable?: boolean;
  editDisabled?: boolean;
  onEditModel?: (model: PaseoModel) => void;
  onDeleteOrHideModel?: (model: PaseoModel) => void;
  thinkingEditable?: boolean;
  thinkingDisabled?: boolean;
  modelThinkingDefaults?: Readonly<Record<string, string>>;
  onSelectThinkingEffort?: (modelId: string, effortId: string) => void;
  onResetThinkingEffort?: (modelId: string) => void;
  reorderEnabled?: boolean;
  onMoveModel?: (modelId: string, direction: "top" | "up" | "down") => void;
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
          <ModelItemRow
            model={model}
            isCustom={customModelIds?.has(model.id)}
            editable={editable}
            editDisabled={editDisabled}
            onEdit={onEditModel ? () => onEditModel(model) : undefined}
            onDeleteOrHide={onDeleteOrHideModel ? () => onDeleteOrHideModel(model) : undefined}
            thinkingEditable={thinkingEditable}
            thinkingDisabled={thinkingDisabled}
            customThinkingEffort={modelThinkingDefaults?.[model.id]}
            onSelectThinkingEffort={
              onSelectThinkingEffort
                ? (effortId) => onSelectThinkingEffort(model.id, effortId)
                : undefined
            }
            onResetThinkingEffort={
              onResetThinkingEffort ? () => onResetThinkingEffort(model.id) : undefined
            }
            reorderControls={
              reorderEnabled && onMoveModel
                ? {
                    canMoveUp: index > 0,
                    canMoveDown: index < models.length - 1,
                    onMoveTop: () => onMoveModel(model.id, "top"),
                    onMoveUp: () => onMoveModel(model.id, "up"),
                    onMoveDown: () => onMoveModel(model.id, "down"),
                  }
                : undefined
            }
            theme={theme}
          />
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

function sameStringArray(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export function CurrentCatalogView({
  catalog,
  baseProvider,
  strategy,
  autoSyncMode,
  disabledInPaseo,
  modelSortMode,
  modelOrder,
  modelThinkingDefaults,
  customModels,
  excludedModels,
  manualCatalogDrift,
  applyingManualEdits,
  savingPreferences,
  operationBusy,
  syncPending,
  loading,
  error,
  locale,
  onRetry,
  canPreview,
  canSync,
  previewPending,
  onPreview,
  onSync,
  canRefresh,
  refreshPending,
  onRefresh,
  onSavePreferences,
  onSaveAndSync,
  onSaveCustomModel,
  onDeleteOrHideModel,
  onRestoreHiddenModel,
  onRestoreAllHiddenModels,
  onReapplyManualEdits,
  onSearchModelsDev,
  theme,
}: {
  catalog: ProviderCatalogState;
  baseProvider?: SyncProvider;
  strategy: CatalogStrategy;
  autoSyncMode: AutoSyncMode;
  disabledInPaseo: boolean;
  modelSortMode: ModelSortMode;
  modelOrder?: readonly string[];
  modelThinkingDefaults?: Readonly<Record<string, string>>;
  customModels: readonly PaseoModel[];
  excludedModels: readonly PaseoModel[];
  manualCatalogDrift: ManualCatalogDrift;
  applyingManualEdits: boolean;
  savingPreferences: boolean;
  operationBusy: boolean;
  syncPending: boolean;
  loading: boolean;
  error?: string;
  locale: string;
  onRetry: () => void;
  canPreview: boolean;
  canSync: boolean;
  previewPending: boolean;
  onPreview: () => void;
  onSync: () => void;
  canRefresh: boolean;
  refreshPending: boolean;
  onRefresh: () => void;
  onSavePreferences: (patch: ProviderSourcePatch) => Promise<boolean>;
  onSaveAndSync: (patch: ProviderSourcePatch) => Promise<boolean>;
  onSaveCustomModel: (model: PaseoModel, originalId?: string) => Promise<boolean>;
  onDeleteOrHideModel: (model: PaseoModel) => Promise<boolean>;
  onRestoreHiddenModel: (model: PaseoModel) => Promise<boolean>;
  onRestoreAllHiddenModels: () => Promise<boolean>;
  onReapplyManualEdits: () => Promise<boolean>;
  onSearchModelsDev: (input: {
    query?: string;
    provider?: string;
    limit?: number;
    forceRefresh?: boolean;
  }) => Promise<ModelsDevSearchOutput>;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<"list" | "json">("list");
  const [draftSortMode, setDraftSortMode] = useState<ModelSortMode>(modelSortMode);
  const [draftOrder, setDraftOrder] = useState<string[]>(() => [...(modelOrder ?? [])]);
  const [thinkingResetPendingSync, setThinkingResetPendingSync] = useState(false);
  const [editorState, setEditorState] = useState<
    { mode: "add" } | { mode: "edit"; model: PaseoModel } | null
  >(null);

  const savedOrderKey = (modelOrder ?? []).join("\u0000");
  useEffect(() => {
    setDraftSortMode(modelSortMode);
    setDraftOrder([...(modelOrder ?? [])]);
  }, [catalog.provider, modelSortMode, savedOrderKey]);

  useEffect(() => {
    setEditorState(null);
  }, [catalog.provider]);

  // Clear local reset-sync reminder when switching provider or once Paseo config updates.
  useEffect(() => {
    setThinkingResetPendingSync(false);
  }, [catalog.provider, catalog.rawConfigJson]);

  const effectiveCount = catalog.effectiveModels.length;
  const canEditModels = !disabledInPaseo;
  const manualEditBusy = savingPreferences || operationBusy || applyingManualEdits;
  const customModelIds = useMemo(
    () => new Set(customModels.map((item) => item.id)),
    [customModels],
  );
  const existingModelIds = useMemo(
    () => catalog.effectiveModels.map((item) => item.id),
    [catalog.effectiveModels],
  );
  const canEditOrder = strategy === "file-sync" && !disabledInPaseo && effectiveCount > 1;
  const canEditThinking = !disabledInPaseo && effectiveCount > 0;
  const hasAnyThinkingOptions = useMemo(
    () => catalog.effectiveModels.some((model) => (model.thinkingOptions?.length ?? 0) > 0),
    [catalog.effectiveModels],
  );
  const thinkingOverrideCount = useMemo(
    () => Object.keys(modelThinkingDefaults ?? {}).length,
    [modelThinkingDefaults],
  );

  // Preview custom/sorted ordering + thinking overrides live in the catalog list.
  const displayedModels = useMemo(() => {
    const ordered =
      strategy === "file-sync"
        ? sortCatalogModels(
            catalog.effectiveModels,
            draftSortMode,
            draftSortMode === "custom" ? draftOrder : undefined,
          )
        : catalog.effectiveModels;
    return applyThinkingDefaults(ordered, modelThinkingDefaults);
  }, [catalog.effectiveModels, strategy, draftSortMode, draftOrder, modelThinkingDefaults]);

  const showSearch = viewMode === "list" && effectiveCount > SEARCH_THRESHOLD;
  const trimmedSearch = search.trim();
  const hasActiveSearch = showSearch && trimmedSearch.length > 0;

  useEffect(() => {
    if (!showSearch && search !== "") {
      setSearch("");
    }
  }, [showSearch, search]);

  const filteredEffective = useMemo(
    () => (showSearch ? filterModels(displayedModels, search) : displayedModels),
    [displayedModels, search, showSearch],
  );

  const sortDirty =
    strategy === "file-sync" &&
    (draftSortMode !== modelSortMode ||
      (draftSortMode === "custom" && !sameStringArray(draftOrder, modelOrder)));

  const hasSavedSortOverride =
    strategy === "file-sync" && (modelSortMode !== "source" || (modelOrder?.length ?? 0) > 0);

  const hasUnsyncedThinkingOverrides = useMemo(() => {
    if (strategy !== "file-sync" || !modelThinkingDefaults) return false;
    for (const [modelId, effortId] of Object.entries(modelThinkingDefaults)) {
      const model = catalog.effectiveModels.find((item) => item.id === modelId);
      if (!model?.thinkingOptions?.length) continue;
      const target = model.thinkingOptions.find((option) => option.id === effortId);
      if (target && target.isDefault !== true) {
        return true;
      }
    }
    return false;
  }, [strategy, modelThinkingDefaults, catalog.effectiveModels]);

  function handleSelectSortMode(nextMode: ModelSortMode) {
    setDraftSortMode(nextMode);
    if (nextMode === "custom" && draftOrder.length === 0) {
      setDraftOrder(displayedModels.map((model) => model.id));
    }
  }

  function handleMoveModel(modelId: string, direction: "top" | "up" | "down") {
    const baseIds = displayedModels.map((model) => model.id);
    const index = baseIds.indexOf(modelId);
    if (index < 0) return;
    const next = [...baseIds];
    if (direction === "top" && index > 0) {
      next.splice(index, 1);
      next.unshift(modelId);
    } else if (direction === "up" && index > 0) {
      const prev = next[index - 1]!;
      next[index - 1] = modelId;
      next[index] = prev;
    } else if (direction === "down" && index < next.length - 1) {
      const after = next[index + 1]!;
      next[index + 1] = modelId;
      next[index] = after;
    } else {
      return;
    }
    setDraftSortMode("custom");
    setDraftOrder(next);
  }

  function buildOrderPatch(): ProviderSourcePatch {
    if (draftSortMode === "custom") {
      const orderToSave =
        draftOrder.length > 0 ? draftOrder : displayedModels.map((model) => model.id);
      return { modelSortMode: "custom", modelOrder: orderToSave };
    }
    return { modelSortMode: draftSortMode === "source" ? null : draftSortMode, modelOrder: null };
  }

  function handleSelectThinkingEffort(modelId: string, effortId: string) {
    if (modelThinkingDefaults?.[modelId] === effortId) return;
    const next: Record<string, string> = { ...(modelThinkingDefaults ?? {}), [modelId]: effortId };
    void onSavePreferences({ modelThinkingDefaults: next });
  }

  function handleResetThinkingEffort(modelId: string) {
    if (!modelThinkingDefaults || !(modelId in modelThinkingDefaults)) return;
    const next = { ...modelThinkingDefaults };
    delete next[modelId];
    void onSavePreferences({
      modelThinkingDefaults: Object.keys(next).length > 0 ? next : null,
    }).then((saved) => {
      if (saved && strategy === "file-sync") {
        setThinkingResetPendingSync(true);
      }
    });
  }

  function handleResetAllThinking() {
    void onSavePreferences({ modelThinkingDefaults: null }).then((saved) => {
      if (saved && strategy === "file-sync") {
        setThinkingResetPendingSync(true);
      }
    });
  }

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
    canRefresh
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
        : canEditModels
          ? {
              label: t("catalog.addModel"),
              icon: "plus" as const,
              disabled: manualEditBusy,
              onPress: () => setEditorState({ mode: "add" }),
            }
          : undefined;

  if (editorState) {
    return (
      <ModelEditorPanel
        provider={catalog.provider}
        baseProvider={baseProvider}
        strategy={strategy}
        initialModel={editorState.mode === "edit" ? restoreModelMetadata(editorState.model, customModels) : undefined}
        existingModelIds={existingModelIds}
        locale={locale}
        busy={manualEditBusy}
        onSearchModelsDev={onSearchModelsDev}
        onSave={onSaveCustomModel}
        onCancel={() => setEditorState(null)}
        theme={theme}
      />
    );
  }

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

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {canEditModels ? (
            <ActionButton
              icon="plus"
              label={t("catalog.addModel")}
              variant="secondary"
              compact
              disabled={manualEditBusy}
              onPress={() => setEditorState({ mode: "add" })}
              theme={theme}
            />
          ) : null}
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
      </View>

      {canEditModels && manualCatalogDrift.hasDrift ? (
        <Callout
          tone="warning"
          title={t("catalog.manualDriftTitle")}
          message={t("catalog.manualDriftMessage", {
            missing: manualCatalogDrift.missingCustomIds.length,
            outdated: manualCatalogDrift.outdatedCustomIds.length,
            excluded: manualCatalogDrift.presentExcludedIds.length,
          })}
          action={{
            label: applyingManualEdits
              ? t("catalog.reapplyingManualEdits")
              : t("catalog.reapplyManualEdits"),
            icon: "refresh-cw",
            busy: applyingManualEdits,
            disabled: manualEditBusy,
            onPress: () => void onReapplyManualEdits(),
          }}
          theme={theme}
        />
      ) : null}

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

          {canEditOrder ? (
            <View
              style={{
                borderRadius: 8,
                borderWidth: 1,
                borderColor: sortDirty ? theme.colors.accent : theme.colors.border,
                backgroundColor: theme.colors.surface2,
                paddingHorizontal: 10,
                paddingVertical: 8,
                gap: 8,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                    {t("catalog.sortLabel")}
                  </Text>
                  <View
                    style={{
                      flexDirection: "row",
                      padding: 2,
                      gap: 2,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      backgroundColor: theme.colors.surface0,
                    }}
                  >
                    <SegmentedPill
                      label={t("catalog.sortSource")}
                      active={draftSortMode === "source"}
                      onPress={() => handleSelectSortMode("source")}
                      theme={theme}
                    />
                    <SegmentedPill
                      label={t("catalog.sortLabelAsc")}
                      active={draftSortMode === "label-asc"}
                      onPress={() => handleSelectSortMode("label-asc")}
                      theme={theme}
                    />
                    <SegmentedPill
                      label={t("catalog.sortCustom")}
                      active={draftSortMode === "custom"}
                      onPress={() => handleSelectSortMode("custom")}
                      theme={theme}
                    />
                  </View>
                </View>

                {hasSavedSortOverride && !sortDirty ? (
                  <ActionButton
                    icon="rotate-ccw"
                    label={t("catalog.sortReset")}
                    variant="ghost"
                    compact
                    disabled={savingPreferences}
                    onPress={() => void onSavePreferences({ modelSortMode: null, modelOrder: null })}
                    theme={theme}
                  />
                ) : null}
              </View>

              {draftSortMode === "custom" && hasActiveSearch ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
                  {t("catalog.sortClearSearchToReorder")}
                </Text>
              ) : null}

              {sortDirty ? (
                <View style={{ gap: 6 }}>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
                    {t("catalog.sortPendingHint")}
                  </Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    {canSync ? (
                      <ActionButton
                        icon="refresh-cw"
                        label={syncPending ? t("overview.syncing") : t("catalog.sortSaveAndSync")}
                        variant="primary"
                        compact
                        busy={savingPreferences || syncPending}
                        disabled={savingPreferences || operationBusy || syncPending}
                        onPress={() => void onSaveAndSync(buildOrderPatch())}
                        theme={theme}
                      />
                    ) : null}
                    <ActionButton
                      icon="check"
                      label={t("catalog.sortSave")}
                      variant={canSync ? "secondary" : "primary"}
                      compact
                      busy={savingPreferences}
                      disabled={savingPreferences || operationBusy}
                      onPress={() => void onSavePreferences(buildOrderPatch())}
                      theme={theme}
                    />
                    <ActionButton
                      label={t("catalog.sortCancel")}
                      variant="ghost"
                      compact
                      disabled={savingPreferences || operationBusy}
                      onPress={() => {
                        setDraftSortMode(modelSortMode);
                        setDraftOrder([...(modelOrder ?? [])]);
                      }}
                      theme={theme}
                    />
                  </View>
                </View>
              ) : null}
            </View>
          ) : strategy === "discovery-refresh" && effectiveCount > 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              {t("catalog.discoveryOrderNote")}
            </Text>
          ) : null}

          {!disabledInPaseo && ((hasAnyThinkingOptions && canEditThinking) || thinkingOverrideCount > 0) ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              {hasAnyThinkingOptions && canEditThinking ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16, flex: 1 }}>
                  {strategy === "file-sync"
                    ? t("catalog.thinkingHintFileSync")
                    : t("catalog.thinkingHintDiscovery")}
                </Text>
              ) : (
                <View style={{ flex: 1 }} />
              )}
              {thinkingOverrideCount > 0 ? (
                <ActionButton
                  icon="rotate-ccw"
                  label={t("catalog.thinkingResetAll")}
                  variant="ghost"
                  compact
                  disabled={savingPreferences}
                  onPress={handleResetAllThinking}
                  theme={theme}
                />
              ) : null}
            </View>
          ) : null}

          {(hasUnsyncedThinkingOverrides || thinkingResetPendingSync) &&
          autoSyncMode !== "apply" &&
          canSync ? (
            <Callout
              tone="warning"
              message={t("catalog.thinkingSyncPendingNotice")}
              action={{
                label: syncPending ? t("overview.syncing") : t("detail.sync"),
                icon: "refresh-cw",
                busy: syncPending,
                disabled: savingPreferences || operationBusy || syncPending,
                onPress: onSync,
              }}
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
            <ModelListBox
              models={filteredEffective}
              customModelIds={customModelIds}
              editable={canEditModels}
              editDisabled={manualEditBusy}
              onEditModel={(model) => setEditorState({ mode: "edit", model })}
              onDeleteOrHideModel={(model) => void onDeleteOrHideModel(model)}
              thinkingEditable={canEditThinking}
              thinkingDisabled={savingPreferences}
              modelThinkingDefaults={modelThinkingDefaults}
              onSelectThinkingEffort={handleSelectThinkingEffort}
              onResetThinkingEffort={handleResetThinkingEffort}
              reorderEnabled={canEditOrder && draftSortMode === "custom" && !hasActiveSearch}
              onMoveModel={handleMoveModel}
              theme={theme}
            />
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

          {excludedModels.length > 0 ? (
            <View
              style={{
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface2,
                padding: 10,
                gap: 8,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Icon name="eye-off" size={13} color={theme.colors.foregroundMuted} />
                  <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                    {t("catalog.hiddenModelsTitle", { count: excludedModels.length })}
                  </Text>
                </View>
                {canEditModels ? (
                  <ActionButton
                    icon="rotate-ccw"
                    label={t("catalog.restoreAllHidden")}
                    variant="ghost"
                    compact
                    disabled={manualEditBusy}
                    onPress={() => void onRestoreAllHiddenModels()}
                    theme={theme}
                  />
                ) : null}
              </View>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
                {t("catalog.hiddenModelsHint")}
              </Text>
              <View
                style={{
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface0,
                  paddingHorizontal: 10,
                }}
              >
                {excludedModels.map((hidden, idx) => (
                  <Fragment key={hidden.id}>
                    {idx > 0 ? <View style={{ height: 1, backgroundColor: theme.colors.border }} /> : null}
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        paddingVertical: 8,
                      }}
                    >
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text
                          style={{
                            color: theme.colors.foregroundMuted,
                            fontSize: 13,
                            fontWeight: "500",
                            textDecorationLine: "line-through",
                          }}
                        >
                          {hidden.label}
                        </Text>
                        {hidden.id !== hidden.label ? (
                          <Text
                            style={{
                              color: theme.colors.foregroundMuted,
                              fontSize: 11,
                              ...(MONOSPACE_FONT ? { fontFamily: MONOSPACE_FONT } : {}),
                            }}
                          >
                            {hidden.id}
                          </Text>
                        ) : null}
                      </View>
                      {canEditModels ? (
                        <ActionButton
                          icon="rotate-ccw"
                          label={t("catalog.restoreModel")}
                          variant="secondary"
                          compact
                          disabled={manualEditBusy}
                          onPress={() => void onRestoreHiddenModel(hidden)}
                          theme={theme}
                        />
                      ) : null}
                    </View>
                  </Fragment>
                ))}
              </View>
            </View>
          ) : null}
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

      {"dedupedCount" in result && typeof result.dedupedCount === "number" && result.dedupedCount > 0 ? (
        <Callout
          message={t("results.dedupedNotice", { count: result.dedupedCount })}
          theme={theme}
        />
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
