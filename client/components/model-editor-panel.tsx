import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import {
  Icon,
  SettingsCard,
  SettingsInput,
  SettingsSelect,
  SettingsSwitch,
  TextInput,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  effortLabel,
  STANDARD_EFFORT_VALUES,
  type PaseoModel,
} from "../../shared/model";
import {
  buildThinkingOptionsFromEfforts,
  formatCostPerMillion,
  formatTokenCount,
  pickDefaultEffort,
  suggestModelsDevProvider,
  type ModelsDevModelSummary,
  type ModelsDevProviderOption,
} from "../../shared/models-dev";
import type { ModelsDevSearchOutput } from "../../shared/rpc";
import type { CatalogStrategy, SyncProvider } from "../../shared/settings";
import { formatDiagnostic, type TranslateFn } from "../diagnostics";
import { formatTimestamp } from "../format";
import { messages } from "../messages";
import { ActionButton, Badge, Callout, MONOSPACE_FONT, SearchField } from "./ui";

const ALL_PROVIDERS_VALUE = "__all__";
const SEARCH_DEBOUNCE_MS = 220;
const SEARCH_RESULT_LIMIT = 12;

export interface ModelEditorPanelProps {
  provider: SyncProvider;
  baseProvider?: SyncProvider;
  strategy: CatalogStrategy;
  initialModel?: PaseoModel;
  existingModelIds: readonly string[];
  locale: string;
  busy: boolean;
  onSearchModelsDev: (input: {
    query?: string;
    provider?: string;
    limit?: number;
    forceRefresh?: boolean;
  }) => Promise<ModelsDevSearchOutput>;
  onSave: (model: PaseoModel, originalId?: string) => Promise<boolean>;
  onCancel: () => void;
  theme: PluginTheme;
}

