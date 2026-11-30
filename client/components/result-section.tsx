import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { diffCounts, isModelDiffField, type OperationResult, type StatusTone } from "../format";
import { messages } from "../messages";
import { ActionButton, AlertBox, DiffChips, SourcePathsList, StatusBadge } from "./ui";

type ProviderResult = OperationResult["data"]["results"][number];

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
  const formatField = (field: string) =>
    isModelDiffField(field) ? t(`fields.${field}`) : field;

  const nonEmptyGroups = [
    { key: "added", label: t("diff.added"), items: result.added },
    {
      key: "changed",
      label: t("diff.changed"),
      items: result.changed.map(({ id, fields }) => `${id} · ${fields.map(formatField).join(" / ")}`),
    },
    { key: "removed", label: t("diff.removed"), items: result.removed },
    { key: "kept", label: t("diff.kept"), items: result.kept },
    { key: "unchanged", label: t("diff.unchanged"), items: result.unchanged },
  ].filter((group) => group.items.length > 0);

  const toggleLabel = expanded ? t("results.hideDetails") : t("results.showDetails");

  return (
    <View>
      <SettingsRow
        label={providerName}
        hint={t("providersSection.targetMeta", { target: t(`targets.${result.target}`) })}
      >
        <StatusBadge label={outcome.label} tone={outcome.tone} theme={theme} />
      </SettingsRow>

      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10 }}>
        <DiffChips counts={counts} theme={theme} />

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={t("a11y.toggleDetails", {
            action: toggleLabel,
            provider: providerName,
          })}
          onPress={() => setExpanded((value) => !value)}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            alignSelf: "flex-start",
            minHeight: 32,
            paddingVertical: 4,
            opacity: pressed ? 0.65 : 1,
          })}
        >
          <Icon
            name={expanded ? "chevron-up" : "chevron-down"}
            size={15}
            color={theme.colors.foregroundMuted}
          />
          <Text
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: 13,
              fontWeight: "500",
              lineHeight: 18,
            }}
          >
            {toggleLabel}
          </Text>
        </Pressable>

        {expanded ? (
          <View style={{ gap: 12, paddingTop: 2 }}>
            {nonEmptyGroups.length > 0 ? (
              nonEmptyGroups.map((group) => (
                <View key={group.key} style={{ gap: 4 }}>
                  <Text
                    style={{
                      color: theme.colors.foregroundMuted,
                      fontSize: 12,
                      fontWeight: "600",
                      lineHeight: 18,
                    }}
                  >
                    {t("results.groupHeading", { label: group.label, count: group.items.length })}
                  </Text>
                  <View
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: 8,
                      backgroundColor: theme.colors.surface2,
                    }}
                  >
                    <Text
                      selectable
                      style={{
                        color: theme.colors.foreground,
                        fontSize: 13,
                        lineHeight: 20,
                      }}
                    >
                      {group.items.join("\n")}
                    </Text>
                  </View>
                </View>
              ))
            ) : (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
                {t("results.noModelsInSource")}
              </Text>
            )}

            <SourcePathsList
              label={t("providersSection.sourcesLabel")}
              paths={result.sources}
              emptyLabel={t("providersSection.noSources")}
              theme={theme}
            />
          </View>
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
