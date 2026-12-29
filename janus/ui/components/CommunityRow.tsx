/**
 * DrawerRow + CommunityRow — the one selectable row for the community drawer
 * and the community picker (D13/D25).
 *
 * DrawerRow: whole row is the press target (≥44pt), pressed → `cardPressed`,
 * and ONE selected treatment everywhere: an accent tint, a 3pt leading accent
 * bar, a heavier label and `accessibilityState.selected`. Feeds, custom feeds,
 * pinned/frequent and subscription rows all share it, so "where am I" reads the
 * same in every section.
 *
 *   <DrawerRow
 *     title: string
 *     subtitle?: ReactNode          // second line (string or node, e.g. a SourcePill line)
 *     leading?: ReactNode           // icon / avatar (28–38pt)
 *     icon?: IoniconName            // shorthand leading glyph
 *     iconTint?: string
 *     trailing?: ReactNode
 *     selected?, onPress?, onLongPress?
 *     accessibilityLabel?, hint?, accessibilityActions?, onAccessibilityAction?, testID?
 *   />
 *
 * CommunityRow: a DrawerRow for a community — avatar (icon or source glyph),
 * name (or handle), and an origin line: `SourcePill` keyed by `originKeyOf`
 * (the community's HOME, not the account it was fetched through), plus the
 * Lemmy title when it differs from the name and, optionally, member count.
 * One of Hacker News' lists goes by its handle ("Ask HN"): "ask" says little,
 * and nobody is a member.
 */
import React, { useState } from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
} from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { JText } from "./JText";
import { SourcePill } from "./SourcePill";
import type { IoniconName } from "./IconButton";
import { useTheme, withAlpha } from "../theme";
import { sourceIcon, sourceTint } from "../sourceLook";
import { held } from "../haptics";
import { isHttpUrl } from "../links";
import { compactQuantity, spokenCount } from "../format";
import { a11yActionProps } from "../a11y";
import { nameBesideOrigin, originKeyOf } from "../drawerData";
import type { SourceKind } from "../../core/ids";

export interface DrawerRowProps {
  title: string;
  subtitle?: React.ReactNode;
  leading?: React.ReactNode;
  icon?: IoniconName;
  iconTint?: string;
  trailing?: React.ReactNode;
  selected?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  titleTone?: "primary" | "accent";
  accessibilityLabel?: string;
  hint?: string;
  accessibilityActions?: AccessibilityActionInfo[];
  onAccessibilityAction?: (e: AccessibilityActionEvent) => void;
  testID?: string;
}

export function DrawerRow({
  title,
  subtitle,
  leading,
  icon,
  iconTint,
  trailing,
  selected = false,
  onPress,
  onLongPress,
  titleTone = "primary",
  accessibilityLabel,
  hint,
  accessibilityActions,
  onAccessibilityAction,
  testID,
}: DrawerRowProps) {
  const t = useTheme();
  const c = t.colors;
  const lead =
    leading ??
    (icon ? (
      <Ionicons
        name={icon}
        size={t.iconSize.md}
        color={iconTint ?? (selected ? c.accentText : c.textSecondary)}
      />
    ) : null);
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      onLongPress={held(onLongPress)}
      delayLongPress={300}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint={hint}
      accessibilityState={{ selected }}
      // Spoken by label (RN Fabric names native actions by `name`); the
      // caller's handler still receives the internal action name.
      {...a11yActionProps(accessibilityActions ?? [], (name) =>
        onAccessibilityAction?.({
          nativeEvent: { actionName: name },
        } as AccessibilityActionEvent),
      )}
      style={({ pressed }) => [
        styles.row,
        {
          minHeight: t.hit + 4,
          paddingHorizontal: t.spacing.lg,
          paddingVertical: t.spacing.xs + 2,
          backgroundColor: pressed
            ? c.cardPressed
            : selected
              ? withAlpha(c.accent, 0.12)
              : "transparent",
        },
      ]}
    >
      {selected ? (
        <View
          pointerEvents="none"
          style={[styles.bar, { backgroundColor: c.accent }]}
        />
      ) : null}
      {lead ? (
        <View style={[styles.leading, { marginRight: t.spacing.md }]}>
          {lead}
        </View>
      ) : null}
      <View style={styles.text}>
        <JText
          variant={selected ? "headline" : "body"}
          tone={titleTone === "accent" ? "accent" : "primary"}
          numberOfLines={1}
        >
          {title}
        </JText>
        {typeof subtitle === "string" ? (
          <JText variant="small" tone="tertiary" numberOfLines={1}>
            {subtitle}
          </JText>
        ) : (
          (subtitle ?? null)
        )}
      </View>
      {trailing ? (
        <View style={{ marginLeft: t.spacing.sm }}>{trailing}</View>
      ) : null}
    </Pressable>
  );
}

