import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import type { WikiPage } from "../../core/model";
import { spacing, useTheme } from "../theme";
import { useAdapters } from "../AdapterContext";
import { useCachedAsync } from "../hooks";
import { createSwrCache } from "../../app/swrCache";
import { relativeTime, spokenRelativeTime } from "../format";
import { Markdown } from "../components/Markdown";
import { ErrorView, EmptyView, LoadingView } from "../components/StateViews";
import { ScreenHeader } from "../components/ScreenHeader";
import { useReadableInsets } from "../layout";

type Props = NativeStackScreenProps<RootStackParamList, "Wiki">;

// Wikis are near-static prose — cache hard and serve from disk; a reopen within
// the day costs nothing. Pull-to-refresh (reload) still forces a fetch.
const WIKI_CACHE = createSwrCache("janus.wiki.v1");
const WIKI_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Community wiki viewer. Capability-gated to sources with a real wiki (Reddit) —
 * Lemmy never routes here. Loads the page natively (Reddit /wiki/{page}.json)
 * and renders the markdown through the shared renderer, rather than dropping the
 * user into a web view. Defaults to the wiki index.
 */
export function WikiScreen({ route, navigation }: Props) {
  const readable = useReadableInsets();
  const t = useTheme();
  const { adapterForEntity } = useAdapters();
  const { community, page } = route.params;
  const adapter = adapterForEntity(community);
  const slug = page ?? "index";

  const { data, loading, error, reload } = useCachedAsync<WikiPage | null>(
    WIKI_CACHE,
    `${community.id}:${slug}`,
    WIKI_TTL_MS,
    async () => {
      if (!adapter.getWikiPage) return null;
      return adapter.getWikiPage(community.id, slug);
    },
    [community.id, slug],
    { cacheFirst: true },
  );

  const content = data?.content?.markdown ?? data?.content?.text;
  const revised = data?.revisedAt
    ? `Updated ${relativeTime(data.revisedAt)}${data.revisedBy ? ` by ${data.revisedBy}` : ""}`
    : undefined;
  const revisedSpoken = data?.revisedAt
    ? `Updated ${spokenRelativeTime(data.revisedAt)}${data.revisedBy ? ` by ${data.revisedBy}` : ""}`
    : undefined;

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <ScreenHeader
        title="Wiki"
        subtitle={`${community.handle}${slug !== "index" ? ` · ${slug}` : ""}`}
        back={() => navigation.goBack()}
      />

      {loading ? (
        <LoadingView label="Loading wiki…" />
      ) : error ? (
        <ErrorView error={error} onRetry={reload} />
      ) : !content ? (
        <EmptyView
          title="No wiki page"
          detail="This community doesn't have a wiki here yet."
        />
      ) : (
        <ScrollView
          contentContainerStyle={[
            styles.body,
            { paddingHorizontal: spacing.lg + readable.paddingHorizontal },
          ]}
        >
          <Markdown source={content} />
          {revised ? (
            <Text
              accessibilityLabel={revisedSpoken}
              style={[
                t.type.small,
                { color: t.colors.textTertiary, marginTop: t.spacing.xl },
              ]}
            >
              {revised}
            </Text>
          ) : null}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: spacing.lg, paddingBottom: 48 },
});