export function ModelEditorPanel({
  provider,
  baseProvider,
  strategy,
  initialModel,
  existingModelIds,
  locale,
  busy,
  onSearchModelsDev,
  onSave,
  onCancel,
  theme,
}: ModelEditorPanelProps) {
  const { t } = useTranslation(messages);
  const translate = t as TranslateFn;
  const isEditing = Boolean(initialModel);
  const suggestedProvider = useMemo(
    () => suggestModelsDevProvider(provider, baseProvider),
    [provider, baseProvider],
  );

  // models.dev search state
  const [lookupExpanded, setLookupExpanded] = useState(!isEditing);
  const [searchQuery, setSearchQuery] = useState(initialModel?.id ?? "");
  const [providerFilter, setProviderFilter] = useState<string>(
    suggestedProvider ?? ALL_PROVIDERS_VALUE,
  );
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchResult, setSearchResult] = useState<ModelsDevSearchOutput | null>(null);
  const [selectedSourceKey, setSelectedSourceKey] = useState<string | null>(null);
  const searchSeqRef = useRef(0);

  // Form state
  const [formRevision, setFormRevision] = useState(0);
  const [draftId, setDraftId] = useState(initialModel?.id ?? "");
  const [draftLabel, setDraftLabel] = useState(initialModel?.label ?? "");
  const [draftDescription, setDraftDescription] = useState(initialModel?.description ?? "");
  const [draftIsDefault, setDraftIsDefault] = useState(initialModel?.isDefault === true);
  const [draftEfforts, setDraftEfforts] = useState<string[]>(() =>
    (initialModel?.thinkingOptions ?? []).map((option) => option.id),
  );
  const [draftDefaultEffort, setDraftDefaultEffort] = useState<string | undefined>(() => {
    const options = initialModel?.thinkingOptions ?? [];
    return (
      options.find((option) => option.isDefault)?.id ??
      pickDefaultEffort(options.map((option) => option.id))
    );
  });
  const [customEffortInput, setCustomEffortInput] = useState("");
  const [selectedMetadata, setSelectedMetadata] = useState<ModelsDevModelSummary | null>(null);
  const [draftMetadata, setDraftMetadata] = useState(initialModel?.metadata);

  const runSearch = async (options?: { forceRefresh?: boolean; query?: string; providerId?: string }) => {
    const seq = ++searchSeqRef.current;
    const q = options?.query ?? searchQuery;
    const p = options?.providerId ?? providerFilter;
    setSearchLoading(true);
    try {
      const response = await onSearchModelsDev({
        ...(q.trim() ? { query: q.trim() } : {}),
        ...(p !== ALL_PROVIDERS_VALUE ? { provider: p } : {}),
        limit: SEARCH_RESULT_LIMIT,
        forceRefresh: options?.forceRefresh,
      });
      if (seq === searchSeqRef.current) {
        setSearchResult(response);
      }
    } catch {
      if (seq === searchSeqRef.current) {
        setSearchResult({ ok: false, error: { code: "models_dev_fetch_failed" } });
      }
    } finally {
      if (seq === searchSeqRef.current) {
        setSearchLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!lookupExpanded) return;
    const timer = setTimeout(() => {
      void runSearch();
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookupExpanded, searchQuery, providerFilter]);

  const providerOptions = useMemo(() => {
    const list: ModelsDevProviderOption[] =
      searchResult?.ok ? searchResult.providers.slice(0, 60) : [];
    const options = [
      { label: t("editor.modelsDevAllProviders"), value: ALL_PROVIDERS_VALUE },
      ...list.map((item) => ({
        label: `${item.name} (${item.modelCount})`,
        value: item.id,
      })),
    ];
    if (
      providerFilter !== ALL_PROVIDERS_VALUE &&
      !options.some((opt) => opt.value === providerFilter)
    ) {
      options.splice(1, 0, { label: providerFilter, value: providerFilter });
    }
    return options;
  }, [searchResult, providerFilter, t]);

  function applyModelsDevSelection(item: ModelsDevModelSummary) {
    const suggested = item.suggestedModel;
    const efforts = (suggested.thinkingOptions ?? []).map((opt) => opt.id);
    const defaultEff =
      suggested.thinkingOptions?.find((opt) => opt.isDefault)?.id ??
      pickDefaultEffort(efforts);

    setSelectedSourceKey(`${item.providerId}:${item.id}`);
    setSelectedMetadata(item);
    setDraftId(suggested.id);
    setDraftLabel(suggested.label);
    setDraftDescription(suggested.description ?? "");
    setDraftEfforts(efforts);
    setDraftDefaultEffort(defaultEff);
    setDraftMetadata(suggested.metadata);
    setFormRevision((rev) => rev + 1);
  }

  function toggleEffort(effortId: string) {
    setDraftEfforts((prev) => {
      if (prev.includes(effortId)) {
        const next = prev.filter((item) => item !== effortId);
        if (draftDefaultEffort === effortId) {
          setDraftDefaultEffort(pickDefaultEffort(next));
        }
        return next;
      }
      const next = [...prev, effortId];
      if (!draftDefaultEffort) {
        setDraftDefaultEffort(pickDefaultEffort(next));
      }
      return next;
    });
  }

  function handleAddCustomEffort() {
    const trimmed = customEffortInput.trim();
    if (!trimmed) return;
    if (!draftEfforts.includes(trimmed)) {
      const next = [...draftEfforts, trimmed];
      setDraftEfforts(next);
      if (!draftDefaultEffort) {
        setDraftDefaultEffort(trimmed);
      }
    }
    setCustomEffortInput("");
  }

  const allEffortChoices = useMemo(() => {
    const extras = draftEfforts.filter(
      (effort) => !(STANDARD_EFFORT_VALUES as readonly string[]).includes(effort),
    );
    return [...STANDARD_EFFORT_VALUES, ...extras];
  }, [draftEfforts]);

  const trimmedId = draftId.trim();
  const idError = trimmedId.length === 0 ? t("editor.idRequiredError") : undefined;
  const willOverrideExisting =
    trimmedId.length > 0 &&
    existingModelIds.includes(trimmedId) &&
    trimmedId !== initialModel?.id;

  async function handleSubmit() {
    if (!trimmedId || busy) return;
    const thinkingOptions = buildThinkingOptionsFromEfforts(draftEfforts, draftDefaultEffort);
    const nextModel: PaseoModel = {
      id: trimmedId,
      label: draftLabel.trim() || trimmedId,
      ...(draftDescription.trim() ? { description: draftDescription.trim() } : {}),
      ...(draftIsDefault ? { isDefault: true } : {}),
      ...(thinkingOptions ? { thinkingOptions } : {}),
      ...(draftMetadata ? { metadata: draftMetadata } : {}),
    };
    const ok = await onSave(nextModel, initialModel?.id);
    if (ok) {
      onCancel();
    }
  }

  const fetchedLabel =
    searchResult?.ok && searchResult.fetchedAt
      ? formatTimestamp(searchResult.fetchedAt, locale)
      : undefined;

  return (
    <View style={{ gap: 12 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <ActionButton
            icon="arrow-left"
            label={t("editor.back")}
            variant="ghost"
            compact
            disabled={busy}
            onPress={onCancel}
            theme={theme}
          />
          <Text
            numberOfLines={1}
            style={{
              color: theme.colors.foreground,
              fontSize: 14,
              fontWeight: "600",
              lineHeight: 19,
              flex: 1,
            }}
          >
            {isEditing
              ? t("editor.editTitle", { model: initialModel!.label })
              : t("editor.addTitle")}
          </Text>
        </View>
      </View>

      {strategy === "discovery-refresh" ? (
        <Callout
          tone="warning"
          message={t("editor.discoveryOverrideWarning")}
          theme={theme}
        />
      ) : null}

      {/* models.dev Lookup Box */}
      <View
        style={{
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface2,
          overflow: "hidden",
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: lookupExpanded }}
          onPress={() => setLookupExpanded((open) => !open)}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingHorizontal: 12,
            paddingVertical: 10,
            opacity: pressed ? 0.78 : 1,
          })}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, flexWrap: "wrap" }}>
            <Icon name="globe" size={14} color={theme.colors.accent} />
            <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
              {t("editor.modelsDevTitle")}
            </Text>
            {searchResult?.ok ? (
              <Badge
                label={t("editor.modelsDevCountBadge", { count: searchResult.totalModels })}
                theme={theme}
              />
            ) : null}
            {fetchedLabel ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                · {fetchedLabel}
              </Text>
            ) : null}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
              {lookupExpanded ? t("detail.sourceCollapse") : t("editor.modelsDevBrowse")}
            </Text>
            <Icon
              name={lookupExpanded ? "chevron-down" : "chevron-right"}
              size={14}
              color={theme.colors.accent}
            />
          </View>
        </Pressable>

        {lookupExpanded ? (
          <View
            style={{
              borderTopWidth: 1,
              borderTopColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
              padding: 12,
              gap: 10,
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              {t("editor.modelsDevHint")}
            </Text>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View style={{ flex: 1 }}>
                <SearchField
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  placeholder={t("editor.modelsDevSearchPlaceholder")}
                  clearLabel={t("catalog.clearSearch")}
                  theme={theme}
                />
              </View>
              <ActionButton
                icon="refresh-cw"
                label={searchLoading ? t("editor.modelsDevLoading") : t("editor.modelsDevRefresh")}
                variant="secondary"
                compact
                busy={searchLoading}
                disabled={searchLoading}
                onPress={() => void runSearch({ forceRefresh: true })}
                theme={theme}
              />
            </View>

            <SettingsCard>
              <SettingsSelect<string>
                label={t("editor.modelsDevProviderLabel")}
                value={providerFilter}
                options={providerOptions}
                disabled={searchLoading}
                onValueChange={setProviderFilter}
              />
            </SettingsCard>

            {searchResult && !searchResult.ok ? (
              <Callout
                tone="warning"
                message={formatDiagnostic(searchResult.error, translate)}
                action={{
                  label: t("overview.retry"),
                  icon: "refresh-cw",
                  onPress: () => void runSearch({ forceRefresh: true }),
                }}
                theme={theme}
              />
            ) : null}

            {searchResult?.ok && searchResult.stale && searchResult.warning ? (
              <Callout
                tone="warning"
                message={t("editor.modelsDevStaleNotice", {
                  reason: formatDiagnostic(searchResult.warning, translate),
                })}
                theme={theme}
              />
            ) : null}

            {searchLoading && !searchResult ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, paddingVertical: 8 }}>
                {t("editor.modelsDevLoading")}
              </Text>
            ) : searchResult?.ok && searchResult.items.length === 0 ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, paddingVertical: 6 }}>
                {t("editor.modelsDevNoMatches")}
              </Text>
            ) : searchResult?.ok ? (
              <View
                style={{
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface0,
                  overflow: "hidden",
                }}
              >
                {searchResult.items.map((item, idx) => {
                  const key = `${item.providerId}:${item.id}`;
                  const selected = selectedSourceKey === key;
                  const ctx = formatTokenCount(item.contextLimit);
                  const out = formatTokenCount(item.outputLimit);
                  const price = formatCostPerMillion(item.costInput, item.costOutput);

                  return (
                    <Pressable
                      key={key}
                      accessibilityRole="button"
                      onPress={() => applyModelsDevSelection(item)}
                      style={({ pressed }) => ({
                        paddingHorizontal: 10,
                        paddingVertical: 9,
                        gap: 4,
                        borderTopWidth: idx > 0 ? 1 : 0,
                        borderTopColor: theme.colors.border,
                        backgroundColor: selected
                          ? theme.colors.surface1
                          : pressed
                            ? theme.colors.surface2
                            : theme.colors.surface0,
                      })}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap", flex: 1 }}>
                          <Text
                            style={{
                              color: theme.colors.foreground,
                              fontSize: 13,
                              fontWeight: "600",
                              lineHeight: 17,
                            }}
                          >
                            {item.name}
                          </Text>
                          <Badge label={item.providerId} mono theme={theme} />
                          {item.status ? (
                            <Badge
                              label={item.status}
                              tone={item.status === "deprecated" ? "warning" : "accent"}
                              theme={theme}
                            />
                          ) : null}
                        </View>
                        <Icon
                          name={selected ? "check" : "plus"}
                          size={14}
                          color={selected ? theme.colors.statusSuccess : theme.colors.accent}
                        />
                      </View>

                      <Text
                        style={{
                          color: theme.colors.foregroundMuted,
                          fontSize: 11,
                          lineHeight: 15,
                          ...(MONOSPACE_FONT ? { fontFamily: MONOSPACE_FONT } : {}),
                        }}
                      >
                        {item.id}
                      </Text>

                      <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                        {ctx ? <Badge label={`${ctx} ctx`} theme={theme} /> : null}
                        {out ? <Badge label={`${out} out`} theme={theme} /> : null}
                        {price ? <Badge label={`${price} /1M`} theme={theme} /> : null}
                        {item.effortValues && item.effortValues.length > 0 ? (
                          <Badge
                            label={t("editor.modelsDevEffortsBadge", {
                              efforts: item.effortValues.join("/"),
                            })}
                            tone="accent"
                            theme={theme}
                          />
                        ) : null}
                        {item.releaseDate ? (
                          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                            {item.releaseDate}
                          </Text>
                        ) : null}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      {selectedMetadata ? (
        <Callout
          tone="success"
          message={t("editor.modelsDevAppliedBanner", {
            model: `${selectedMetadata.providerName} · ${selectedMetadata.name}`,
          })}
          theme={theme}
        />
      ) : null}

      {/* Editable Paseo Model Form */}
      <SettingsCard>
        <SettingsInput
          key={`id-${formRevision}`}
          label={t("editor.idLabel")}
          hint={
            willOverrideExisting
              ? t("editor.idOverrideHint")
              : t("editor.idHint")
          }
          initialValue={draftId}
          placeholder="gpt-6.3-astra"
          error={draftId.length > 0 && trimmedId.length === 0 ? idError : undefined}
          disabled={busy}
          onChangeText={setDraftId}
        />
        <SettingsInput
          key={`label-${formRevision}`}
          label={t("editor.labelLabel")}
          hint={t("editor.labelHint")}
          initialValue={draftLabel}
          placeholder="GPT-6.3 Astra"
          disabled={busy}
          onChangeText={setDraftLabel}
        />
        <SettingsInput
          key={`desc-${formRevision}`}
          label={t("editor.descriptionLabel")}
          hint={t("editor.descriptionHint")}
          initialValue={draftDescription}
          placeholder={t("editor.descriptionPlaceholder")}
          disabled={busy}
          onChangeText={setDraftDescription}
        />
        <SettingsSwitch
          label={t("editor.defaultModelLabel")}
          hint={t("editor.defaultModelHint")}
          value={draftIsDefault}
          disabled={busy}
          onValueChange={setDraftIsDefault}
        />
      </SettingsCard>

      {/* Thinking / Reasoning Effort Options */}
      <View
        style={{
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface2,
          padding: 12,
          gap: 10,
        }}
      >
        <View style={{ gap: 2 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
            {t("editor.thinkingOptionsLabel")}
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
            {t("editor.thinkingOptionsHint")}
          </Text>
        </View>

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {allEffortChoices.map((effortId) => {
            const active = draftEfforts.includes(effortId);
            return (
              <Pressable
                key={effortId}
                accessibilityRole="button"
                accessibilityState={{ selected: active, disabled: busy }}
                disabled={busy}
                onPress={() => toggleEffort(effortId)}
                style={({ pressed }) => ({
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: active ? theme.colors.accent : theme.colors.border,
                  backgroundColor: active ? theme.colors.surface1 : theme.colors.surface0,
                  opacity: busy ? 0.5 : pressed ? 0.75 : 1,
                })}
              >
                <Text
                  style={{
                    color: active ? theme.colors.accent : theme.colors.foregroundMuted,
                    fontSize: 12,
                    fontWeight: active ? "600" : "500",
                  }}
                >
                  {effortLabel(effortId)}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View
            style={{
              flex: 1,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
              paddingHorizontal: 10,
              minHeight: 34,
              justifyContent: "center",
            }}
          >
            <TextInput
              value={customEffortInput}
              onChangeText={setCustomEffortInput}
              placeholder={t("editor.customEffortPlaceholder")}
              placeholderTextColor={theme.colors.foregroundMuted}
              editable={!busy}
              autoCapitalize="none"
              autoCorrect={false}
              style={{
                color: theme.colors.foreground,
                fontSize: 12,
                paddingVertical: 6,
              }}
            />
          </View>
          <ActionButton
            icon="plus"
            label={t("editor.addEffort")}
            variant="secondary"
            compact
            disabled={busy || customEffortInput.trim().length === 0}
            onPress={handleAddCustomEffort}
            theme={theme}
          />
        </View>

        {draftEfforts.length > 0 ? (
          <View style={{ gap: 6 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
              {t("editor.defaultEffortLabel")}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {draftEfforts.map((effortId) => {
                const isDefault = draftDefaultEffort === effortId;
                return (
                  <Pressable
                    key={effortId}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isDefault, disabled: busy }}
                    disabled={busy}
                    onPress={() => setDraftDefaultEffort(effortId)}
                    style={({ pressed }) => ({
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: isDefault ? theme.colors.statusSuccess : theme.colors.border,
                      backgroundColor: isDefault ? theme.colors.surface1 : theme.colors.surface0,
                      opacity: busy ? 0.5 : pressed ? 0.75 : 1,
                    })}
                  >
                    <Text
                      style={{
                        color: isDefault ? theme.colors.statusSuccess : theme.colors.foregroundMuted,
                        fontSize: 11,
                        fontWeight: isDefault ? "600" : "500",
                      }}
                    >
                      {effortLabel(effortId)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}
      </View>

      {idError && draftLabel.length > 0 ? (
        <Callout tone="danger" message={idError} theme={theme} />
      ) : null}

      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <ActionButton
          icon="check"
          label={
            busy
              ? t("editor.saving")
              : isEditing
                ? t("editor.saveAndApply")
                : t("editor.addAndApply")
          }
          variant="primary"
          busy={busy}
          disabled={busy || trimmedId.length === 0}
          onPress={() => void handleSubmit()}
          theme={theme}
        />
        <ActionButton
          label={t("confirm.cancel")}
          variant="ghost"
          disabled={busy}
          onPress={onCancel}
          theme={theme}
        />
      </View>
    </View>
  );
}
