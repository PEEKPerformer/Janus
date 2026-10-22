import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState, StyleSheet, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { RootStackParamList } from "../../types";
import { radius, useTheme } from "../../theme";
import { useAdapters } from "../../AdapterContext";
import { useSettings } from "../../SettingsContext";
import { IconButton } from "../../components/IconButton";
import { Button } from "../../components/Button";
import { showToast } from "../../components/Toast";
import { playHaptic } from "../../haptics";
import { DURATION, SPRING, useReduceMotion } from "../../motion";
import {
  completeFirstRun,
  getFirstRun,
  markOnboardingSuspended,
  onboardingSteps,
  subscribeFirstRun,
  updateFirstRun,
  type FirstRunChoices,
  type OnboardingCaps,
  type OnboardingStepId,
} from "../../../app/firstRun";
import { setAnalyticsEnabled, track } from "../../../app/analytics";
import { setPackPrefs } from "../../../app/packPrefs";
import { RECOMMENDED_LEMMY_INSTANCE } from "../../../sources/lemmy/instanceDirectory";
import { deviceCanRunAiLens } from "./caps";
import {
  completionProps,
  finishPlan,
  previousHomePolicy,
  stepAfter,
  stepBefore,
} from "./onboardingLogic";
import type { StepProps } from "./types";
import { WelcomeStep } from "./steps/WelcomeStep";
import { SourcesStep } from "./steps/SourcesStep";
import { RedditStep } from "./steps/RedditStep";
import { LemmyHomeStep } from "./steps/LemmyHomeStep";
import { PicksStep } from "./steps/PicksStep";
import { AiLensStep } from "./steps/AiLensStep";
import { OfflineStep } from "./steps/OfflineStep";
import { PrivacyStep } from "./steps/PrivacyStep";
import { StepProgressContext } from "./StepScaffold";

type Props = NativeStackScreenProps<RootStackParamList, "Onboarding">;

const STEP_COMPONENTS: Record<
  OnboardingStepId,
  React.ComponentType<StepProps>
> = {
  welcome: WelcomeStep,
  sources: SourcesStep,
  reddit: RedditStep,
  lemmyHome: LemmyHomeStep,
  picks: PicksStep,
  offline: OfflineStep,
  aiLens: AiLensStep,
  privacy: PrivacyStep,
};

/**
 * First-run onboarding: one route that runs the steps internally, so every
 * choice lives in the first-run store and a killed app resumes at the step it
 * was on. Header: back (previous step), progress dots, Skip (applies the
 * defaults for everything left). Finishing resets the stack to the Feed —
 * plus AI Lens on top when the user chose to set it up.
 */