/** The fields a community row needs — a full Community or a favorite snapshot. */
export interface CommunityRowData {
  id: string;
  source: SourceKind;
  instance: string;
  name: string;
  handle: string;
  icon?: string;
  title?: string;
  subscriberCount?: number;
}

/** Round community avatar: its icon, else a source glyph on a neutral disc. */
export function CommunityAvatar({
  community,
  size = 30,
}: {
  community: Pick<CommunityRowData, "icon" | "source"> & { id?: string };
  size?: number;
}) {
  const t = useTheme();
  const tint = sourceTint(t.colors, community.source);
  const shape = { width: size, height: size, borderRadius: size / 2 };
  // The icon URL that failed to load (rows recycle, so key it by URL rather
  // than a boolean that would stick to the next community's icon).
  const [failed, setFailed] = useState<string | undefined>(undefined);
  if (isHttpUrl(community.icon) && failed !== community.icon) {
    const icon = community.icon;
    return (
      <Image
        source={{ uri: icon }}
        // Tinted, not the list's own bg: a transparent or still-loading icon
        // reads as an avatar instead of a blank circle.
        style={[shape, { backgroundColor: withAlpha(tint, 0.14) }]}
        contentFit="cover"
        onError={() => setFailed(icon)}
        // Rows recycle (FlashList): clear the previous community's icon
        // instead of showing it until (or, on failure, after) this one loads.
        recyclingKey={community.id ?? community.icon}
        testID="community-avatar-img"
        accessibilityIgnoresInvertColors
      />
    );
  }
  return (
    <View
      style={[
        shape,
        styles.fallback,
        { backgroundColor: withAlpha(tint, 0.14) },
      ]}
    >
      <Ionicons
        name={sourceIcon(community.source)}
        size={Math.round(size * 0.48)}
        color={tint}
      />
    </View>
  );
}

export function CommunityRow({
  community,
  primary = "name",
  showMembers = false,
  avatarSize = 30,
  ...row
}: {
  community: CommunityRowData;
  /** Which string leads the row (the picker shows the full handle). */
  primary?: "name" | "handle";
  showMembers?: boolean;
  avatarSize?: number;
} & Omit<DrawerRowProps, "title" | "subtitle" | "leading" | "icon">) {
  const t = useTheme();
  const origin = originKeyOf(community);
  // The origin pill below says where it lives, so the handle drops "@home".
  const hn = community.source === "hn";
  const title =
    primary === "handle" || hn ? nameBesideOrigin(community) : community.name;
  const members =
    showMembers && !hn ? (community.subscriberCount ?? undefined) : undefined;
  const extra: string[] = [];
  if (
    community.title &&
    community.title.trim().toLowerCase() !== community.name.toLowerCase()
  ) {
    extra.push(community.title.trim());
  }
  if (members !== undefined) extra.push(compactQuantity(members, "member"));
  return (
    <DrawerRow
      {...row}
      title={title}
      accessibilityLabel={
        row.accessibilityLabel ??
        `${community.handle}${hn ? "" : ` on ${origin}`}${
          members !== undefined ? `, ${spokenCount(members)} members` : ""
        }`
      }
      leading={<CommunityAvatar community={community} size={avatarSize} />}
      subtitle={
        <View style={[styles.originLine, { marginTop: t.spacing.xxs }]}>
          {/* The pill keeps its width (up to its own cap); the description
              truncates first. */}
          <View style={styles.pillSlot}>
            <SourcePill source={community.source} instance={origin} size="xs" />
          </View>
          {extra.length > 0 ? (
            <JText
              variant="small"
              tone="tertiary"
              numberOfLines={1}
              style={[styles.extra, { marginLeft: t.spacing.xs + 2 }]}
            >
              {extra.join(" · ")}
            </JText>
          ) : null}
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  bar: {
    position: "absolute",
    left: 0,
    top: 6,
    bottom: 6,
    width: 3,
    borderTopRightRadius: 2,
    borderBottomRightRadius: 2,
  },
  leading: { minWidth: 28, alignItems: "center", justifyContent: "center" },
  text: { flex: 1, minWidth: 0 },
  fallback: { alignItems: "center", justifyContent: "center" },
  originLine: { flexDirection: "row", alignItems: "center" },
  extra: { flexShrink: 1 },
  pillSlot: { flexShrink: 0 },
});
