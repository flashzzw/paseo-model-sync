import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { DiffCounts } from "../../shared/model";
import type { StatusTone } from "../format";
import { messages } from "../messages";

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

export function StatusBadge({
  label,
  tone,
  theme,
}: {
  label: string;
  tone: StatusTone;
  theme: PluginTheme;
}) {
  const color = toneColor(theme, tone);
  const muted = tone === "muted";
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        backgroundColor: muted ? theme.colors.surface2 : theme.colors.surface1,
        borderWidth: 1,
        borderColor: muted ? theme.colors.border : color,
      }}
    >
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
        minHeight: isGhost ? 32 : 36,
        paddingHorizontal: isGhost ? 8 : compact ? 11 : 14,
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
        paddingVertical: 4,
        borderRadius: 8,
      }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon name="circle-alert" size={15} color={color} />
      </View>
      <Text
        selectable
        style={{
          flex: 1,
          color: theme.colors.foreground,
          fontSize: 13,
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
  theme,
}: {
  message: string;
  theme: PluginTheme;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 8,
        paddingVertical: 2,
      }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon name="info" size={14} color={theme.colors.foregroundMuted} />
      </View>
      <Text
        selectable
        style={{
          flex: 1,
          color: theme.colors.foregroundMuted,
          fontSize: 13,
          lineHeight: 18,
        }}
      >
        {message}
      </Text>
    </View>
  );
}

export function SourcePathsList({
  label,
  paths,
  emptyLabel,
  theme,
}: {
  label: string;
  paths: readonly string[];
  emptyLabel: string;
  theme: PluginTheme;
}) {
  return (
    <View
      style={{
        gap: 4,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 8,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name="file-text" size={12} color={theme.colors.foregroundMuted} />
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: 11,
            fontWeight: "600",
            lineHeight: 16,
          }}
        >
          {label}
        </Text>
      </View>
      <View style={{ gap: 2 }}>
        {paths.length > 0 ? (
          paths.map((path) => (
            <Text
              key={path}
              selectable
              style={{
                color: theme.colors.foregroundMuted,
                fontSize: 12,
                lineHeight: 18,
              }}
            >
              {path}
            </Text>
          ))
        ) : (
          <Text
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: 12,
              lineHeight: 18,
            }}
          >
            {emptyLabel}
          </Text>
        )}
      </View>
    </View>
  );
}
