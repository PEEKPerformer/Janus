import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import type { Community, CommunityRule, RichText } from "../../core/model";
import { radius, spacing, useTheme } from "../theme";
import { useAdapters } from "../AdapterContext";
import { useAsync, useCachedAsync } from "../hooks";
import { COMMUNITY_ABOUT_CACHE } from "../../app/contentCaches";
import {
  COMMUNITY_ABOUT_TTL_MS,
  communityAboutKey,
} from "../../app/communityAbout";
import { SWR_REVALIDATE_FLOOR_MS } from "../../app/swrCache";
import { track } from "../../app/analytics";
import { loadCommunityRules } from "../../app/communityExtras";
import { compactNumber, spokenCount } from "../format";
import { isHttpUrl } from "../links";
import { Markdown } from "../components/Markdown";
import { CommunityTwinsCard } from "../components/CommunityTwinsCard";
import { ErrorView, LoadingView } from "../components/StateViews";
import { ScreenHeader } from "../components/ScreenHeader";
import { SectionHeader } from "../components/SectionHeader";
import { useReadableInsets } from "../layout";

type Props = NativeStackScreenProps<RootStackParamList, "CommunityAbout">;

// A community's about/sidebar changes slowly — cache it so re-opening one is
// instant, with a background refetch keeping description/subscriber count fresh.
// Shared with the account sweep (its `subscribed` flag is per viewer).
const COMMUNITY_CACHE = COMMUNITY_ABOUT_CACHE;

/** Plain markdown source out of a RichText (both sources feed the renderer markdown). */
function textOf(rt?: RichText): string | undefined {
  const s = rt?.markdown ?? rt?.text;
  return s && s.trim() ? s : undefined;
}

/**
 * Cross-source community "sidebar" — the about page for a subreddit OR a Lemmy
 * community, rendered from the same unified model. Shows banner/icon, subscriber
 * count, the full description, and (where the source supports it) the rule list
 * and a link into the wiki. Rules/wiki are capability-gated, so a Lemmy
 * community simply shows description + stats with no empty rule shell.
 */
export function CommunityAboutScreen({ route, navigation }: Props) {
  const readable = useReadableInsets();
  const t = useTheme();
  const { adapterForEntity } = useAdapters();
  const seed = route.params.community;
  const adapter = adapterForEntity(seed);
  const caps = adapter.capabilities;

  // Re-fetch the full community: search/drawer snapshots only carry the short
  // blurb, but getCommunity hits about.json for the full sidebar text.
  const {
    data: full,
    loading,
    error,
    reload,
  } = useCachedAsync<Community>(
    COMMUNITY_CACHE,
    communityAboutKey(seed.id),
    COMMUNITY_ABOUT_TTL_MS,
    () => adapter.getCommunity(seed.id),
    [seed.id],
    { revalidateAfterMs: SWR_REVALIDATE_FLOOR_MS },
  );
  const community = full ?? seed;

  const { data: rules } = useAsync<CommunityRule[]>(async () => {
    if (!caps.supportsRules || !adapter.getCommunityRules) return [];
    try {
      return await loadCommunityRules(adapter, seed.id);
    } catch {
      return [];
    }
  }, [seed.id]);

  const sourceColor =
    community.source === "reddit" ? t.colors.reddit : t.colors.lemmy;
  const description = textOf(community.description);

  // Optimistic subscribe toggle. `override` wins over the fetched state once the
  // user acts; until then we reflect whatever the (re)fetched community says.
  const [override, setOverride] = useState<boolean | null>(null);
  const [subBusy, setSubBusy] = useState(false);
  const subscribed = override ?? community.subscription !== "none";
  const canSubscribe = !adapter.account.isGuest;
  const toggleSub = async () => {
    if (subBusy || !canSubscribe) return;
    setSubBusy(true);
    const next = !subscribed;
    setOverride(next);
    track("subscribe", { source: community.source, on: next });
    try {
      await adapter.setSubscription(community.id, next);
    } catch {
      setOverride(!next);
    } finally {
      setSubBusy(false);
    }
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <ScreenHeader title={community.handle} back={() => navigation.goBack()} />
      {loading && !full ? (
        <LoadingView label="Loading community…" />
      ) : error && !full ? (
        <ErrorView error={error} onRetry={reload} />
      ) : (
        <ScrollView
          contentContainerStyle={{ ...readable, paddingBottom: t.spacing.xxl }}
        >
          {isHttpUrl(community.banner) ? (
            <Image
              source={{ uri: community.banner }}
              style={styles.banner}
              contentFit="cover"
            />
          ) : (
            <View
              style={[styles.banner, { backgroundColor: t.colors.bgElevated }]}
            />
          )}

          <View style={styles.headRow}>
            {isHttpUrl(community.icon) ? (
              <Image
                source={{ uri: community.icon }}
                style={[styles.icon, { borderColor: sourceColor }]}
                contentFit="cover"
              />
            ) : (
              <View
                style={[
                  styles.icon,
                  styles.iconFallback,
                  { backgroundColor: t.colors.bg, borderColor: sourceColor },
                ]}
              >
                <Ionicons
                  name={
                    community.source === "reddit" ? "logo-reddit" : "planet"
                  }
                  size={t.iconSize.lg}
                  color={
                    community.source === "reddit"
                      ? t.colors.redditText
                      : t.colors.lemmyText
                  }
                  accessible={false}
                />
              </View>
            )}
            <View style={styles.headText}>
              <Text
                style={[t.type.title, { color: t.colors.text }]}
                numberOfLines={2}
              >
                {community.title || community.name}
              </Text>
              <Text style={[t.type.small, { color: t.colors.textTertiary }]}>
                {community.handle}
                {community.isNSFW ? " · NSFW" : ""}
              </Text>
            </View>
          </View>

          <View style={styles.statsRow}>
            <View
              style={styles.stat}
              accessible
              accessibilityLabel={`${spokenCount(community.subscriberCount)} ${
                community.source === "reddit" ? "members" : "subscribers"
              }`}
            >
              <Text style={[t.type.title, { color: t.colors.text }]}>
                {compactNumber(community.subscriberCount)}
              </Text>
              <Text style={[t.type.small, { color: t.colors.textTertiary }]}>
                {community.source === "reddit" ? "members" : "subscribers"}
              </Text>
            </View>
            {canSubscribe ? (
              <Pressable
                onPress={toggleSub}
                accessibilityRole="button"
                accessibilityLabel={
                  subscribed
                    ? `Leave ${community.handle}`
                    : `Join ${community.handle}`
                }
                // A31: the label already says Join/Leave; "selected" misled.
                accessibilityState={{ busy: subBusy }}
                hitSlop={{ top: 4, bottom: 4 }}
                style={[
                  styles.joinBtn,
                  {
                    borderRadius: t.radius.pill,
                    backgroundColor: subscribed
                      ? t.colors.bgElevated
                      : t.colors.accentActive,
                    borderColor: subscribed
                      ? t.colors.border
                      : t.colors.accentActive,
                  },
                ]}
              >
                <Text
                  maxFontSizeMultiplier={t.maxFontScale.headline}
                  style={[
                    t.type.headline,
                    {
                      color: subscribed
                        ? t.colors.textSecondary
                        : t.colors.onAccent,
                    },
                  ]}
                >
                  {subscribed ? "Joined" : "Join"}
                </Text>
              </Pressable>
            ) : null}
          </View>

          {/* Wiki entry — Reddit only (capability-gated). */}
          {caps.supportsWiki && adapter.getWikiPage ? (
            <Pressable
              onPress={() => navigation.navigate("Wiki", { community })}
              accessibilityRole="button"
              accessibilityLabel="Community wiki"
              style={({ pressed }) => [
                styles.linkRow,
                {
                  borderColor: t.colors.border,
                  backgroundColor: pressed
                    ? t.colors.cardPressed
                    : t.colors.card,
                  borderRadius: t.radius.md,
                },
              ]}
            >
              <Ionicons
                name="book-outline"
                size={t.iconSize.md}
                color={t.colors.accentText}
              />
              <Text
                style={[
                  t.type.body,
                  { color: t.colors.text, flex: 1, marginLeft: spacing.md },
                ]}
              >
                Wiki
              </Text>
              <Ionicons
                name="chevron-forward"
                size={t.iconSize.sm}
                color={t.colors.textTertiary}
              />
            </Pressable>
          ) : null}

          <CommunityTwinsCard
            community={community}
            onOpenCommunity={(c) =>
              navigation.push("Community", { community: c })
            }
          />

          {description ? (
            <View style={styles.section}>
              <SectionHeader title="About" inset={false} />
              <Markdown source={description} />
            </View>
          ) : null}

          {rules && rules.length > 0 ? (
            <View style={styles.section}>
              <SectionHeader title="Rules" inset={false} />
              {rules.map((r, i) => (
                <RuleRow key={`${r.name}-${i}`} index={i + 1} rule={r} />
              ))}
            </View>
          ) : null}
        </ScrollView>
      )}
    </View>
  );
}

