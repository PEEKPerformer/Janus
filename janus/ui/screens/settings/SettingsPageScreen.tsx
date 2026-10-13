import React from "react";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../../types";
import type { SettingsPageId } from "../../settingsIndex";
import {
  HighlightLabelContext,
  SettingsPageIdContext,
  type SettingsNav,
  type SettingsPageProps,
} from "./SettingsLayout";
import { AccountsPage } from "./AccountsPage";
import { FeedPage } from "./FeedPage";
import { CommentsPage } from "./CommentsPage";
import { GroupsPage } from "./GroupsPage";
import { GroupDetailPage } from "./GroupDetailPage";
import { GesturesPage } from "./GesturesPage";
import { AppearancePage } from "./AppearancePage";
import { FiltersPage } from "./FiltersPage";
import { AiAutoMutePage } from "./AiAutoMutePage";
import { SensitivePage } from "./SensitivePage";
import { MediaPage } from "./MediaPage";
import { NotificationsPage } from "./NotificationsPage";
import { PrivacyPage } from "./PrivacyPage";
import { AboutPage } from "./AboutPage";

type Props = NativeStackScreenProps<RootStackParamList, "SettingsPage">;

const PAGES: Record<
  Exclude<SettingsPageId, "group">,
  React.ComponentType<SettingsPageProps>
> = {
  accounts: AccountsPage,
  feed: FeedPage,
  comments: CommentsPage,
  groups: GroupsPage,
  gestures: GesturesPage,
  appearance: AppearancePage,
  filters: FiltersPage,
  aiAutoMute: AiAutoMutePage,
  sensitive: SensitivePage,
  media: MediaPage,
  notifications: NotificationsPage,
  privacy: PrivacyPage,
  about: AboutPage,
};

/** The one `SettingsPage` route: renders the sub-page named by `page`. */
export function SettingsPageScreen({ navigation, route }: Props) {
  const nav = navigation as unknown as SettingsNav;
  const { page, groupId, highlight } = route.params;
  if (page === "group")
    return (
      <SettingsPageIdContext.Provider value="group">
        <GroupDetailPage navigation={nav} groupId={groupId} />
      </SettingsPageIdContext.Provider>
    );
  const id = PAGES[page] ? page : "feed";
  const Page = PAGES[id];
  return (
    <SettingsPageIdContext.Provider value={id}>
      <HighlightLabelContext.Provider value={highlight}>
        <Page navigation={nav} />
      </HighlightLabelContext.Provider>
    </SettingsPageIdContext.Provider>
  );
}
