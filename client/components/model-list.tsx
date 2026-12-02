import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { copyText, Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PaseoModel } from "../../shared/model";
import type { PreviewModel } from "../../shared/rpc";
import { filterModels, type ProviderCatalogState } from "../catalog";
import {
  describeProviderOutcome,
  diffCounts,
  formatTimestamp,
  isModelDiffField,
  resultChangeNotices,
  type ProviderOperationEntry,
  type StatusTone,
} from "../format";
import { messages } from "../messages";
import {
  ActionButton,
  AlertBox,
  DiffChips,
  EmptyPanel,
  MiniTag,
  MONOSPACE_FONT,
  NoticeBox,
  StatusBadge,
  toneColor,
} from "./ui";

const SEARCH_THRESHOLD = 6;

const CHANGE_TONE: Record<PreviewModel["change"], StatusTone> = {
  added: "success",
  changed: "warning",
  unchanged: "muted",
  removed: "danger",
};

function CopyIdButton({
  modelId,
  theme,
}: {
  modelId: string;
  theme: PluginTheme;
}) {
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
  fields?: readonly string[];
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
          {isDefault ? (
            <MiniTag label={t("catalog.defaultBadge")} tone="accent" theme={theme} />
          ) : null}
          {change && change !== "unchanged" ? (
            <StatusBadge
              label={t(`diff.${change}`)}
              tone={CHANGE_TONE[change]}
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
              fields: changedFields
                .map((field) => (isModelDiffField(field) ? t(`fields.${field}`) : field))
                .join(" / "),
            })}
          </Text>
        ) : null}

        {thinkingOptions.length > 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5, paddingTop: 2 }}>
            {thinkingOptions.map((option) => (
              <MiniTag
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

function ConfigJsonModal({
  open,
  onOpenChange,
  catalog,
  providerName,
  theme,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalog: ProviderCatalogState;
  providerName: string;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();

  function handleCopyJson() {
    void copyText(catalog.rawConfigJson)
      .then(() => {
        toast.show(t("catalog.copiedJson"), { variant: "success", durationMs: 1800 });
      })
      .catch(() => {
        toast.error(t("catalog.copyFailed"));
      });
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={t("catalog.jsonModalTitle", { provider: providerName })}
    >
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              flexWrap: "wrap",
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
              {t("catalog.jsonModalTarget", { provider: catalog.provider })}
            </Text>
            <ActionButton
              icon="copy"
              label={t("catalog.copyJson")}
              variant="secondary"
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
      </Modal.Content>
    </Modal>
  );
}

export function CurrentCatalogView({
  catalog,
  providerName,
  loading,
  error,
  onRetry,
  canPreview,
  previewPending,
  onPreview,
  theme,
}: {
  catalog: ProviderCatalogState;
  providerName: string;
  loading: boolean;
  error?: string;
  onRetry: () => void;
  canPreview: boolean;
  previewPending: boolean;
  onPreview: () => void;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const [search, setSearch] = useState("");
  const [jsonOpen, setJsonOpen] = useState(false);

  const totalModels = catalog.primaryModels.length + catalog.additionalModels.length;
  const showSearch = totalModels > SEARCH_THRESHOLD;
  const filteredPrimary = useMemo(
    () => (showSearch ? filterModels(catalog.primaryModels, search) : catalog.primaryModels),
    [catalog.primaryModels, search, showSearch],
  );
  const filteredAdditional = useMemo(
    () => (showSearch ? filterModels(catalog.additionalModels, search) : catalog.additionalModels),
    [catalog.additionalModels, search, showSearch],
  );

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
      <View style={{ gap: 10 }}>
        <AlertBox tone="danger" message={t("catalog.loadError", { error })} theme={theme} />
        <View style={{ flexDirection: "row" }}>
          <ActionButton
            icon="refresh-cw"
            label={t("overview.retry")}
            variant="secondary"
            onPress={onRetry}
            theme={theme}
          />
        </View>
      </View>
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
          <StatusBadge label={sourceBadge.label} tone={sourceBadge.tone} theme={theme} />
          {totalModels > 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
              {t("catalog.modelCount", { count: totalModels })}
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
        </View>

        <ActionButton
          icon="code"
          label={t("catalog.viewJson")}
          variant="ghost"
          onPress={() => setJsonOpen(true)}
          theme={theme}
        />
      </View>

      {catalog.providerDisabledInPaseo ? (
        <NoticeBox message={t("catalog.providerDisabledNotice")} tone="warning" theme={theme} />
      ) : null}

      {catalog.configured.state === "invalid" ? (
        <AlertBox
          tone="danger"
          message={t("catalog.invalidModelsError", { error: catalog.configured.error })}
          theme={theme}
        />
      ) : null}

      {catalog.additional.state === "invalid" ? (
        <AlertBox
          tone="danger"
          message={t("catalog.invalidAdditionalError", { error: catalog.additional.error })}
          theme={theme}
        />
      ) : null}

      {catalog.sourceKind === "discovered" ? (
        <NoticeBox
          message={
            catalog.hasExplicitEmptyModels
              ? t("catalog.explicitEmptyNotice")
              : t("catalog.unsetNotice")
          }
          theme={theme}
        />
      ) : null}

      {showSearch ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 10,
            minHeight: 36,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
          }}
        >
          <Icon name="search" size={14} color={theme.colors.foregroundMuted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder={t("catalog.searchPlaceholder")}
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              flex: 1,
              color: theme.colors.foreground,
              fontSize: 13,
              paddingVertical: 6,
            }}
          />
          {search.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("catalog.clearSearch")}
              onPress={() => setSearch("")}
              style={{ padding: 4 }}
            >
              <Icon name="x" size={14} color={theme.colors.foregroundMuted} />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {catalog.sourceKind === "empty" && catalog.additionalModels.length === 0 ? (
        <EmptyPanel
          icon="layers"
          title={t("catalog.emptyTitle")}
          hint={
            catalog.hasExplicitEmptyModels
              ? t("catalog.explicitEmptyNotice")
              : t("catalog.emptyHint")
          }
          action={
            canPreview
              ? {
                  label: previewPending ? t("overview.previewing") : t("catalog.runPreviewAction"),
                  icon: "eye",
                  busy: previewPending,
                  disabled: previewPending,
                  onPress: onPreview,
                }
              : undefined
          }
          theme={theme}
        />
      ) : null}

      {catalog.primaryModels.length > 0 ? (
        <View style={{ gap: 6 }}>
          {catalog.sourceKind === "discovered" ? (
            <Text
              style={{
                color: theme.colors.foregroundMuted,
                fontSize: 12,
                fontWeight: "600",
                lineHeight: 16,
              }}
            >
              {t("catalog.discoveredHeader", { count: catalog.primaryModels.length })}
            </Text>
          ) : null}

          {filteredPrimary.length > 0 ? (
            <ModelListBox models={filteredPrimary} theme={theme} />
          ) : search.trim().length > 0 && filteredAdditional.length === 0 ? (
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
        </View>
      ) : null}

      {catalog.additionalModels.length > 0 &&
      (filteredAdditional.length > 0 || search.trim().length === 0) ? (
        <View style={{ gap: 6, paddingTop: 2 }}>
          <Text
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: 12,
              fontWeight: "600",
              lineHeight: 16,
            }}
          >
            {t("catalog.additionalHeader", { count: catalog.additionalModels.length })}
          </Text>
          <NoticeBox message={t("catalog.additionalHint")} tone="warning" theme={theme} />
          <ModelListBox models={filteredAdditional} theme={theme} />
        </View>
      ) : null}

      <ConfigJsonModal
        open={jsonOpen}
        onOpenChange={setJsonOpen}
        catalog={catalog}
        providerName={providerName}
        theme={theme}
      />
    </View>
  );
}

export function DiffResultView({
  entry,
  enabled,
  canPreview,
  previewPending,
  locale,
  onPreview,
  theme,
}: {
  entry?: ProviderOperationEntry;
  enabled: boolean;
  canPreview: boolean;
  previewPending: boolean;
  locale: string;
  onPreview: () => void;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const [expanded, setExpanded] = useState(false);

  if (!entry) {
    return (
      <EmptyPanel
        icon="eye"
        title={t("catalog.noPreviewTitle")}
        hint={enabled ? t("catalog.noPreviewHint") : t("catalog.noPreviewDisabledHint")}
        action={
          enabled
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
          <StatusBadge label={t(`results.${outcome.key}`)} tone={outcome.tone} theme={theme} />
          {timestamp ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              {timestamp}
            </Text>
          ) : null}
        </View>
        {result.status === "error" ? (
          <AlertBox tone="danger" message={result.error} theme={theme} />
        ) : (
          <NoticeBox message={result.reason} theme={theme} />
        )}
      </View>
    );
  }

  const counts = diffCounts(result);
  const changeNotices = resultChangeNotices(result, outcome.isPreview);
  const changedOrRemoved = result.models.filter((item) => item.change !== "unchanged");
  const unchangedCount = result.models.length - changedOrRemoved.length;
  const visible = expanded ? result.models : changedOrRemoved;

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
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <StatusBadge label={t(`results.${outcome.key}`)} tone={outcome.tone} theme={theme} />
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
            {outcome.isPreview ? t("results.previewInfo") : t("results.syncInfo")}
          </Text>
        </View>
        {timestamp ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{timestamp}</Text>
        ) : null}
      </View>

      <DiffChips counts={counts} theme={theme} />

      {changeNotices.length > 0 ? (
        <View style={{ gap: 6 }}>
          {changeNotices.map((notice) => (
            <NoticeBox key={notice} message={t(`results.changeNotices.${notice}`)} theme={theme} />
          ))}
        </View>
      ) : null}

      {result.models.length === 0 ? (
        <NoticeBox message={t("results.noModelsInSource")} tone="warning" theme={theme} />
      ) : (
        <View style={{ gap: 8 }}>
          {changedOrRemoved.length === 0 && !expanded ? (
            <NoticeBox
              message={t("catalog.allUnchangedBanner", { count: unchangedCount })}
              tone="success"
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
                  {index > 0 ? (
                    <View style={{ height: 1, backgroundColor: theme.colors.border }} />
                  ) : null}
                  <ModelItemRow
                    model={item.model}
                    change={item.change}
                    fields={item.fields}
                    theme={theme}
                  />
                </Fragment>
              ))}
            </View>
          ) : null}

          {unchangedCount > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              onPress={() => setExpanded((value) => !value)}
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
                name={expanded ? "chevron-down" : "chevron-right"}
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
                {expanded
                  ? t("results.hideUnchanged")
                  : t("results.showUnchanged", { count: unchangedCount })}
              </Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}
