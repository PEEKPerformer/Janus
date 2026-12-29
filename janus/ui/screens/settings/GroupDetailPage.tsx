import React, { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";

import { useAdapters } from "../../AdapterContext";
import { useTheme } from "../../theme";
import { sourceIcon, sourceTint } from "../../sourceLook";
import { SettingsGroup } from "../../components/ListGroup";
import { ListRow } from "../../components/ListRow";
import { IconButton } from "../../components/IconButton";
import { ActionRow } from "../../components/SettingRows";
import { EmptyView } from "../../components/StateViews";
import { showToast } from "../../components/Toast";
import { CommunityPicker } from "../../components/CommunityPicker";
import { parseId } from "../../../core/ids";
import type { Community } from "../../../core/model";
import {
  addressLabel,
  parseCommunityAddress,
  removeGroup,
  updateGroup,
  type CommunityAddress,
  type FeedGroup,
} from "../../../app/feedGroups";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";

/** A picked Community as a group member address (home instance for Lemmy). */
export function communityToAddress(c: Community): CommunityAddress {
  if (c.source === "reddit")
    return { source: "reddit", name: c.name.replace(/^r\//i, "") };
  if (c.source === "hn") return { source: "hn", name: parseId(c.id).nativeId };
  const handle = c.handle.replace(/^[!@]/, "");
  const at = handle.indexOf("@");
  if (at > 0)
    return {
      source: "lemmy",
      name: handle.slice(0, at),
      instance: handle.slice(at + 1).toLowerCase(),
    };
  return { source: "lemmy", name: c.name, instance: c.instance.toLowerCase() };
}

const memberKey = (a: CommunityAddress) => addressLabel(a).toLowerCase();

/** `members` + `add`, without anything already in the group. */
export function withMember(
  members: readonly CommunityAddress[],
  add: CommunityAddress,
): CommunityAddress[] | null {
  const key = memberKey(add);
  return members.some((m) => memberKey(m) === key) ? null : [...members, add];
}

/**
 * One feed group (S19): rename, add members through the community picker (or
 * by typed address), remove members with undo, delete the group.
 */
export function GroupDetailPage({
  navigation,
  groupId,
}: SettingsPageProps & { groupId?: string }) {
  const t = useTheme();
  const { adapters, manager, groups, reloadGroups } = useAdapters();
  const [picking, setPicking] = useState(false);
  const group = groups.find((g) => g.id === groupId);

  /**
   * Apply `fn` to the group as currently STORED (not this render's copy), so
   * an Undo toast or a prompt callback that outlives a re-render can't write
   * back a stale member list. The read and write run inside feedGroups' one
   * write chain, so quick overlapping taps (remove, then Undo) apply in order.
   * `fn` returning null means "nothing to change".
   */
  const mutate = async (
    fn: (g: FeedGroup) => FeedGroup | null,
  ): Promise<"saved" | "unchanged" | "error"> => {
    try {
      const r = await updateGroup(groupId ?? "", fn);
      if (r === "missing") return "error";
      if (r === "saved") await reloadGroups();
      return r;
    } catch {
      Alert.alert("Couldn't save the feed", "Please try again.");
      return "error";
    }
  };

  if (!group) {
    return (
      <SettingsPageLayout title="Custom feed" navigation={navigation}>
        <EmptyView
          title="This custom feed no longer exists"
          icon="albums-outline"
          action={{ label: "Back", onPress: () => navigation.goBack() }}
        />
      </SettingsPageLayout>
    );
  }

  const addMember = async (addr: CommunityAddress) => {
    const r = await mutate((g) => {
      const members = withMember(g.members, addr);
      return members ? { ...g, members } : null;
    });
    if (r === "unchanged")
      showToast({
        message: `${addressLabel(addr)} is already in ${group.name}`,
        tone: "warning",
      });
    else if (r === "saved")
      showToast({ message: `Added ${addressLabel(addr)}`, haptic: "light" });
  };

  const removeMember = async (addr: CommunityAddress) => {
    const key = memberKey(addr);
    const r = await mutate((g) => ({
      ...g,
      members: g.members.filter((m) => memberKey(m) !== key),
    }));
    if (r !== "saved") return;
    showToast({
      message: `Removed ${addressLabel(addr)}`,
      action: { label: "Undo", onPress: () => void addMember(addr) },
    });
  };

  const rename = () =>
    Alert.prompt?.(
      "Rename custom feed",
      undefined,
      async (raw) => {
        const name = (raw ?? "").trim();
        if (name)
          await mutate((g) => (g.name === name ? null : { ...g, name }));
      },
      "plain-text",
      group.name,
    );

  const addByAddress = () =>
    Alert.prompt?.(
      `Add to ${group.name}`,
      "r/privacy · privacy@lemmy.ml · https://hexbear.net/c/technology",
      (raw) => {
        if (!(raw ?? "").trim()) return;
        const addr = parseCommunityAddress(raw ?? "", manager.defaultLemmy);
        if (!addr) {
          Alert.alert(
            "Unrecognized",
            "Use r/name, name@instance, or a full community URL.",
          );
          return;
        }
        void addMember(addr);
      },
      "plain-text",
      "",
      "url",
    );

  const deleteGroup = () =>
    Alert.alert(
      "Delete custom feed?",
      `"${group.name}" will be removed. The communities themselves aren't affected.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            try {
              await removeGroup(group.id);
              await reloadGroups();
              navigation.goBack();
            } catch {
              Alert.alert("Couldn't delete the feed", "Please try again.");
            }
          },
        },
      ],
    );

  return (
    <View style={styles.fill}>
      <SettingsPageLayout title={group.name} navigation={navigation}>
        <SettingsGroup first>
          <ListRow
            title="Name"
            value={group.name}
            accessory="chevron"
            hint="Renames this feed"
            onPress={rename}
            testID="group-rename"
          />
        </SettingsGroup>

        <SettingsGroup
          header="Communities"
          footer={
            group.members.length
              ? undefined
              : "Add communities from Reddit and any Lemmy instance."
          }
        >
          {group.members.map((m) => (
            <ListRow
              key={memberKey(m)}
              icon={
                m.source === "lemmy" ? "planet-outline" : sourceIcon(m.source)
              }
              iconTint={sourceTint(t.colors, m.source)}
              title={addressLabel(m)}
              accessory={
                <IconButton
                  icon="remove-circle"
                  tone="danger"
                  size="sm"
                  label={`Remove ${addressLabel(m)} from ${group.name}`}
                  onPress={() => void removeMember(m)}
                />
              }
            />
          ))}
          <ActionRow
            title="Add community…"
            icon="add-circle-outline"
            accessibilityLabel={`Add a community to ${group.name}`}
            onPress={() => setPicking(true)}
            testID="group-add-community"
          />
          <ActionRow
            title="Add by address…"
            icon="link-outline"
            onPress={addByAddress}
            testID="group-add-address"
          />
        </SettingsGroup>

        <SettingsGroup>
          <ActionRow
            title="Delete custom feed"
            icon="trash-outline"
            destructive
            accessibilityLabel={`Delete ${group.name}`}
            onPress={deleteGroup}
            testID="group-delete"
          />
        </SettingsGroup>
      </SettingsPageLayout>

      {picking ? (
        <CommunityPicker
          adapters={adapters}
          scope="all"
          toRead
          title={`Add to ${group.name}`}
          isPicked={(c) => {
            const key = memberKey(communityToAddress(c));
            return group.members.some((m) => memberKey(m) === key);
          }}
          // Stays open, so several can be added in a row; a second tap on
          // one takes it out again.
          onSelect={(sel) => {
            if (!sel || sel === "subscribed") return;
            const addr = communityToAddress(sel);
            const has = group.members.some(
              (m) => memberKey(m) === memberKey(addr),
            );
            void (has ? removeMember(addr) : addMember(addr));
          }}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