function RuleRow({ index, rule }: { index: number; rule: CommunityRule }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const detail = textOf(rule.description);
  return (
    <View style={[styles.rule, { borderBottomColor: t.colors.border }]}>
      <Pressable
        onPress={() => detail && setOpen((o) => !o)}
        accessibilityRole={detail ? "button" : "text"}
        accessibilityLabel={`Rule ${index}: ${rule.name}`}
        // A31: rules with detail disclose it.
        accessibilityState={detail ? { expanded: open } : undefined}
        style={styles.ruleHead}
      >
        <Text
          style={[t.type.meta, { color: t.colors.textTertiary, width: 22 }]}
        >
          {index}.
        </Text>
        <Text style={[t.type.headline, { color: t.colors.text, flex: 1 }]}>
          {rule.name}
        </Text>
        {detail ? (
          <Ionicons
            name={open ? "chevron-up" : "chevron-down"}
            size={t.iconSize.sm}
            color={t.colors.textTertiary}
          />
        ) : null}
      </Pressable>
      {open && detail ? (
        <View style={{ marginLeft: 22, marginTop: spacing.xs }}>
          <Markdown source={detail} color={t.colors.textSecondary} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  banner: { width: "100%", height: 110 },
  // The avatar overlaps the banner by 24pt; the name column starts below the
  // banner edge (paddingTop) so it never sits on top of the banner image.
  headRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingHorizontal: spacing.lg,
    marginTop: -24,
  },
  headText: { flex: 1, marginLeft: spacing.md, paddingTop: 30 },
  icon: {
    width: 64,
    height: 64,
    borderRadius: radius.pill,
    borderWidth: 3,
  },
  iconFallback: { alignItems: "center", justifyContent: "center" },
  statsRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.lg,
    marginTop: spacing.md,
  },
  stat: { flex: 1 },
  joinBtn: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
  },
  linkRow: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: spacing.lg,
    marginTop: spacing.lg,
    minHeight: 44,
    padding: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  section: { paddingHorizontal: spacing.lg },
  rule: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 10,
  },
  ruleHead: { flexDirection: "row", alignItems: "center" },
});