export function OnboardingScreen({ navigation }: Props) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  const {
    adapters,
    manager,
    setFeedScope,
    accounts,
    bumpAccountVersion,
    changeLemmyInstance,
  } = useAdapters();
  const { set } = useSettings();

  const [state, setState] = useState(getFirstRun);
  useEffect(() => {
    setState(getFirstRun());
    return subscribeFirstRun(() => setState(getFirstRun()));
  }, []);

  // Leaving for Safari (account sign-up) can get the app evicted; that next
  // cold launch isn't a crash, so it mustn't count toward the forced skip.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "background") markOnboardingSuspended(true);
      else if (s === "active") markOnboardingSuspended(false);
    });
    return () => sub.remove();
  }, []);

  const [aiLensCapable] = useState(deviceCanRunAiLens);
  const redditSignedIn = !adapters.reddit.account.isGuest;
  const caps = useMemo<OnboardingCaps>(
    () => ({ aiLensCapable, redditSignedIn }),
    [aiLensCapable, redditSignedIn],
  );
  const steps = useMemo(
    () => onboardingSteps(state.choices, caps),
    [state.choices, caps],
  );
  const stepId: OnboardingStepId =
    state.step && steps.includes(state.step) ? state.step : "welcome";
  const index = steps.indexOf(stepId);

  // Step-change motion: slide in the direction of travel (cross-fade under
  // Reduce Motion). Driven by a shared value, so it's one spring per change.
  const progress = useSharedValue(1);
  const direction = useRef(1);
  const prevIndex = useRef(index);
  // Layout effect: the new step must start transparent before its first paint.
  useLayoutEffect(() => {
    if (prevIndex.current === index) return;
    direction.current = index > prevIndex.current ? 1 : -1;
    prevIndex.current = index;
    progress.value = 0;
    progress.value = reduceMotion
      ? withTiming(1, { duration: DURATION.fade })
      : withSpring(1, SPRING.gentle);
  }, [index, progress, reduceMotion]);
  const dir = direction.current;
  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: reduceMotion
      ? []
      : [{ translateX: (1 - progress.value) * 28 * dir }],
  }));

  const skipped = useRef(new Set<OnboardingStepId>());
  const followFailures = useRef(0);
  const finishing = useRef(false);

  const goTo = useCallback(
    (step: OnboardingStepId, choices?: Partial<FirstRunChoices>) => {
      updateFirstRun({ step, choices });
    },
    [],
  );

  const finish = useCallback(
    (status: "done" | "skipped", opts?: { analytics?: boolean }) => {
      if (finishing.current) return;
      finishing.current = true;
      const cur = getFirstRun();
      const redditIn = !manager.reddit().account.isGuest;
      const aiLensAt = steps.indexOf("aiLens");
      const offlineAt = steps.indexOf("offline");
      const { sources, aiLens, scope, openAiLens, keepPack } = finishPlan({
        status,
        reentry: cur.reentry,
        sources: cur.choices.sources,
        redditSignedIn: redditIn,
        aiLens: cur.choices.aiLens,
        aiLensAnswered: aiLensAt >= 0 && index > aiLensAt,
        offlinePack: cur.choices.offlinePack,
        offlineAnswered: offlineAt >= 0 && index > offlineAt,
      });
      if (keepPack !== null) setPackPrefs({ keepPack });
      set({
        ...(scope ? { defaultScope: scope } : {}),
        ...(opts?.analytics !== undefined
          ? { shareUsageData: opts.analytics }
          : {}),
      });
      if (scope) setFeedScope(scope);
      updateFirstRun({
        choices: { sources, aiLens, analytics: opts?.analytics },
      });
      completeFirstRun(status);
      if (opts?.analytics) {
        // The settings effect would open the gate a render later; this one
        // consented event has to go now.
        setAnalyticsEnabled(true);
        track(
          "onboarding_completed",
          completionProps({
            sources,
            home: cur.choices.homeInstance ?? manager.defaultLemmy,
            redditSignedIn: redditIn,
            lemmySignedIn: manager
              .lemmyAdapters()
              .some((a) => !a.account.isGuest),
            picksCount: cur.choices.picks.length,
            aiLens,
            skippedSteps: skipped.current.size,
            startedAt: cur.startedAt,
            now: Date.now(),
          }),
        );
      }
      playHaptic("success");
      const leave = () => {
        navigation.reset({
          index: openAiLens ? 1 : 0,
          routes: openAiLens
            ? [{ name: "Feed" }, { name: "AiLens" }]
            : [{ name: "Feed" }],
        });
        const failed = followFailures.current;
        if (failed > 0)
          setTimeout(
            () =>
              showToast({
                message: `Couldn't follow ${failed} ${failed === 1 ? "community" : "communities"}`,
                tone: "warning",
              }),
            DURATION.dismiss + DURATION.fade,
          );
      };
      // A fresh flow that never confirmed a Lemmy home (Skip, Reddit only)
      // still lands on the recommended one, unless a Lemmy account already
      // decided it. Matters for reinstalls: their kept Keychain made
      // AccountManager migrate them to the legacy home.
      const needsHome =
        !cur.reentry &&
        !cur.choices.homeInstance &&
        manager.defaultLemmy !== RECOMMENDED_LEMMY_INSTANCE &&
        !manager.lemmyAdapters().some((a) => !a.account.isGuest);
      if (!needsHome) {
        leave();
        return;
      }
      void manager
        .setHomeInstance(RECOMMENDED_LEMMY_INSTANCE, {
          previous: previousHomePolicy(cur.reentry),
        })
        .catch(() => {})
        .finally(() => {
          // The old home's adapter may be gone: refocus the new one so the
          // focused instance never names a removed adapter.
          changeLemmyInstance(RECOMMENDED_LEMMY_INSTANCE);
          bumpAccountVersion();
          leave();
        });
    },
    [
      manager,
      navigation,
      set,
      setFeedScope,
      bumpAccountVersion,
      changeLemmyInstance,
      steps,
      index,
    ],
  );

  const next = useCallback(
    (choices?: Partial<FirstRunChoices>) => {
      const cur = getFirstRun();
      const merged = { ...cur.choices, ...choices };
      const after = stepAfter(stepId, merged, caps);
      if (after) updateFirstRun({ step: after, choices });
      else {
        if (choices) updateFirstRun({ choices });
        finish("done");
      }
    },
    [stepId, caps, finish],
  );

  const back = useCallback(() => {
    const prev = stepBefore(stepId, getFirstRun().choices, caps);
    if (prev) updateFirstRun({ step: prev });
  }, [stepId, caps]);

  const skipRest = useCallback(() => {
    for (const s of steps.slice(index)) skipped.current.add(s);
    finish("skipped");
  }, [steps, index, finish]);

  const stepProps: StepProps = {
    state,
    caps,
    next,
    goTo,
    finish,
    noteSkipped: (s) => skipped.current.add(s),
    noteFollowFailures: (n) => {
      followFailures.current = n;
    },
  };
  const Step = STEP_COMPONENTS[stepId];
  const isWelcome = stepId === "welcome";
  // `accounts` re-renders steps when a sign-in lands (they read the adapters).
  void accounts;

  return (
    <View
      style={[styles.fill, { backgroundColor: t.colors.bg }]}
      onAccessibilityEscape={back}
      testID="onboarding-screen"
    >
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top,
            minHeight: insets.top + t.headerHeight,
            paddingHorizontal: t.spacing.xs,
          },
        ]}
      >
        <View style={styles.side}>
          {!isWelcome ? (
            <IconButton
              icon="chevron-back"
              glyphSize={26}
              label="Back"
              onPress={back}
              testID="onboarding-back"
            />
          ) : null}
        </View>
        <View
          style={[styles.dots, { gap: t.spacing.xs + 2 }]}
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel="Setup progress"
          accessibilityValue={{
            min: 1,
            max: steps.length,
            now: index + 1,
            text: `Step ${index + 1} of ${steps.length}`,
          }}
          testID="onboarding-progress"
        >
          {steps.map((s, i) => (
            <View
              key={s}
              style={[
                styles.dot,
                {
                  backgroundColor:
                    i <= index ? t.colors.accentActive : t.colors.border,
                  width: i === index ? 18 : 7,
                },
              ]}
            />
          ))}
        </View>
        <View style={[styles.side, styles.sideRight]}>
          {!isWelcome ? (
            <Button
              title="Skip"
              variant="ghost"
              size="sm"
              accessibilityLabel="Skip the rest of setup"
              onPress={skipRest}
              testID="onboarding-header-skip"
            />
          ) : null}
        </View>
      </View>
      <Animated.View key={stepId} style={[styles.fill, animatedStyle]}>
        <StepProgressContext.Provider value={{ index, total: steps.length }}>
          <Step {...stepProps} />
        </StepProgressContext.Provider>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center" },
  side: { width: 88, flexDirection: "row", alignItems: "center" },
  sideRight: { justifyContent: "flex-end" },
  dots: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
  },
  dot: { height: 7, borderRadius: radius.pill },
});
