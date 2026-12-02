import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { DiffCounts } from "../../shared/model";
import type { StatusTone } from "../format";
import { messages } from "../messages";

export const MONOSPACE_FONT = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "monospace",
});

export function toneColor(theme: PluginTheme, tone: StatusTone): string {
  switch (tone) {
    case "success":
      return theme.colors.statusSuccess;
    case "warning":
      return theme.colors.statusWarning;
    case "danger":
      return theme.colors.statusDanger;
    case "accent":
      return theme.colors.accent;
    case "muted":
      return theme.colors.foregroundMuted;
  }
}

export function StatusDot({
  tone,
  size = 7,
  theme,
}: {
  tone: StatusTone;
  size?: number;
  theme: PluginTheme;
}) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: toneColor(theme, tone),
        opacity: tone === "muted" ? 0.5 : 1,
      }}
    />
  );
}

export function StatusBadge({
  label,
  tone,
  dot = false,
  theme,
}: {
  label: string;
  tone: StatusTone;
  dot?: boolean;
  theme: PluginTheme;
}) {
  const color = toneColor(theme, tone);
  const muted = tone === "muted";
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        backgroundColor: muted ? theme.colors.surface2 : theme.colors.surface1,
        borderWidth: 1,
        borderColor: muted ? theme.colors.border : color,
      }}
    >
      {dot ? <StatusDot tone={tone} size={6} theme={theme} /> : null}
      <Text
        style={{
          color: muted ? theme.colors.foregroundMuted : color,
          fontSize: 12,
          fontWeight: "600",
          lineHeight: 16,
        }}
      >
        {label}
      </Text>
    </View>
  );
}

export function MiniTag({
  label,
  tone = "muted",
  mono = false,
  theme,
}: {
  label: string;
  tone?: StatusTone;
  mono?: boolean;
  theme: PluginTheme;
}) {
  const color = toneColor(theme, tone);
  const muted = tone === "muted";
  return (
    <View
      style={{
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 5,
        backgroundColor: theme.colors.surface2,
        borderWidth: 1,
        borderColor: muted ? theme.colors.border : color,
      }}
    >
      <Text
        style={{
          color: muted ? theme.colors.foregroundMuted : color,
          fontSize: 11,
          fontWeight: muted ? "500" : "600",
          lineHeight: 14,
          ...(mono && MONOSPACE_FONT ? { fontFamily: MONOSPACE_FONT } : {}),
        }}
      >
        {label}
      </Text>
    </View>
  );
}

export function ActionButton({
  label,
  icon,
  variant = "secondary",
  disabled = false,
  busy = false,
  compact = false,
  accessibilityLabel,
  onPress,
  theme,
}: {
  label: string;
  icon?: string;
  variant?: "primary" | "secondary" | "ghost";
  disabled?: boolean;
  busy?: boolean;
  compact?: boolean;
  accessibilityLabel?: string;
  onPress: () => void;
  theme: PluginTheme;
}) {
  const isPrimary = variant === "primary";
  const isGhost = variant === "ghost";
  const foreground = isPrimary
    ? theme.colors.accentForeground
    : isGhost
      ? theme.colors.foregroundMuted
      : theme.colors.foreground;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        minHeight: isGhost ? 30 : 34,
        paddingHorizontal: isGhost ? 8 : compact ? 10 : 12,
        paddingVertical: isGhost ? 4 : 6,
        borderRadius: 8,
        borderWidth: isGhost ? 0 : 1,
        borderColor: isPrimary ? theme.colors.accent : theme.colors.border,
        backgroundColor: isPrimary
          ? theme.colors.accent
          : isGhost
            ? "transparent"
            : theme.colors.surface2,
        opacity: disabled ? 0.45 : pressed ? 0.72 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={14} color={foreground} /> : null}
      <Text
        style={{
          color: foreground,
          fontSize: 13,
          fontWeight: isPrimary ? "600" : "500",
          lineHeight: 18,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function DiffChips({
  counts,
  theme,
}: {
  counts: DiffCounts;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const total = counts.added + counts.changed + counts.removed + counts.kept + counts.unchanged;

  if (total === 0) {
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <StatChip label={t("diff.emptyModels")} tone="muted" theme={theme} />
      </View>
    );
  }

  const chips: { key: string; label: string; tone: StatusTone }[] = [];
  if (counts.added > 0) {
    chips.push({ key: "added", label: t("diff.chipAdded", { count: counts.added }), tone: "success" });
  }
  if (counts.changed > 0) {
    chips.push({ key: "changed", label: t("diff.chipChanged", { count: counts.changed }), tone: "warning" });
  }
  if (counts.removed > 0) {
    chips.push({ key: "removed", label: t("diff.chipRemoved", { count: counts.removed }), tone: "danger" });
  }
  if (counts.kept > 0) {
    chips.push({ key: "kept", label: t("diff.chipKept", { count: counts.kept }), tone: "muted" });
  }
  if (counts.unchanged > 0) {
    chips.push({ key: "unchanged", label: t("diff.chipUnchanged", { count: counts.unchanged }), tone: "muted" });
  }

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {chips.map((chip) => (
        <StatChip key={chip.key} label={chip.label} tone={chip.tone} theme={theme} />
      ))}
    </View>
  );
}

function StatChip({
  label,
  tone,
  theme,
}: {
  label: string;
  tone: StatusTone;
  theme: PluginTheme;
}) {
  const color = toneColor(theme, tone);
  return (
    <View
      style={{
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 6,
        backgroundColor: theme.colors.surface2,
        borderWidth: 1,
        borderColor: tone === "muted" ? theme.colors.border : color,
      }}
    >
      <Text
        style={{
          color: tone === "muted" ? theme.colors.foregroundMuted : color,
          fontSize: 12,
          fontWeight: tone === "muted" ? "500" : "600",
          lineHeight: 16,
        }}
      >
        {label}
      </Text>
    </View>
  );
}

export function AlertBox({
  tone,
  message,
  theme,
}: {
  tone: "warning" | "danger";
  message: string;
  theme: PluginTheme;
}) {
  const color = toneColor(theme, tone);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 8,
        backgroundColor: theme.colors.surface2,
        borderWidth: 1,
        borderColor: color,
      }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon name="circle-alert" size={14} color={color} />
      </View>
      <Text
        selectable
        style={{
          flex: 1,
          color: theme.colors.foreground,
          fontSize: 12,
          lineHeight: 18,
        }}
      >
        {message}
      </Text>
    </View>
  );
}

