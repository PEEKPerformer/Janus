import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useTheme } from "../../../theme";
import { useAdapters } from "../../../AdapterContext";
import { useOffline } from "../../../hooks";
import { JText } from "../../../components/JText";
import { Button } from "../../../components/Button";
import { Banner } from "../../../components/Banner";
import type { IoniconName } from "../../../components/IconButton";
import { playHaptic } from "../../../haptics";
import { StepScaffold } from "../StepScaffold";
import type { StepProps } from "../types";

function Point({ icon, text }: { icon: IoniconName; text: string }) {
  const t = useTheme();
  return (
    <View style={styles.point}>
      <Ionicons
        name={icon}
        size={t.iconSize.md}
        color={t.colors.textSecondary}
        style={{ marginRight: t.spacing.md }}
      />
      <JText tone="secondary" style={styles.flex}>
        {text}
      </JText>
    </View>
  );
}

/**
 * Step 3 (Reddit chosen). Sign-in runs through the existing LoginHost
 * overlay; success is detected from the adapters. Skipping a Reddit-only
 * setup without an account would end on a feed that can't load, so it shows
 * an interstitial that brings Lemmy back in or retries the sign-in.
 */
export function RedditStep({ state, next, goTo, noteSkipped }: StepProps) {
  const t = useTheme();
  const { adapters, requestLogin } = useAdapters();
  const offline = useOffline();
  const account = adapters.reddit.account;
  const signedIn = !account.isGuest;
  const [interstitial, setInterstitial] = useState(false);

  // A sign-in that lands while this step is up gets the success haptic.
  const wasSignedIn = useRef(signedIn);
  useEffect(() => {
    if (signedIn && !wasSignedIn.current) {
      playHaptic("success");
      setInterstitial(false);
    }
    wasSignedIn.current = signedIn;
  }, [signedIn]);

  const notNow = () => {
    if (state.choices.sources === "reddit") {
      setInterstitial(true);
      return;
    }
    noteSkipped("reddit");
    next();
  };

  if (interstitial && !signedIn) {
    return (
      <StepScaffold
        title="Reddit won't load without an account."
        subtitle="Add Lemmy too, so your feed has something to show, or sign in to Reddit."
        testID="onboarding-reddit-interstitial"
        footer={
          <>
            <Button
              title="Add Lemmy too"
              fullWidth
              onPress={() => {
                noteSkipped("reddit");
                goTo("lemmyHome", { sources: "both" });
              }}
              testID="onboarding-add-lemmy"
            />
            <Button
              title="Sign in to Reddit"
              variant="secondary"
              fullWidth
              disabled={offline}
              onPress={() => requestLogin("reddit")}
              testID="onboarding-reddit-signin-retry"
            />
          </>
        }
      />
    );
  }

  return (
    <StepScaffold
      title="Sign in to Reddit"
      subtitle={
        signedIn
          ? undefined
          : "Reddit only serves apps to signed-in accounts. You sign in on reddit.com itself. Janus never sees your password."
      }
      testID="onboarding-step-reddit"
      footer={
        signedIn ? (
          <Button
            title="Continue"
            fullWidth
            onPress={() => next()}
            testID="onboarding-continue"
          />
        ) : (
          <>
            <Button
              title="Sign in with Reddit"
              icon="logo-reddit"
              fullWidth
              disabled={offline}
              onPress={() => requestLogin("reddit")}
              testID="onboarding-reddit-signin"
            />
            <Button
              title="Not now"
              variant="ghost"
              fullWidth
              onPress={notNow}
              testID="onboarding-reddit-notnow"
            />
          </>
        )
      }
    >
      {signedIn ? (
        <View
          style={[styles.point, { marginTop: t.spacing.lg }]}
          accessible
          accessibilityRole="text"
          accessibilityLabel={`Signed in as u/${account.username}`}
          testID="onboarding-reddit-signed-in"
        >
          <Ionicons
            name="checkmark-circle"
            size={t.iconSize.lg}
            color={t.colors.success}
            style={{ marginRight: t.spacing.sm }}
          />
          <JText variant="headline">Signed in as u/{account.username}</JText>
        </View>
      ) : (
        <View style={{ marginTop: t.spacing.lg, gap: t.spacing.md }}>
          {offline ? (
            <Banner
              compact
              tone="warning"
              icon="cloud-offline-outline"
              message="You're offline. Connect to sign in, or continue and add Reddit later."
              testID="onboarding-reddit-offline"
            />
          ) : null}
          <Point
            icon="lock-closed-outline"
            text="Your session stays in this phone's keychain"
          />
          <Point
            icon="refresh-outline"
            text="Sign out any time in Settings → Accounts"
          />
        </View>
      )}
    </StepScaffold>
  );
}

const styles = StyleSheet.create({
  point: { flexDirection: "row", alignItems: "center" },
  flex: { flex: 1 },
});
