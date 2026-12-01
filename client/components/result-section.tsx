import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { Fragment, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PreviewModel } from "../../shared/rpc";
import {
  diffCounts,
  isModelDiffField,
  resultChangeNotices,
  type OperationResult,
  type StatusTone,
} from "../format";
import { messages } from "../messages";
import { ActionButton, AlertBox, DiffChips, NoticeBox, StatusBadge } from "./ui";

type ProviderResult = OperationResult["data"]["results"][number];

const CHANGE_TONE: Record<PreviewModel["change"], StatusTone> = {
  added: "success",
  changed: "warning",
  unchanged: "muted",
  removed: "danger",
};

function ChangeTag({ change, theme }: { change: PreviewModel["change"]; theme: PluginTheme }) {
  const { t } = useTranslation(messages);
  return <StatusBadge label={t(`diff.${change}`)} tone={CHANGE_TONE[change]} theme={theme} />;
}

/** One row per model: name, id, thinking levels, and a tag when it changes. */
function ModelRow({ entry, theme }: { entry: PreviewModel; theme: PluginTheme }) {
  const { t } = useTranslation(messages);
  const { model } = entry;
  const isDefault = model.isDefault === true;
  const details: string[] = [];
  if (isDefault) details.push(t("fields.isDefault"));
  if (model.thinkingOptions && model.thinkingOptions.length > 0) {
    const defaultOption = model.thinkingOptions.find((option) => option.isDefault);
    details.push(
      `${t("fields.thinkingOptions")}: ${model.thinkingOptions.map((option) => option.label).join(" / ")}${
        defaultOption ? ` (${defaultOption.label})` : ""
      }`,
    );
  }
  const changedFields = entry.change === "changed" && entry.fields ? entry.fields : [];

  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 7 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Text
            selectable
            style={{
              color: entry.change === "removed" ? theme.colors.foregroundMuted : theme.colors.foreground,
              fontSize: 13,
              fontWeight: "600",
              lineHeight: 18,
            }}
          >
            {model.label}
          </Text>
          {isDefault ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
              {t("fields.isDefault")}
            </Text>
          ) : null}
        </View>
        {model.label !== model.id ? (
          <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
            {model.id}
          </Text>
        ) : null}
        {changedFields.length > 0 ? (
          <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
            {t("results.changedFields", {
              fields: changedFields.map((field) => (isModelDiffField(field) ? t(`fields.${field}`) : field)).join(" / "),
            })}
          </Text>
        ) : null}
        {details.length > 0 ? (
          <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
            {details.join(" · ")}
          </Text>
        ) : null}
      </View>
      {entry.change !== "unchanged" ? <ChangeTag change={entry.change} theme={theme} /> : null}
    </View>
  );
}

function ProviderResultCard({
  result,
  operation,
  theme,
}: {
  result: ProviderResult;
  operation: OperationResult;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const [expanded, setExpanded] = useState(false);
  const providerName = t(`providers.${result.provider}`);

  if (result.status !== "ok") {
    const isError = result.status === "error";
    return (
      <View>
        <SettingsRow
          label={providerName}
          hint={result.status === "skipped" ? result.reason : undefined}
        >
          <StatusBadge
            label={isError ? t("results.outcomeError") : t("results.outcomeSkipped")}
            tone={isError ? "danger" : "muted"}
            theme={theme}
          />
        </SettingsRow>
        {isError ? (
          <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
            <AlertBox tone="danger" message={result.error} theme={theme} />
          </View>
        ) : null}
      </View>
    );
  }

  const isPreview = operation.kind === "preview" || operation.data.dryRun;
  const written = "written" in result && result.written;
  const outcome: { label: string; tone: StatusTone } = isPreview
    ? { label: t("results.outcomePreview"), tone: "accent" }
    : written
      ? { label: t("results.outcomeWritten"), tone: "success" }
      : { label: t("results.outcomeUpToDate"), tone: "muted" };

  const counts = diffCounts(result);
  const changeNotices = resultChangeNotices(result, isPreview);
  const visible = result.models.filter((entry) => expanded || entry.change !== "unchanged");
  const unchangedCount = result.models.length - visible.length;

  return (
    <View>
      <SettingsRow label={providerName}>
        <StatusBadge label={outcome.label} tone={outcome.tone} theme={theme} />
      </SettingsRow>

      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
        <DiffChips counts={counts} theme={theme} />

        {changeNotices.length > 0 ? (
          <View style={{ gap: 6 }}>
            {changeNotices.map((notice) => (
              <NoticeBox key={notice} message={t(`results.changeNotices.${notice}`)} theme={theme} />
            ))}
          </View>
        ) : null}

        {result.models.length === 0 ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
            {t("results.noModelsInSource")}
          </Text>
        ) : (
          <View
            style={{
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              paddingHorizontal: 12,
              paddingVertical: 4,
            }}
          >
            {visible.map((entry, index) => (
              <Fragment key={entry.model.id}>
                {index > 0 ? (
                  <View style={{ height: 1, backgroundColor: theme.colors.border }} />
                ) : null}
                <ModelRow entry={entry} theme={theme} />
              </Fragment>
            ))}
            {unchangedCount > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                onPress={() => setExpanded((value) => !value)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  minHeight: 32,
                  opacity: pressed ? 0.65 : 1,
                })}
              >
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

        {!isPreview && result.sources.length > 0 ? (
          <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
            {t("providersSection.sourcesLabel")}: {result.sources.join(", ")}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export function OperationResultsSection({
  operation,
  compact,
  onDismiss,
  theme,
}: {
  operation: OperationResult;
  compact: boolean;
  onDismiss: () => void;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const title =
    operation.kind === "preview"
      ? t("results.previewTitle")
      : operation.data.dryRun
        ? t("results.dryRunSyncTitle")
        : t("results.syncTitle");
  const infoText =
    operation.kind === "preview" || operation.data.dryRun
      ? t("results.previewInfo")
      : t("results.syncInfo");

  return (
    <SettingsSection
      title={title}
      info={
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
          {infoText}
        </Text>
      }
      trailing={
        <ActionButton
          variant="ghost"
          icon="x"
          label={t("results.dismiss")}
          onPress={onDismiss}
          theme={theme}
        />
      }
    >
      {operation.data.results.length === 0 ? (
        <SettingsCard>
          <SettingsRow label={t("results.empty")} hint={t("results.emptyHint")} />
        </SettingsCard>
      ) : (
        <View style={{ gap: compact ? 12 : 14 }}>
          {operation.data.results.map((result) => (
            <SettingsCard key={result.provider}>
              <ProviderResultCard result={result} operation={operation} theme={theme} />
            </SettingsCard>
          ))}
        </View>
      )}
    </SettingsSection>
  );
}