export function NoticeBox({
  message,
  tone = "muted",
  theme,
}: {
  message: string;
  tone?: "muted" | "warning" | "accent" | "success";
  theme: PluginTheme;
}) {
  const iconColor = toneColor(theme, tone);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 8,
        backgroundColor: theme.colors.surface2,
        borderWidth: 1,
        borderColor: tone === "muted" ? theme.colors.border : iconColor,
      }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon name={tone === "success" ? "check" : "info"} size={14} color={iconColor} />
      </View>
      <Text
        selectable
        style={{
          flex: 1,
          color: tone === "muted" ? theme.colors.foregroundMuted : theme.colors.foreground,
          fontSize: 12,
          lineHeight: 18,
        }}
      >
        {message}
      </Text>
    </View>
  );
}

export function EmptyPanel({
  icon,
  title,
  hint,
  action,
  theme,
}: {
  icon: string;
  title: string;
  hint: string;
  action?: {
    label: string;
    icon?: string;
    disabled?: boolean;
    busy?: boolean;
    onPress: () => void;
  };
  theme: PluginTheme;
}) {
  return (
    <View
      style={{
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        paddingHorizontal: 16,
        paddingVertical: 24,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
      }}
    >
      <Icon name={icon} size={20} color={theme.colors.foregroundMuted} />
      <Text
        style={{
          color: theme.colors.foreground,
          fontSize: 13,
          fontWeight: "600",
          lineHeight: 18,
          textAlign: "center",
        }}
      >
        {title}
      </Text>
      <Text
        style={{
          color: theme.colors.foregroundMuted,
          fontSize: 12,
          lineHeight: 18,
          textAlign: "center",
          maxWidth: 380,
        }}
      >
        {hint}
      </Text>
      {action ? (
        <View style={{ paddingTop: 4 }}>
          <ActionButton
            icon={action.icon}
            label={action.label}
            variant="secondary"
            disabled={action.disabled}
            busy={action.busy}
            onPress={action.onPress}
            theme={theme}
          />
        </View>
      ) : null}
    </View>
  );
}

export function SourcePathsDisclosure({
  label,
  paths,
  emptyLabel,
  accessibilityLabel,
  originLabel,
  sourceError,
  theme,
}: {
  label: string;
  paths: readonly string[];
  emptyLabel: string;
  accessibilityLabel: string;
  originLabel?: string;
  sourceError?: string;
  theme: PluginTheme;
}) {
  const [expanded, setExpanded] = useState(false);
  const canExpand = paths.length > 0;
  const previewPath = paths.length === 1 ? paths[0] : paths.length > 1 ? `${paths[0]} (+${paths.length - 1})` : emptyLabel;

  return (
    <View
      style={{
        borderRadius: 8,
        backgroundColor: theme.colors.surface2,
        borderWidth: 1,
        borderColor: theme.colors.border,
        overflow: "hidden",
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ expanded: canExpand ? expanded : undefined }}
        disabled={!canExpand}
        onPress={() => setExpanded((value) => !value)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 10,
          paddingVertical: 8,
          opacity: pressed ? 0.72 : 1,
        })}
      >
        <Icon name="file-text" size={13} color={theme.colors.foregroundMuted} />
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: 12,
            fontWeight: "600",
            lineHeight: 16,
          }}
        >
          {label}
        </Text>
        {originLabel ? <MiniTag label={originLabel} theme={theme} /> : null}
        <Text
          numberOfLines={1}
          ellipsizeMode="middle"
          style={{
            flex: 1,
            color: theme.colors.foregroundMuted,
            fontSize: 12,
            lineHeight: 16,
            ...(MONOSPACE_FONT ? { fontFamily: MONOSPACE_FONT } : {}),
          }}
        >
          {previewPath}
        </Text>
        {canExpand ? (
          <Icon
            name={expanded ? "chevron-down" : "chevron-right"}
            size={14}
            color={theme.colors.foregroundMuted}
          />
        ) : null}
      </Pressable>

      {sourceError ? (
        <View style={{ paddingHorizontal: 10, paddingBottom: 8 }}>
          <AlertBox tone="danger" message={sourceError} theme={theme} />
        </View>
      ) : null}

      {expanded && paths.length > 0 ? (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            paddingHorizontal: 10,
            paddingVertical: 8,
            gap: 4,
            backgroundColor: theme.colors.surface0,
          }}
        >
          {paths.map((path) => (
            <Text
              key={path}
              selectable
              style={{
                color: theme.colors.foreground,
                fontSize: 12,
                lineHeight: 18,
                ...(MONOSPACE_FONT ? { fontFamily: MONOSPACE_FONT } : {}),
              }}
            >
              {path}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}
