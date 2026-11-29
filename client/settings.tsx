import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { previewRpc, statusRpc, syncRpc, type ProviderRuntimeStatus } from "../shared/rpc";
import {
  enabledProviders,
  modelSyncSettings,
  SYNC_PROVIDERS,
  type ModelSyncPreferences,
  type SyncProvider,
  type SyncTarget,
} from "../shared/settings";
import { OperationResults, providerLabels, type OperationResult } from "./result";

const phaseLabels: Record<ProviderRuntimeStatus["phase"], string> = {
  idle: "空闲",
  waiting: "等待变化",
  checking: "正在检查",
  synced: "已同步",
  preview: "已预演",
  error: "出错",
  paused: "已暂停",
};

const targetOptions: readonly { label: string; value: SyncTarget }[] = [
  { label: "追加模型（additionalModels）", value: "additionalModels" },
  { label: "完整列表（models）", value: "models" },
];

type OperationRequest = { kind: "preview" | "sync"; provider?: SyncProvider };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatTime(value: string | undefined): string {
  if (!value) return "暂无记录";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN", { hour12: false });
}

export function ModelSyncSettings(props: PluginSurfaceProps) {
  return <SettingsContent key={props.host.id} {...props} />;
}

function SettingsContent({ theme, layout, host }: PluginSurfaceProps) {
  const settings = useSettings(modelSyncSettings);
  const getStatus = useRpc(statusRpc);
  const preview = useRpc(previewRpc);
  const sync = useRpc(syncRpc);
  const [advanced, setAdvanced] = useState(false);
  const [settingsAction, setSettingsAction] = useState<"save" | "reload" | null>(null);
  const [saveOutcome, setSaveOutcome] = useState<"saved" | "failed" | null>(null);
  const [settingsActionError, setSettingsActionError] = useState<string | null>(null);
  // A synchronous lock also catches two presses before React renders the pending state.
  const actionLock = useRef(false);
  const status = useQuery({
    queryKey: ["model-sync", "status", host.id],
    queryFn: () => getStatus({}),
    refetchInterval: 3000,
    retry: false,
    networkMode: "always",
  });
  const operation = useMutation({
    mutationFn: async ({ kind, provider }: OperationRequest): Promise<OperationResult> => {
      const input = provider ? { provider } : {};
      return kind === "preview"
        ? { kind, data: await preview(input) }
        : { kind, data: await sync(input) };
    },
    retry: false,
    networkMode: "always",
    onSettled: () => {
      actionLock.current = false;
      void status.refetch();
    },
  });

  const busy = settings.saving || settingsAction !== null || operation.isPending;
  const values = settings.status === "ready" ? settings.values : undefined;
  const selected = values ? enabledProviders(values) : [];
  const saveError = settings.saveError ?? settingsActionError
    ?? (saveOutcome === "failed" ? "设置未保存，请重新加载后重试。" : null);
  const actionsDisabled = busy || !values || selected.length === 0 || status.isPending
    || status.isError || Boolean(status.data?.settingsError) || Boolean(saveError);
  const textStyle = { color: theme.colors.foreground, fontSize: 14, lineHeight: 21 };
  const mutedStyle = { ...textStyle, color: theme.colors.foregroundMuted };
  const automationLabel = !values?.autoSync ? "自动同步已关闭"
    : selected.length === 0 ? "未选择同步来源"
      : values.dryRun ? "自动预览中" : "自动同步中";

  async function save(patch: Partial<ModelSyncPreferences>) {
    if (actionLock.current || busy || settings.status !== "ready") return;
    actionLock.current = true;
    setSettingsAction("save");
    setSaveOutcome(null);
    setSettingsActionError(null);
    try {
      const saved = await settings.save({ ...settings.values, ...patch }, settings.revision);
      setSaveOutcome(saved ? "saved" : "failed");
      if (saved) {
        operation.reset();
        void status.refetch();
      }
    } catch (error) {
      setSaveOutcome("failed");
      setSettingsActionError(errorMessage(error));
    } finally {
      actionLock.current = false;
      setSettingsAction(null);
    }
  }

  async function reloadSettings() {
    if (actionLock.current || busy) return;
    actionLock.current = true;
    setSettingsAction("reload");
    setSettingsActionError(null);
    setSaveOutcome(null);
    try {
      await settings.reload();
      void status.refetch();
    } catch (error) {
      setSettingsActionError(errorMessage(error));
    } finally {
      actionLock.current = false;
      setSettingsAction(null);
    }
  }

  function run(kind: OperationRequest["kind"], provider?: SyncProvider) {
    if (actionLock.current || actionsDisabled || (provider && !values?.[provider])) return;
    actionLock.current = true;
    operation.mutate({ kind, provider });
  }

  function actionButtons(label: string, provider?: SyncProvider) {
    const disabled = actionsDisabled || Boolean(provider && !values?.[provider]);
    return (
      <SettingsRow
        key={provider ?? "all"}
        label={label}
        hint={provider && !values?.[provider] ? "尚未选择此来源" : undefined}
      >
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {(["preview", "sync"] satisfies OperationRequest["kind"][]).map((kind) => {
            const actionLabel = kind === "preview" ? "预览" : values?.dryRun ? "预演同步" : "同步";
            const pending = operation.isPending && operation.variables?.kind === kind
              && operation.variables.provider === provider;
            return (
              <Pressable
                key={kind}
                accessibilityRole="button"
                accessibilityLabel={`${actionLabel}${label}`}
                accessibilityState={{ disabled, busy: pending }}
                disabled={disabled}
                onPress={() => run(kind, provider)}
                style={({ pressed }) => ({
                  minHeight: 40,
                  justifyContent: "center",
                  paddingHorizontal: layout.compact ? 10 : 14,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  borderRadius: 6,
                  opacity: disabled ? 0.5 : pressed ? 0.65 : 1,
                })}
              >
                <Text style={textStyle}>{pending ? `${actionLabel}中…` : actionLabel}</Text>
              </Pressable>
            );
          })}
        </View>
      </SettingsRow>
    );
  }

  return (
    <View style={{ gap: layout.compact ? 20 : 24, backgroundColor: theme.colors.surface0 }}>
      {settings.status !== "ready" ? (
        <SettingsSection title="同步设置">
          <SettingsCard>
            {settings.status === "loading" ? (
              <SettingsRow label="正在加载设置…" />
            ) : (
              <SettingsAction
                label={settings.status === "invalid" ? "设置内容无效" : "无法加载设置"}
                error={settings.error}
                hint="重新加载已保存的设置；若仍然失败，请检查主机连接或配置内容。"
                actionLabel={settingsAction === "reload" ? "加载中…" : "重新加载"}
                disabled={busy}
                onPress={() => void reloadSettings()}
              />
            )}
          </SettingsCard>
        </SettingsSection>
      ) : (
        <>
          <SettingsSection title="同步行为">
            <SettingsCard>
              <SettingsSwitch
                label="自动同步"
                hint={settings.values.dryRun
                  ? "开启后自动检查来源变化并预演，不会写入配置。"
                  : "开启后自动检查来源变化，并应用到所选目标。"}
                value={settings.values.autoSync}
                disabled={busy}
                onValueChange={(autoSync) => void save({ autoSync })}
              />
              <SettingsSelect<"preview" | "apply">
                label="同步模式"
                hint={settings.values.dryRun
                  ? "仅预览：手动和自动同步均只计算差异。"
                  : "应用变更：同步会写入 Paseo 的模型配置。"}
                value={settings.values.dryRun ? "preview" : "apply"}
                options={[{ label: "仅预览", value: "preview" }, { label: "应用变更", value: "apply" }]}
                disabled={busy}
                onValueChange={(mode) => void save({ dryRun: mode === "preview" })}
              />
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title="同步来源" info={<Text style={mutedStyle}>取消选择不会删除已同步的模型。</Text>}>
            <SettingsCard>
              {SYNC_PROVIDERS.map((provider) => (
                <SettingsSwitch
                  key={provider}
                  label={providerLabels[provider]}
                  value={settings.values[provider]}
                  disabled={busy}
                  onValueChange={(enabled) => void save({ [provider]: enabled })}
                />
              ))}
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title="高级设置">
            <SettingsCard>
              <SettingsAction
                label="模型写入目标"
                actionLabel={advanced ? "收起" : "展开"}
                onPress={() => setAdvanced((value) => !value)}
              />
              {advanced ? (
                <>
                  <SettingsRow label="目标说明" hint="additionalModels 追加到现有目录；models 提供完整模型列表。切换目标不会清理旧目标中的模型。" />
                  <SettingsSelect<SyncTarget>
                    label="Claude Code 目标"
                    value={settings.values.claudeTarget}
                    options={targetOptions}
                    disabled={busy}
                    onValueChange={(claudeTarget) => void save({ claudeTarget })}
                  />
                  <SettingsSelect<SyncTarget>
                    label="Codex 目标"
                    value={settings.values.codexTarget}
                    options={targetOptions}
                    disabled={busy}
                    onValueChange={(codexTarget) => void save({ codexTarget })}
                  />
                </>
              ) : null}
            </SettingsCard>
          </SettingsSection>
        </>
      )}
      {saveError ? (
        <SettingsCard>
          <SettingsAction
            label="设置未保存"
            error={saveError}
            hint="若设置已在其他位置更新，请重新加载后再修改。"
            actionLabel={settingsAction === "reload" ? "加载中…" : "重新加载"}
            disabled={busy}
            onPress={() => void reloadSettings()}
          />
        </SettingsCard>
      ) : settingsAction === "save" || saveOutcome === "saved" ? (
        <Text accessibilityLiveRegion="polite" style={mutedStyle}>
          {settingsAction === "save" ? "正在保存设置…" : "设置已保存"}
        </Text>
      ) : null}
      <SettingsSection
        title="手动操作"
        info={<Text style={mutedStyle}>
          {values && selected.length === 0
            ? "请先选择至少一个同步来源。"
            : "预览始终只计算差异；同步按已保存的同步模式执行。"}
        </Text>}
      >
        <SettingsCard>
          {actionButtons("全部已选来源")}
          {SYNC_PROVIDERS.map((provider) => actionButtons(providerLabels[provider], provider))}
          {operation.isError ? (
            <SettingsRow
              label="操作未完成"
              error={errorMessage(operation.error)}
              hint="请检查主机连接，刷新运行状态后再试。"
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>
      {operation.data ? <OperationResults key={operation.submittedAt} operation={operation.data} theme={theme} /> : null}
      <SettingsSection
        title="运行状态"
        info={<Text style={mutedStyle}>时间仅记录本次插件启动后的活动，页面打开时自动刷新。</Text>}
      >
        <SettingsCard>
          <SettingsRow label={automationLabel} hint="源文件更新后才会检测到模型变化。关闭此页面不影响后台运行。" />
          <SettingsAction
            label={status.isPending ? "正在读取状态…" : status.isError ? "无法更新运行状态" : "最新运行状态"}
            hint={status.isError && status.data ? "以下为上次读取的状态，可能已过时。" : undefined}
            error={status.isError ? errorMessage(status.error) : null}
            actionLabel={status.isFetching ? "刷新中…" : status.isError ? "重试" : "刷新"}
            disabled={status.isFetching}
            onPress={() => void status.refetch()}
          />
          {status.data?.settingsError ? (
            <SettingsRow label="运行设置异常" error={status.data.settingsError} hint="请修正设置并重新加载后再操作。" />
          ) : null}
          {status.data?.providers.map(({ provider, enabled, target, runtime }) => (
            <View key={provider}>
              <SettingsRow
                label={providerLabels[provider]}
                hint={`${enabled ? "已选择" : "未选择"} · 目标：${target}`}
                error={runtime?.error}
              >
                <Text style={textStyle}>{runtime ? phaseLabels[runtime.phase] : "尚无运行状态"}</Text>
              </SettingsRow>
              <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 4 }}>
                <Text selectable style={mutedStyle}>
                  {`来源：${runtime?.sources.length ? runtime.sources.join("\n") : "尚无来源信息"}`}
                </Text>
                <Text style={mutedStyle}>最近检查：{formatTime(runtime?.lastCheckedAt)}</Text>
                <Text style={mutedStyle}>最近同步：{formatTime(runtime?.lastSyncedAt)}</Text>
                {runtime?.summary ? <Text selectable style={textStyle}>{runtime.summary}</Text> : null}
              </View>
            </View>
          ))}
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
