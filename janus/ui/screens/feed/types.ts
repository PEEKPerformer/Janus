import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../../types";
import type { useAdapters } from "../../AdapterContext";

/** Which route this FeedScreen instance is mounted as. */
export type FeedRouteKind = "root" | "community";
/** The root feed ("Feed") and a pushed community ("Community") share this screen. */
export type FeedProps = NativeStackScreenProps<
  RootStackParamList,
  "Feed" | "Community"
>;
export type FeedNavigation = FeedProps["navigation"];
export type ViewMode = "list" | "gallery";
export type Density = "compact" | "comfortable";
export type Layout = "cards" | "compact" | "gallery";

// AdapterContextValue isn't exported; derive the bits the feed hooks take.
export type FeedAdapterContext = ReturnType<typeof useAdapters>;
export type AdapterForEntity = FeedAdapterContext["adapterForEntity"];
