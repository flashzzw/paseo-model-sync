import type { PluginTheme } from "@getpaseo/plugin";
import { SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { output } from "zod";
import type { previewRpc, syncRpc } from "../shared/rpc";
import type { SyncProvider } from "../shared/settings";

export const providerLabels: Record<SyncProvider, string> = {
  claude: "Claude Code",
  codex: "Codex",
};

export type OperationResult =
  | { kind: "preview"; data: output<typeof previewRpc.output> }
  | { kind: "sync"; data: output<typeof syncRpc.output> };

type ProviderResult = OperationResult["data"]["results"][number];

function ProviderResultView({
  result,
  operation,
  theme,
}: {
  result: ProviderResult;
  operation: OperationResult;
  theme: PluginTheme;
}) {
  const [expanded, setExpanded] = useState(false);
  const textStyle = { color: theme.colors.foreground, fontSize: 14, lineHeight: 21 };
  const mutedStyle = { ...textStyle, color: theme.colors.foregroundMuted };

  if (result.status !== "ok") {
    return (
      <SettingsRow
        label={providerLabels[result.provider]}
        hint={result.status === "skipped" ? result.reason : undefined}
        error={result.status === "error" ? result.error : undefined}
      >
        <Text style={textStyle}>{result.status === "skipped" ? "已跳过" : "失败"}</Text>
      </SettingsRow>
    );
  }

  const outcome = operation.kind === "preview"
    ? "预览完成"
    : operation.data.dryRun
      ? "预演完成"
      : "written" in result && result.written
        ? "已写入"
        : "模型已一致";
  const differences = [
    { label: "新增", ids: result.added },
    { label: "移除", ids: result.removed },
    {
      label: "变更",
      ids: result.changed.map(({ id, fields }) => `${id}（${fields.join("、")}）`),
    },
    { label: "保留", ids: result.kept },
    { label: "未变", ids: result.unchanged },
  ];

  return (
    <View>
      <SettingsRow label={providerLabels[result.provider]} hint={`目标：${result.target}`}>
        <Text style={textStyle}>{outcome}</Text>
      </SettingsRow>
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 8 }}>
        <Text selectable style={textStyle}>{result.summary}</Text>
        <Text style={mutedStyle}>
          {differences.map(({ label, ids }) => `${label} ${ids.length}`).join(" · ")}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={`${expanded ? "收起" : "展开"}${providerLabels[result.provider]}的模型 ID 差异`}
          onPress={() => setExpanded((value) => !value)}
          style={({ pressed }) => ({ minHeight: 40, justifyContent: "center", opacity: pressed ? 0.65 : 1 })}
        >
          <Text style={textStyle}>{expanded ? "收起模型 ID 差异" : "展开模型 ID 差异"}</Text>
        </Pressable>
        {expanded ? (
          <View style={{ gap: 12 }}>
            {differences.map(({ label, ids }) => (
              <View key={label} style={{ gap: 4 }}>
                <Text style={mutedStyle}>{label}（{ids.length}）</Text>
                <Text selectable style={textStyle}>{ids.length > 0 ? ids.join("\n") : "无"}</Text>
              </View>
            ))}
            <Text selectable style={mutedStyle}>
              {`来源：${result.sources.length > 0 ? result.sources.join("\n") : "未报告来源"}`}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

export function OperationResults({ operation, theme }: { operation: OperationResult; theme: PluginTheme }) {
  return (
    <SettingsSection
      title={operation.kind === "preview" ? "预览结果" : operation.data.dryRun ? "预演同步结果" : "同步结果"}
      info={
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          {operation.kind === "preview" || operation.data.dryRun
            ? "本次仅计算差异，未写入配置。"
            : "每个来源分别报告执行结果；模型一致时仍可能更新管理记录。"}
        </Text>
      }
    >
      <SettingsCard>
        {operation.data.results.length === 0 ? (
          <SettingsRow label="没有执行结果" hint="请确认已选择同步来源后重试。" />
        ) : operation.data.results.map((result) => (
          <ProviderResultView key={result.provider} result={result} operation={operation} theme={theme} />
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
