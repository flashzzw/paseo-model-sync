import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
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

/** Unified Badge primitive replacing StatusBadge, MiniTag, and StatChip. */
export function Badge({
  label,
  tone = "muted",
  size = "sm",
  mono = false,
  dot = false,
  pill = false,
  theme,
}: {
  label: string;
  tone?: StatusTone;
  size?: "sm" | "md";
  mono?: boolean;
  dot?: boolean;
  pill?: boolean;
  theme: PluginTheme;
}) {
  const color = toneColor(theme, tone);
  const muted = tone === "muted";
  const isMd = size === "md";

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: isMd ? 8 : 6,
        paddingVertical: isMd ? 3 : 2,
        borderRadius: pill ? 999 : 6,
        backgroundColor: isMd && !muted ? theme.colors.surface1 : theme.colors.surface2,
        borderWidth: 1,
        borderColor: muted ? theme.colors.border : color,
      }}
    >
      {dot ? <StatusDot tone={tone} size={6} theme={theme} /> : null}
      <Text
        numberOfLines={1}
        style={{
          color: muted ? theme.colors.foregroundMuted : color,
          fontSize: isMd ? 12 : 11,
          fontWeight: muted && !isMd ? "500" : "600",
          lineHeight: isMd ? 16 : 14,
          ...(mono && MONOSPACE_FONT ? { fontFamily: MONOSPACE_FONT } : {}),
        }}
      >
        {label}
      </Text>
    </View>
  );
}

/** Unified Callout primitive replacing AlertBox and NoticeBox. */
export function Callout({
  tone = "muted",
  title,
  message,
  action,
  theme,
}: {
  tone?: StatusTone;
  title?: string;
  message: string;
  action?: {
    label: string;
    icon?: string;
    variant?: "primary" | "secondary" | "ghost";
    disabled?: boolean;
    busy?: boolean;
    onPress: () => void;
  };
  theme: PluginTheme;
}) {
  const color = toneColor(theme, tone);
  const iconName =
    tone === "danger" || tone === "warning"
      ? "circle-alert"
      : tone === "success"
        ? "check"
        : "info";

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
        borderColor: tone === "muted" ? theme.colors.border : color,
      }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon name={iconName} size={14} color={color} />
      </View>
      <View style={{ flex: 1, gap: 4 }}>
        {title ? (
          <Text
            style={{
              color: theme.colors.foreground,
              fontSize: 12,
              fontWeight: "600",
              lineHeight: 17,
            }}
          >
            {title}
          </Text>
        ) : null}
        <Text
          selectable
          style={{
            color: tone === "muted" ? theme.colors.foregroundMuted : theme.colors.foreground,
            fontSize: 12,
            lineHeight: 18,
          }}
        >
          {message}
        </Text>
        {action ? (
          <View style={{ flexDirection: "row", paddingTop: 4 }}>
            <ActionButton
              icon={action.icon}
              label={action.label}
              variant={action.variant ?? "secondary"}
              compact
              disabled={action.disabled}
              busy={action.busy}
              onPress={action.onPress}
              theme={theme}
            />
          </View>
        ) : null}
      </View>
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
        minHeight: isGhost ? 28 : compact ? 30 : 34,
        paddingHorizontal: isGhost ? 8 : compact ? 10 : 12,
        paddingVertical: isGhost ? 4 : compact ? 5 : 6,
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
  compact = false,
  theme,
}: {
  counts: DiffCounts;
  compact?: boolean;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const total = counts.added + counts.changed + counts.removed + counts.unchanged;

  if (total === 0) {
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <Badge label={t("diff.emptyModels")} tone="muted" size={compact ? "sm" : "md"} theme={theme} />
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
  if (!compact && counts.unchanged > 0) {
    chips.push({ key: "unchanged", label: t("diff.chipUnchanged", { count: counts.unchanged }), tone: "muted" });
  }

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {chips.map((chip) => (
        <Badge
          key={chip.key}
          label={chip.label}
          tone={chip.tone}
          size={compact ? "sm" : "md"}
          theme={theme}
        />
      ))}
    </View>
  );
}

export function SearchField({
  value,
  onChangeText,
  placeholder,
  clearLabel,
  theme,
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  clearLabel: string;
  theme: PluginTheme;
}) {
  return (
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
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.foregroundMuted}
        style={{
          flex: 1,
          color: theme.colors.foreground,
          fontSize: 13,
          paddingVertical: 6,
        }}
      />
      {value.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={clearLabel}
          onPress={() => onChangeText("")}
          style={{ padding: 4 }}
        >
          <Icon name="x" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
      ) : null}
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
