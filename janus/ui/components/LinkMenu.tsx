/**
 * What a long-press on a link (or a picture in a post's text) offers: open,
 * open in the browser, copy, share. Callers use {@link showLinkMenu}; a
 * screen that mounts a {@link LinkMenuHost} gets the design-system sheet.
 */
import React, { useEffect, useState } from "react";
import { ActionSheetIOS } from "react-native";
import * as Clipboard from "expo-clipboard";
import { isHttpUrl, openExternal, openLink } from "../links";
import { playHaptic } from "../haptics";
import { ActionSheet } from "./ActionSheet";
import { showToast } from "./Toast";
import { shareLink } from "../present";

type LinkMenuOpener = (url: string) => void;
/** Mounted hosts, oldest first; the newest one handles the long-press. */
const linkMenuHosts: LinkMenuOpener[] = [];

/**
 * Long-press on a markdown link. Shown by the most recently mounted
 * {@link LinkMenuHost}; without one (a screen that doesn't mount a host),
 * falls back to the native iOS action sheet so the gesture always works.
 */
export function showLinkMenu(url: string): void {
  playHaptic("medium");
  const host = linkMenuHosts[linkMenuHosts.length - 1];
  if (host) {
    host(url);
    return;
  }
  const choices = actionsFor(url);
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title: url,
      options: [...choices.map((c) => c.label), "Cancel"],
      cancelButtonIndex: choices.length,
    },
    (i) => choices[i]?.run(),
  );
}

interface LinkAction {
  label: string;
  icon: React.ComponentProps<typeof ActionSheet>["items"][number]["icon"];
  run: () => void;
}

function actionsFor(url: string): LinkAction[] {
  return [
    // The same as a tap: a Reddit or Lemmy link opens in Janus.
    { label: "Open link", icon: "open-outline", run: () => void openLink(url) },
    ...(isHttpUrl(url)
      ? [
          {
            label: "Open in browser",
            icon: "globe-outline" as const,
            run: () => void openExternal(url),
          },
        ]
      : []),
    {
      label: "Copy link",
      icon: "copy-outline",
      run: () =>
        void Clipboard.setStringAsync(url).then(() =>
          showToast({
            message: "Link copied",
            icon: "checkmark-circle",
            tone: "success",
          }),
        ),
    },
    {
      label: "Share link",
      icon: "share-outline",
      run: () => void shareLink({ url, message: url }),
    },
  ];
}

/** Renders the design-system ActionSheet for markdown link long-presses. */
export function LinkMenuHost() {
  const [url, setUrl] = useState<string | null>(null);
  const [shown, setShown] = useState("");
  useEffect(() => {
    const open: LinkMenuOpener = (u) => {
      setShown(u);
      setUrl(u);
    };
    linkMenuHosts.push(open);
    return () => {
      const i = linkMenuHosts.indexOf(open);
      if (i >= 0) linkMenuHosts.splice(i, 1);
    };
  }, []);
  return (
    <ActionSheet
      visible={url !== null}
      title={shown}
      onClose={() => setUrl(null)}
      items={actionsFor(shown).map(({ label, icon, run }) => ({
        label,
        icon,
        onPress: run,
      }))}
    />
  );
}
