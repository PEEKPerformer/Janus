import React from "react";
import { Alert } from "react-native";

import { useAdapters } from "../../AdapterContext";
import { SettingsGroup } from "../../components/ListGroup";
import { ActionRow, NavRow } from "../../components/SettingRows";
import { saveGroup } from "../../../app/feedGroups";
import {
  SettingsPageLayout,
  openSettingsPage,
  type SettingsPageProps,
} from "./SettingsLayout";

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/**
 * Feed Groups (S19) — the list. Each group pushes its detail page; "New
 * group…" creates it and goes straight there so you can add members.
 */
export function GroupsPage({ navigation }: SettingsPageProps) {
  const { groups, reloadGroups } = useAdapters();

  const newGroup = () =>
    Alert.prompt?.(
      "New custom feed",
      "Name it, e.g. Privacy or Linux.",
      async (raw) => {
        const name = (raw ?? "").trim();
        if (!name) return;
        const id = `g${Date.now()}`;
        try {
          await saveGroup({ id, name, members: [] });
          await reloadGroups();
          openSettingsPage(navigation, "group", id);
        } catch {
          Alert.alert("Couldn't create the feed", "Please try again.");
        }
      },
    );

  return (
    <SettingsPageLayout title="Custom feeds" navigation={navigation}>
      <SettingsGroup
        first
        footer="A custom feed mixes communities from Reddit and any Lemmy instance into one feed — like a multireddit that spans the Fediverse. Open them from the drawer, where your Reddit multireddits are listed too."
      >
        {groups.map((g) => (
          <NavRow
            key={g.id}
            title={g.name}
            icon="albums-outline"
            value={plural(g.members.length, "community", "communities")}
            onPress={() => openSettingsPage(navigation, "group", g.id)}
            testID={`group-${g.id}`}
          />
        ))}
        <ActionRow
          title="New custom feed…"
          icon="add-circle-outline"
          accessibilityLabel="Create a new custom feed"
          onPress={newGroup}
          testID="new-group"
        />
      </SettingsGroup>
    </SettingsPageLayout>
  );
}
