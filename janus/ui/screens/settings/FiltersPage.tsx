import React, { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";

import { useAdapters } from "../../AdapterContext";
import { setBlocked, useBlockedVersion } from "../../blockUser";
import { useSettings } from "../../SettingsContext";
import { useSearchField } from "../../useSearchField";
import { singleLineInputType, useTheme } from "../../theme";
import { sourceIcon, sourceTint } from "../../sourceLook";
import { SettingsGroup } from "../../components/ListGroup";
import { ListRow } from "../../components/ListRow";
import { Button } from "../../components/Button";
import { IconButton } from "../../components/IconButton";
import { CommunityPicker } from "../../components/CommunityPicker";
import { useMuteActions } from "../feed/useMuteActions";
import {
  ActionRow,
  NavRow,
  SettingRowShell,
  ToggleRow,
} from "../../components/SettingRows";
import { showToast } from "../../components/Toast";
import { describeMute } from "../../postFilters";
import { useAutoMuteActions, useAutoMuteSnapshot } from "../../aiAutoMute";
import { autoMuteRecordFor } from "../../../app/aiLensAutoMute";
import { listBlocked } from "../../../app/blockedUsers";
import { accountLabel } from "../../../app/notify/poller";
import type { JanusId } from "../../../core/ids";
import type { PostFilters } from "../../../app/settingsStore";
import {
  openSettingsPage,
  SettingsPageLayout,
  type SettingsPageProps,
} from "./SettingsLayout";

type MuteList = "mutedCommunities" | "mutedUsers";

/**
 * Muted & Filtered (S2, S18) — keyword filters with an inline add field and
 * undoable removal, then muted communities and users named by their real
 * handles (r/privacy, asklemmy@lemmy.ml) with the right network icon. Those are
 * local to this device. Below them, the people you blocked from Janus: a block
 * is the network's own, so undoing one here undoes it there.
 */
export function FiltersPage({ navigation }: SettingsPageProps) {
  const t = useTheme();
  const { settings, set } = useSettings();
  const f = settings.filters;
  // Uncontrolled (useSearchField): a controlled `value` lost the tail of a
  // fast typing burst on iOS (the field kept "linux" of "linuxgaming").
  const keyword = useSearchField();
  // Re-render when the auto-mute ledger changes (labels, review count).
  const autoMute = useAutoMuteSnapshot();
  const { unmute: unmuteAuto } = useAutoMuteActions();

  const [picking, setPicking] = useState(false);
  const { mute } = useMuteActions({ filters: f, set });

  const { manager } = useAdapters();
  useBlockedVersion();
  const blockedPeople = manager
    .signedInAdapters()
    .flatMap((adapter) =>
      listBlocked(adapter.account.id).map((person) => ({ adapter, person })),
    );

  const patchFilters = (fn: (f: PostFilters) => Partial<PostFilters>) =>
    set((s) => ({ filters: { ...s.filters, ...fn(s.filters) } }));

  const addKeyword = () => {
    const word = keyword.draft.current.trim();
    if (!word) return;
    if (f.keywords.some((k) => k.toLowerCase() === word.toLowerCase())) {
      showToast({ message: `"${word}" is already filtered`, tone: "warning" });
      keyword.clear();
      return;
    }
    patchFilters((cur) => ({ keywords: [...cur.keywords, word] }));
    keyword.clear();
  };

  const removeKeyword = (word: string) => {
    patchFilters((cur) => ({
      keywords: cur.keywords.filter((k) => k !== word),
    }));
    showToast({
      message: `Removed "${word}"`,
      action: {
        label: "Undo",
        onPress: () =>
          patchFilters((cur) =>
            cur.keywords.includes(word)
              ? {}
              : { keywords: [...cur.keywords, word] },
          ),
      },
    });
  };

  const unmute = (list: MuteList, id: JanusId, name: string) => {
    const label = f.mutedLabels?.[id];
    patchFilters((cur) => {
      const labels = { ...(cur.mutedLabels ?? {}) };
      delete labels[id];
      return {
        [list]: cur[list].filter((x) => x !== id),
        mutedLabels: labels,
      };
    });
    showToast({
      message: `Unmuted ${name}`,
      action: {
        label: "Undo",
        onPress: () =>
          patchFilters((cur) => ({
            [list]: cur[list].includes(id) ? cur[list] : [...cur[list], id],
            mutedLabels: label
              ? { ...(cur.mutedLabels ?? {}), [id]: label }
              : cur.mutedLabels,
          })),
      },
    });
  };

  const muteRow = (list: MuteList, id: JanusId) => {
    const kind = list === "mutedCommunities" ? "community" : "user";
    const d = describeMute(id, f.mutedLabels?.[id], kind);
    // Auto-mutes read distinctly ("by AI Lens"), and their Unmute also
    // allowlists the person — the same as Undo on the auto-mute toast.
    const auto =
      kind === "user" ? autoMuteRecordFor(id, f.mutedLabels?.[id]) : null;
    const icon =
      kind === "user"
        ? "person-circle-outline"
        : d.source && d.source !== "lemmy"
          ? sourceIcon(d.source)
          : "planet-outline";
    const tint = d.source
      ? sourceTint(t.colors, d.source)
      : t.colors.textSecondary;
    return (
      <ListRow
        key={id}
        icon={icon}
        iconTint={tint}
        title={d.title}
        subtitle={auto ? "Muted by AI Lens" : undefined}
        accessibilityLabel={
          auto ? `${d.title}, muted by AI Lens` : `Muted ${kind} ${d.title}`
        }
        accessory={
          <Button
            title="Unmute"
            variant="ghost"
            size="sm"
            accessibilityLabel={`Unmute ${d.title}`}
            onPress={() =>
              auto ? unmuteAuto(auto) : unmute(list, id, d.title)
            }
          />
        }
      />
    );
  };

  return (
    <View style={styles.fill}>
      <SettingsPageLayout title="Muted & Filtered" navigation={navigation}>
        <SettingsGroup
          first
          header="Keywords"
          footer={
            f.wholeWords
              ? "Hides posts whose title or text contains a keyword as a whole word, on Reddit and every Lemmy instance."
              : 'Hides posts whose title or text contains a keyword anywhere — "art" also hides "party". Turn on whole words to stop that.'
          }
        >
          <SettingRowShell>
            <View style={styles.addRow}>
              <TextInput
                {...keyword.inputProps}
                onSubmitEditing={addKeyword}
                placeholder="Add keyword…"
                placeholderTextColor={t.colors.textTertiary}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="done"
                submitBehavior="submit"
                accessibilityLabel="Add a keyword filter"
                testID="keyword-input"
                style={[
                  singleLineInputType(t.type.body),
                  { minHeight: 33 },
                  styles.input,
                  { color: t.colors.text },
                ]}
              />
              <Button
                title="Add"
                size="sm"
                variant="ghost"
                disabled={!keyword.query.trim()}
                onPress={addKeyword}
                accessibilityLabel="Add keyword"
                testID="keyword-add"
              />
            </View>
          </SettingRowShell>
          {f.keywords.map((k) => (
            <ListRow
              key={`kw-${k}`}
              icon="text-outline"
              title={k}
              accessibilityLabel={`Keyword ${k}`}
              accessory={
                <IconButton
                  icon="remove-circle"
                  tone="danger"
                  size="sm"
                  label={`Remove keyword ${k}`}
                  onPress={() => removeKeyword(k)}
                />
              }
            />
          ))}
          <ToggleRow
            label="Match whole words only"
            value={!!f.wholeWords}
            onChange={(v) => patchFilters(() => ({ wholeWords: v }))}
            testID="toggle-whole-words"
          />
        </SettingsGroup>

        <SettingsGroup
          header="Muted communities"
          footer={
            f.mutedCommunities.length
              ? undefined
              : "Hides a community's posts wherever they turn up. A post's ⋯ menu can mute its community, too."
          }
        >
          {f.mutedCommunities.map((id) => muteRow("mutedCommunities", id))}
          <ActionRow
            icon="add-circle-outline"
            title="Mute a community…"
            onPress={() => setPicking(true)}
            testID="filters-mute-community"
          />
        </SettingsGroup>

        <SettingsGroup
          header="Muted users"
          footer={
            (f.mutedUsers.length
              ? ""
              : "Mute someone from their profile, a comment's menu or a post's ⋯ menu. ") +
            "Only on this device — muting hides posts here; it doesn't block anyone on Reddit or Lemmy."
          }
        >
          {f.mutedUsers.map((id) => muteRow("mutedUsers", id))}
        </SettingsGroup>

        {blockedPeople.length > 0 ? (
          <SettingsGroup
            header="Blocked people"
            footer="Blocked from Janus, on Reddit or your Lemmy instance. Blocks you made on their websites aren't listed."
          >
            {blockedPeople.map(({ adapter, person }) => (
              <ListRow
                key={`${adapter.account.id}|${person.id}`}
                icon="ban-outline"
                iconTint={
                  adapter.source === "reddit" ? t.colors.reddit : t.colors.lemmy
                }
                title={person.handle}
                subtitle={`Blocked by ${accountLabel(adapter)}`}
                accessibilityLabel={`${person.handle}, blocked by ${accountLabel(adapter)}`}
                accessory={
                  <Button
                    title="Unblock"
                    variant="ghost"
                    size="sm"
                    accessibilityLabel={`Unblock ${person.handle}`}
                    onPress={() =>
                      void setBlocked(
                        adapter,
                        { id: person.id as JanusId, handle: person.handle },
                        false,
                      )
                    }
                  />
                }
              />
            ))}
          </SettingsGroup>
        ) : null}

        {autoMute.enabled ||
        autoMute.muted.length ||
        autoMute.suggested.length ||
        autoMute.allow.length ? (
          <SettingsGroup footer="People AI Lens muted after repeated high-confidence AI posts, with the evidence — unmute or keep each one.">
            <NavRow
              icon="sparkles-outline"
              title="Auto-muted by AI Lens"
              value={
                autoMute.muted.length + autoMute.suggested.length
                  ? String(autoMute.muted.length + autoMute.suggested.length)
                  : undefined
              }
              onPress={() => openSettingsPage(navigation, "aiAutoMute")}
              testID="filters-ai-automute"
            />
          </SettingsGroup>
        ) : null}
      </SettingsPageLayout>

      {picking ? (
        <CommunityPicker
          scope="all"
          title="Mute a community"
          onSelect={(sel) => {
            setPicking(false);
            if (sel && sel !== "subscribed")
              mute("mutedCommunities", sel.id, sel.handle);
          }}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  addRow: { flexDirection: "row", alignItems: "center" },
  input: { flex: 1, paddingVertical: 6, marginRight: 8 },
});
