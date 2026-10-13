import React, { useCallback, useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";

import type { Community } from "../../../../core/model";
import { useTheme } from "../../../theme";
import { useAdapters } from "../../../AdapterContext";
import { useSettings } from "../../../SettingsContext";
import { ListGroup } from "../../../components/ListGroup";
import { ListRow } from "../../../components/ListRow";
import { Button } from "../../../components/Button";
import { EmptyView, ListSkeleton } from "../../../components/StateViews";
import { playHaptic } from "../../../haptics";
import { saveGroup } from "../../../../app/feedGroups";
import { pinCommunity } from "../../../../app/communityAffinity";
import {
  STARTER_GROUP_ID,
  STARTER_GROUP_NAME,
} from "../../../../app/firstRunFeed";
import { adapterKey } from "../../../../app/AccountManager";
import {
  ensureAccountHistory,
  loadHistoryRanking,
  type HistoryCommunity,
} from "../../../../app/historyAffinity";
import {
  compactCount,
  spokenCount,
} from "../../../../sources/lemmy/instanceDirectory";
import { nameBesideOrigin, originKeyOf } from "../../../drawerData";
import {
  addressOfCommunity,
  HISTORY_PICKS,
  historyFirstSuggestions,
  mergeSuggestions,
  suggestionKey,
} from "../onboardingLogic";
import { StepScaffold } from "../StepScaffold";
import type { StepProps } from "../types";

const FIRST_PAGE = 8;
/** How long a just-signed-in account's history may hold the list back. */
export const HISTORY_WAIT_MS = 8000;

type Load =
  | { state: "loading" }
  | { state: "error" }
  | {
      state: "ready";
      items: Community[];
      /** Suggestion keys that come from your own activity. */
      learned: Set<string>;
    };

/**
 * Step 5: a few starter communities, from the home instance's busiest
 * (TopMonth, never NSFW) interleaved with Reddit's popular subreddits when
 * Reddit is signed in with fewer than 5 subscriptions. Signed in on an
 * origin → real follows; a guest's picks become the editable "Your
 * communities" group that opens as their home feed.
 *
 * Signed in during onboarding (and "Use my post history for Frequent" on):
 * the communities you're most active in — from your own posts, comments
 * and votes (app/historyAffinity), subscribed or not — lead the list.
 */
export function PicksStep({
  state,
  next,
  noteSkipped,
  noteFollowFailures,
}: StepProps) {
  const t = useTheme();
  const { manager, adapters, reloadGroups } = useAdapters();
  const { settings } = useSettings();
  const useHistory = settings.historyFrequent;
  const wantsLemmy = state.choices.sources !== "reddit";
  const wantsReddit = state.choices.sources !== "lemmy";
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [picked, setPicked] = useState<Set<string>>(
    () =>
      new Set(
        state.choices.picks.map(
          (a) =>
            `${a.source}:${(a.instance ?? "").toLowerCase()}:${a.name.toLowerCase()}`,
        ),
      ),
  );
  const [showAll, setShowAll] = useState(false);
  const [saving, setSaving] = useState(false);

  const home = manager.get(adapterKey("lemmy", manager.defaultLemmy));
  const reddit = adapters.reddit;

  const fetchSuggestions = useCallback(async () => {
    setLoad({ state: "loading" });
    const lemmyP =
      wantsLemmy && home ? home.getTrendingCommunities() : Promise.resolve([]);
    const redditP =
      wantsReddit && !reddit.account.isGuest
        ? reddit
            .getSubscriptions()
            .then((subs) =>
              subs.length < 5 ? reddit.getTrendingCommunities() : [],
            )
        : Promise.resolve([] as Community[]);
    const signedIn = useHistory
      ? manager
          .signedInAdapters()
          .filter((a) => (a.source === "reddit" ? wantsReddit : wantsLemmy))
      : [];
    const historyP: Promise<HistoryCommunity[]> = signedIn.length
      ? Promise.all(
          signedIn.map((a) => ensureAccountHistory(a, HISTORY_WAIT_MS)),
        ).then(() =>
          loadHistoryRanking(
            Date.now(),
            signedIn.map((a) => a.account.id),
          ),
        )
      : Promise.resolve([]);
    const [l, r, h] = await Promise.allSettled([lemmyP, redditP, historyP]);
    const lemmy = l.status === "fulfilled" ? l.value : [];
    const red = r.status === "fulfilled" ? r.value : [];
    const history = h.status === "fulfilled" ? h.value : [];
    const merged = historyFirstSuggestions(
      history,
      mergeSuggestions(lemmy, red),
      24 + HISTORY_PICKS,
    );
    const learnedKeys = new Set(
      merged
        .slice(0, HISTORY_PICKS)
        .filter((c) => history.some((x) => x.id === c.id))
        .map(suggestionKey),
    );
    const failed = l.status === "rejected" || r.status === "rejected";
    setLoad(
      merged.length === 0 && failed
        ? { state: "error" }
        : { state: "ready", items: merged, learned: learnedKeys },
    );
  }, [wantsLemmy, wantsReddit, home, reddit, manager, useHistory]);

  useEffect(() => {
    void fetchSuggestions();
  }, [fetchSuggestions]);

  const items = load.state === "ready" ? load.items : [];
  const learned = load.state === "ready" ? load.learned : null;
  const visible = showAll ? items : items.slice(0, FIRST_PAGE);
  const chosen = useMemo(
    () => items.filter((c) => picked.has(suggestionKey(c))),
    [items, picked],
  );

  const toggle = (c: Community) => {
    playHaptic("selection");
    const k = suggestionKey(c);
    setPicked((cur) => {
      const nextSet = new Set(cur);
      if (nextSet.has(k)) nextSet.delete(k);
      else nextSet.add(k);
      return nextSet;
    });
  };

  const onContinue = async () => {
    if (chosen.length === 0) {
      noteSkipped("picks");
      next();
      return;
    }
    setSaving(true);
    const follows: Community[] = [];
    const guestPicks: Community[] = [];
    for (const c of chosen) {
      const owner = manager.adapterForEntity(c);
      if (owner.account.isGuest) guestPicks.push(c);
      else follows.push(c);
    }
    const settled = await Promise.allSettled(
      follows.map((c) =>
        manager.adapterForEntity(c).setSubscription(c.id, true),
      ),
    );
    noteFollowFailures(settled.filter((s) => s.status === "rejected").length);
    const addresses = guestPicks.map(addressOfCommunity);
    if (addresses.length > 0) {
      try {
        await saveGroup({
          id: STARTER_GROUP_ID,
          name: STARTER_GROUP_NAME,
          members: addresses,
        });
        await reloadGroups();
      } catch {
        // No starter home then (the next groups load drops the MMKV seed so
        // it can't flip in and out); the picks are still pinned below.
      }
      const now = Date.now();
      await Promise.allSettled(
        guestPicks.map((c) =>
          pinCommunity(
            {
              id: c.id,
              source: c.source,
              instance: c.instance,
              name: c.name,
              handle: c.handle,
              icon: c.icon,
            },
            now,
          ),
        ),
      );
    }
    setSaving(false);
    next({ picks: addresses });
  };

  const n = chosen.length;
  return (
    <StepScaffold
      title="Start with a few communities"
      subtitle="Tap any that look interesting. You'll find more in the menu."
      testID="onboarding-step-picks"
      footer={
        <>
          <Button
            title={
              n === 0
                ? "Continue"
                : `Continue with ${n} ${n === 1 ? "community" : "communities"}`
            }
            fullWidth
            loading={saving}
            onPress={() => void onContinue()}
            testID="onboarding-continue"
          />
          {n > 0 ? null : (
            <Button
              title="Skip"
              variant="ghost"
              fullWidth
              onPress={() => {
                noteSkipped("picks");
                next();
              }}
              testID="onboarding-picks-skip"
            />
          )}
        </>
      }
    >
      <View style={{ marginTop: t.spacing.lg }}>
        {load.state === "loading" ? (
          <ListSkeleton variant="row" count={FIRST_PAGE} />
        ) : load.state === "error" ? (
          <EmptyView
            icon="cloud-offline-outline"
            title="Couldn't load suggestions"
            detail="You can find communities later from the menu."
            action={{ label: "Retry", onPress: () => void fetchSuggestions() }}
          />
        ) : items.length === 0 ? (
          <EmptyView
            icon="people-outline"
            title="Nothing to suggest right now"
            detail="You can find communities later from the menu."
          />
        ) : (
          <>
            <ListGroup first inset={false}>
              {visible.map((c) => {
                const origin = originKeyOf(c);
                const where = c.source === "reddit" ? "Reddit" : origin;
                const count = c.subscriberCount;
                const mine = !!learned?.has(suggestionKey(c));
                return (
                  <ListRow
                    key={suggestionKey(c)}
                    leading={
                      c.icon ? (
                        <Image
                          source={{ uri: c.icon }}
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: t.radius.pill,
                          }}
                          accessible={false}
                        />
                      ) : (
                        <Ionicons
                          name={
                            c.source === "reddit" ? "logo-reddit" : "planet"
                          }
                          size={t.iconSize.lg}
                          color={
                            c.source === "reddit"
                              ? t.colors.reddit
                              : t.colors.lemmy
                          }
                        />
                      )
                    }
                    title={nameBesideOrigin(c)}
                    subtitle={
                      mine
                        ? `${where} · You're active here`
                        : `${where} · ${compactCount(count)} subscribers`
                    }
                    role="checkbox"
                    accessory="check"
                    selected={picked.has(suggestionKey(c))}
                    accessibilityLabel={
                      mine
                        ? `${nameBesideOrigin(c)} on ${where}, you're active here`
                        : `${nameBesideOrigin(c)} on ${where}, ${spokenCount(count)} subscribers`
                    }
                    // The label already speaks the subtitle (with the count
                    // spelled out); don't read it again as the hint (A35).
                    hint=""
                    onPress={() => toggle(c)}
                    testID={`onboarding-pick-${suggestionKey(c)}`}
                  />
                );
              })}
            </ListGroup>
            {!showAll && items.length > FIRST_PAGE ? (
              <Button
                title="Show more"
                variant="ghost"
                onPress={() => setShowAll(true)}
                style={{ marginTop: t.spacing.sm, alignSelf: "center" }}
                testID="onboarding-picks-more"
              />
            ) : null}
          </>
        )}
      </View>
    </StepScaffold>
  );
}
