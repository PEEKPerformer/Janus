import React, { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";

import { useTheme } from "../../theme";
import { SettingsGroup } from "../../components/ListGroup";
import { ListRow } from "../../components/ListRow";
import { Button } from "../../components/Button";
import {
  ActionRow,
  NavRow,
  SettingRowShell,
} from "../../components/SettingRows";
import { showToast } from "../../components/Toast";
import { useOptionalAdapters } from "../../AdapterContext";
import {
  autoMuteName,
  useAutoMuteActions,
  useAutoMuteSnapshot,
} from "../../aiAutoMute";
import { spokenRelativeTime } from "../../format";
import {
  clearAllowlist,
  clearStrikes,
  removeFromAllowlist,
  type AiStrike,
  type AutoMuteRecord,
} from "../../../app/aiLensAutoMute";
import { getAiLensPolicy } from "../../../app/aiLensPolicy";
import { getPackedPost } from "../../../app/offlinePack";
import { parseId, type JanusId, type SourceKind } from "../../../core/ids";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";

/** "2 strikes · 96% and 93% fully AI-generated" — evidence at a glance. */
function evidenceLine(rec: AutoMuteRecord): string {
  const pcts = rec.evidence.map((s) => `${Math.round(s.confidence * 100)}%`);
  const list =
    pcts.length <= 2
      ? pcts.join(" and ")
      : `${pcts.slice(0, -1).join(", ")} and ${pcts[pcts.length - 1]}`;
  return `${rec.evidence.length} strikes · ${list} fully AI-generated`;
}

/**
 * "Auto-muted by AI Lens" — the review list for the opt-in auto-mute. Every
 * entry shows who, when, and the evidence (each excerpt with its confidence,
 * tappable to open the post or comment), with Unmute (which also allowlists
 * them) and Keep muted. Suggestions (made after the daily limit) can be
 * accepted or dismissed; the allowlist and pending strikes can be reset.
 * Reached from Settings → AI Lens and from Muted & Filtered.
 */
export function AiAutoMutePage({ navigation }: SettingsPageProps) {
  const t = useTheme();
  const snap = useAutoMuteSnapshot();
  const { unmute, keep, accept, dismiss } = useAutoMuteActions();
  const adapters = useOptionalAdapters();
  const [opening, setOpening] = useState<string | null>(null);
  const strikes = getAiLensPolicy().autoMute.strikes;

  const openEvidence = async (s: AiStrike) => {
    if (opening) return;
    setOpening(s.itemId);
    const focus = s.kind === "comment" ? s.itemId : undefined;
    try {
      let post = null;
      try {
        const parts = parseId(s.postId as JanusId);
        post = adapters
          ? await adapters
              .adapterForEntity({
                source: parts.source as SourceKind,
                instance: parts.instance,
              })
              .getPost(s.postId as JanusId)
          : null;
      } catch {
        post = null;
      }
      // Offline (or gone upstream): the Plane Mode pack may still hold it.
      post ??= getPackedPost(s.postId);
      if (post) navigation.navigate("Post", { post, focusCommentId: focus });
      else
        showToast({
          message: "Couldn't open — it may have been deleted",
          tone: "warning",
        });
    } finally {
      setOpening(null);
    }
  };

  const evidenceRows = (rec: AutoMuteRecord) =>
    rec.evidence.map((s, i) => {
      const pct = Math.round(s.confidence * 100);
      const what = s.kind === "comment" ? "Comment" : "Post";
      const when = spokenRelativeTime(s.at);
      return (
        <ListRow
          key={`${rec.key}-${s.itemId}`}
          icon={
            s.kind === "comment"
              ? "chatbubble-outline"
              : "document-text-outline"
          }
          title={`“${s.excerpt}”`}
          titleLines={3}
          subtitle={`Strike ${i + 1} · ${what} · ${pct}% fully AI-generated · judged ${when}`}
          accessory="chevron"
          accessibilityLabel={`Strike ${i + 1}: ${what.toLowerCase()} judged ${pct} percent fully AI-generated, ${when}. ${s.excerpt}`}
          hint={`Opens the ${what.toLowerCase()}`}
          onPress={() => void openEvidence(s)}
          testID={`evidence-${s.itemId}`}
        />
      );
    });

  const recordGroup = (
    rec: AutoMuteRecord,
    suggested: boolean,
    header?: string,
    footer?: string,
  ) => {
    const name = autoMuteName(rec);
    const when = spokenRelativeTime(rec.at);
    return (
      <SettingsGroup
        key={rec.key}
        header={header}
        footer={footer}
        testID={`automute-${rec.key}`}
      >
        <ListRow
          icon="person-circle-outline"
          title={name}
          subtitle={
            suggested
              ? `Suggested ${when} · ${evidenceLine(rec)}`
              : `Muted ${when}${rec.kept ? " · kept after review" : ""} · ${evidenceLine(rec)}`
          }
          accessibilityLabel={
            suggested
              ? `${name}, suggested for muting ${when}`
              : `${name}, muted by AI Lens ${when}${rec.kept ? ", kept after review" : ""}`
          }
        />
        {evidenceRows(rec)}
        <SettingRowShell>
          <View style={[styles.actions, { gap: t.spacing.sm }]}>
            {suggested ? (
              <>
                <Button
                  title="Mute"
                  size="sm"
                  variant="secondary"
                  accessibilityLabel={`Mute ${name}`}
                  onPress={() => accept(rec)}
                  testID={`automute-accept-${rec.key}`}
                />
                <Button
                  title="Don't mute"
                  size="sm"
                  variant="ghost"
                  accessibilityLabel={`Don't mute ${name}`}
                  hint="AI Lens won't suggest them again"
                  onPress={() => dismiss(rec)}
                  testID={`automute-dismiss-${rec.key}`}
                />
              </>
            ) : (
              <>
                <Button
                  title="Unmute"
                  size="sm"
                  variant="secondary"
                  accessibilityLabel={`Unmute ${name}`}
                  hint="Also stops AI Lens from auto-muting them again"
                  onPress={() => unmute(rec)}
                  testID={`automute-unmute-${rec.key}`}
                />
                {!rec.kept ? (
                  <Button
                    title="Keep muted"
                    size="sm"
                    variant="ghost"
                    accessibilityLabel={`Keep ${name} muted`}
                    onPress={() => keep(rec)}
                    testID={`automute-keep-${rec.key}`}
                  />
                ) : null}
              </>
            )}
          </View>
        </SettingRowShell>
      </SettingsGroup>
    );
  };

  const confirmResetAllow = () =>
    Alert.alert(
      "Reset the allowlist?",
      "Everyone on it can be auto-muted again if AI Lens strikes them twice more. Nobody is muted by this.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Reset", style: "destructive", onPress: clearAllowlist },
      ],
    );

  const nobody = !snap.muted.length && !snap.suggested.length;

  return (
    <SettingsPageLayout title="Auto-muted by AI Lens" navigation={navigation}>
      <SettingsGroup
        first
        footer={`When AI Lens judges ${strikes} separate posts or comments from the same person fully AI-generated (90%+ confidence, long enough to judge fairly), Janus mutes them on this device. It never blocks anyone on Reddit or Lemmy. Detectors can be wrong: unmuting someone here also stops AI Lens from auto-muting them again.`}
      >
        <NavRow
          icon="sparkles-outline"
          title="Auto-mute repeat AI posters"
          value={snap.enabled ? "On" : "Off"}
          onPress={() => navigation.navigate("AiLens")}
          testID="automute-settings"
        />
      </SettingsGroup>

      {nobody ? (
        <SettingsGroup
          header="Muted by AI Lens"
          footer={
            snap.enabled
              ? undefined
              : "Auto-mute is off — turn it on in Settings → AI Lens."
          }
        >
          <ListRow icon="person-circle-outline" title="No one yet" />
        </SettingsGroup>
      ) : null}

      {snap.muted.map((rec, i) =>
        recordGroup(rec, false, i === 0 ? "Muted by AI Lens" : undefined),
      )}

      {snap.suggested.map((rec, i) =>
        recordGroup(
          rec,
          true,
          i === 0 ? "Suggested" : undefined,
          i === snap.suggested.length - 1
            ? "Today's limit of automatic mutes was reached, so these weren't muted. Decide for each."
            : undefined,
        ),
      )}

      <SettingsGroup
        header="Pending strikes"
        footer="People with fewer strikes than the limit. Strikes expire after 90 days."
      >
        <ListRow
          icon="flag-outline"
          title={
            snap.pending.people
              ? `${snap.pending.people} ${snap.pending.people === 1 ? "person has" : "people have"} a strike`
              : "No pending strikes"
          }
        />
        {snap.pending.people ? (
          <ActionRow
            icon="refresh-outline"
            title="Clear pending strikes"
            onPress={() => {
              clearStrikes();
              showToast({ message: "Pending strikes cleared" });
            }}
            testID="automute-clear-strikes"
          />
        ) : null}
      </SettingsGroup>

      <SettingsGroup
        header="Never auto-muted"
        footer="Anyone you unmute or decline lands here, and AI Lens won't auto-mute them again. Removing someone lets new strikes count."
      >
        {snap.allow.map((e) => {
          const name = autoMuteName({
            authorId: e.authorId ?? e.key,
            handle: e.handle,
          });
          return (
            <ListRow
              key={e.key}
              icon="shield-checkmark-outline"
              title={name}
              subtitle={`Since ${spokenRelativeTime(e.at)}`}
              accessory={
                <Button
                  title="Remove"
                  size="sm"
                  variant="ghost"
                  accessibilityLabel={`Remove ${name} from the allowlist`}
                  onPress={() => removeFromAllowlist(e.key)}
                />
              }
            />
          );
        })}
        {snap.allow.length ? (
          <ActionRow
            icon="trash-outline"
            title="Reset allowlist"
            destructive
            onPress={confirmResetAllow}
            testID="automute-reset-allow"
          />
        ) : (
          <ListRow icon="shield-checkmark-outline" title="No one yet" />
        )}
      </SettingsGroup>
    </SettingsPageLayout>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center" },
});
