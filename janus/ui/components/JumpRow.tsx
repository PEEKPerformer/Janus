import React from "react";
import { ActivityIndicator } from "react-native";

import { jumpLabel, type JumpTarget } from "../../app/jumpTarget";
import { useTheme } from "../theme";
import { DrawerRow } from "./CommunityRow";

/** "Go to r/pics": the row for text that already names where it leads. */
export function JumpRow({
  target,
  busy,
  onPress,
}: {
  target: JumpTarget;
  /** Finding it (a Lemmy address takes a request or two). */
  busy: boolean;
  onPress: () => void;
}) {
  const t = useTheme();
  return (
    <DrawerRow
      title={jumpLabel(target)}
      subtitle={
        target.kind === "link"
          ? target.url.replace(/^https?:\/\/(www\.)?/i, "")
          : undefined
      }
      icon={
        target.kind === "link"
          ? "link-outline"
          : target.kind === "user"
            ? "person-outline"
            : "arrow-forward-circle-outline"
      }
      iconTint={t.colors.accentText}
      titleTone="accent"
      onPress={onPress}
      trailing={
        busy ? <ActivityIndicator color={t.colors.accentText} /> : undefined
      }
      testID="jump-row"
    />
  );
}
