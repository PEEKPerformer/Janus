import React, { useEffect, useRef, useState } from "react";
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { radius, singleLineInputType, spacing, useTheme } from "../theme";
import { ScreenHeader } from "../components/ScreenHeader";
import { ListGroup } from "../components/ListGroup";
import { ListRow } from "../components/ListRow";
import {
  SettingsHighlightProvider,
  useSettingsReveal,
} from "../components/settingsHighlight";
import { Banner } from "../components/Banner";
import { Button } from "../components/Button";
import {
  ActionRow,
  NavRow,
  PickerRow,
  SegmentedRow,
  ToggleRow,
} from "../components/SettingRows";
import { AutoMuteConfirmSheet } from "../components/AutoMuteConfirmSheet";
import { AiLensStatsCard } from "../components/AiLensStatsCard";
import { showToast } from "../components/Toast";
import { useAutoMuteSnapshot } from "../aiAutoMute";
import { announce, useAnnounce } from "../a11y";
import { progressBarA11y, useProgressAnnouncements } from "../progressA11y";
import { openExternal } from "../links";
import { getHfToken, setHfToken, clearHfToken } from "../../app/pangramToken";
import {
  fetchRepoInfo,
  HubError,
  PANGRAM_LICENSE,
  PANGRAM_REPO,
  PANGRAM_REPO_URL,
  validateToken,
  type HubFetch,
} from "../../app/pangramHub";
import {
  AI_AUTO_MODES,
  AI_TREATMENTS,
  AUTO_CAP_OPTIONS,
  SCAN_CAP_OPTIONS,
  chooseAiLensPolicy,
  getAiLensPolicy,
  setAutoMuteEnabled,
  type AiAutoMode,
  type AiLensPolicy,
  type AiLevelKey,
  type AiTreatment,
} from "../../app/aiLensPolicy";
import { aiLensFastPath, pauseLabel } from "../../app/aiLensConditions";
import { todayStats } from "../../app/aiLensStats";
import {
  getPangramState,
  hasPangramModel,
  installPangram,
  recoverPangramState,
  subscribePangram,
  uninstallPangram,
  type PangramState,
} from "../../app/pangramModel";
import { createPangramFs } from "../../app/pangramFs";
import { loadGraphAsset } from "../../app/pangramGraphAsset";
import { COREML_MANIFEST, importCoreMlModel } from "../../app/coremlAssets";
import { buildCoreMlPackage } from "../../app/coremlBuild";
import {
  coreMlAvailable,
  resetCoreMlFence,
  unloadCoreMlEngine,
} from "../../app/coremlEngine";
import {
  engineAvailable,
  engineBackend,
  unloadPangramEngine,
} from "../../app/pangramEngine";
import { resetAiLensService, retryNeuralEngine } from "../../app/aiLensService";
import { aiQueue } from "../../app/aiLensQueue";
import { benchSummary, lastBench, runAiBench } from "../../app/aiLensBench";
import {
  clearApprovalReminder,
  markAwaitingApproval,
} from "../../app/aiLensReminder";
import { useReadableInsets } from "../layout";

type Props = NativeStackScreenProps<RootStackParamList, "AiLens">;

const hubFetch: HubFetch = (url, init) => fetch(url, init);

const TREATMENT_LABELS: Record<AiTreatment, string> = {
  none: "Off",
  label: "Label",
  dim: "Dim",
  collapse: "Fold",
  hide: "Hide",
};

const TREATMENT_HINTS: Record<AiTreatment, string> = {
  none: "No marker at all",
  label: "A quiet chip next to the comment",
  dim: "Chip, and the text fades",
  collapse: "Folds into a stub — tap to show",
  hide: "A hairline stub — still one tap away",
};

const AUTO_LABELS: Record<AiAutoMode, string> = {
  off: "Off",
  posts: "Post",
  threads: "Thread",
  ahead: "Everywhere",
};

/**
 * The persistent fair-warning line under the auto-mute toggle (exported for
 * tests): what it does, that it's Janus-only, that detectors err, and where
 * to undo.
 */
export function autoMuteFooter(
  enabled: boolean,
  strikes: number,
  autoOff: boolean,
): string {
  const rule = `${strikes} separate posts or comments read fully AI-generated (90%+ confidence, about 90+ words each)`;
  const base = enabled
    ? `On. Janus mutes someone on this device after ${rule}. It never blocks anyone on Reddit or Lemmy. Detectors can be wrong — every auto-mute has Undo and is listed below with its evidence.`
    : `Off. When on, Janus mutes someone on this device — never on Reddit or Lemmy — after ${rule}. You'll see exactly what it does before it starts.`;
  return enabled && autoOff
    ? `${base} Automatic checks are off, so only posts you check by hand can count.`
    : base;
}

/** What each automatic mode covers — engine-aware, because the Neural
 * Engine judges whole threads where the CPU engines take a capped slice. */
export function autoDescription(mode: AiAutoMode, fast: boolean): string {
  switch (mode) {
    case "off":
      return 'Nothing automatic — judge only when you tap "AI?" or run a scan.';
    case "posts":
      return "Judges a post's body when you open its thread.";
    case "threads":
      return fast
        ? "Judges the post and every comment when you open a thread — what's on screen first."
        : "Judges the post and its top comments when you open a thread.";
    case "ahead":
      return fast
        ? "Judges everything you could see, in the background: every post as the feed loads, every comment of a thread you open, and the comments of threads you're likely to open next. Pauses in Low Power Mode, when the phone runs hot, and while Janus is in the background."
        : "Labels the feed itself: posts (and busy threads' top comments) are judged as you browse, so chips appear BEFORE you tap. Paced gently on this engine.";
  }
}

const LEVELS: [string, AiLevelKey][] = [
  ["Fully AI-generated", "full"],
  ["Moderately AI-assisted", "moderate"],
  ["Lightly AI-assisted", "light"],
];

/** What Settings search can point at under Advanced. */
export const ADVANCED_ROWS: readonly string[] = [
  "What a Verdict Does",
  "Flag humans too",
  "Working indicator",
  "Scan Depth",
];

/** "Neural Engine" | "XNNPACK" | … — or a promise of one before first use. */
function engineLabel(backend: string | null): string {
  return backend ?? "Loads on first check";
}

const ms = (n: number) =>
  n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`;

/**
 * AI Lens setup — on-device AI-writing detection via Open Pangram.
 *
 * The checkpoint is gated and non-commercial, so the flow is honest about
 * whose model this is and who downloads it: the user accepts the license on
 * huggingface.co with their own account, pastes a read token, and the 1.4 GB
 * checkpoint lands on their device straight from the Hub. After that,
 * everything — tokenizing, inference, verdicts — happens locally; no text
 * ever leaves the phone, and it works offline (plane-mode friendly).
 */
export function AiLensScreen({ navigation, route }: Props) {
  const highlight = route?.params?.highlight;
  const scrollRef = useRef<ScrollView>(null);
  const contentRef = useRef<View>(null);
  const reveal = useSettingsReveal(highlight, contentRef, (y, animated) =>
    scrollRef.current?.scrollTo({ y, animated }),
  );
  return (
    <SettingsHighlightProvider value={reveal}>
      <AiLensSetup
        navigation={navigation}
        highlight={highlight}
        scrollRef={scrollRef}
        contentRef={contentRef}
      />
    </SettingsHighlightProvider>
  );
}

function AiLensSetup({
  navigation,
  highlight,
  scrollRef,
  contentRef,
}: Pick<Props, "navigation"> & {
  highlight: string | undefined;
  scrollRef: React.RefObject<ScrollView | null>;
  contentRef: React.RefObject<View | null>;
}) {
  const readable = useReadableInsets();
  const t = useTheme();
  const [state, setState] = useState<PangramState>(() => getPangramState());
  const [tokenSaved, setTokenSaved] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const [username, setUsername] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{
    note: string;
    frac: number;
  } | null>(null);
  const [accessNote, setAccessNote] = useState<string | null>(null);
  const [policy, setPolicyState] = useState<AiLensPolicy>(() =>
    getAiLensPolicy(),
  );
  const [bench, setBench] = useState(() => lastBench());
  // Live status: re-render as the queue works (coalesced events), so the
  // card's "Judging 12…" / judged-today / speed stay current.
  const [, setQueueTick] = useState(0);
  useEffect(() => aiQueue.subscribe(() => setQueueTick((n) => n + 1)), []);
  const choose = (patch: Partial<AiLensPolicy>) =>
    setPolicyState(chooseAiLensPolicy(patch));
  const [benchRunning, setBenchRunning] = useState(false);
  const [aneRetrying, setAneRetrying] = useState(false);
  // Open when a search hit is in there: a folded row can't be shown.
  const [advanced, setAdvanced] = useState(
    () => !!highlight && ADVANCED_ROWS.includes(highlight),
  );
  const [confirmAutoMute, setConfirmAutoMute] = useState(false);
  const autoMute = useAutoMuteSnapshot();
  const openAutoMuteReview = () =>
    navigation.push("SettingsPage", { page: "aiAutoMute" });
  const toggleAutoMute = (on: boolean) => {
    // Turning it ON always goes through the fair-warning sheet.
    if (on) {
      setConfirmAutoMute(true);
      return;
    }
    setPolicyState(setAutoMuteEnabled(false));
    showToast({
      message:
        "Auto-mute off — people it already muted stay muted until you unmute them",
      action: { label: "Review", onPress: openAutoMuteReview },
    });
  };
  const confirmAutoMuteOn = () => {
    setPolicyState(setAutoMuteEnabled(true));
    setConfirmAutoMute(false);
    announce(
      "Auto-mute is on. AI Lens will mute repeat AI posters in Janus only.",
    );
  };
  const retryAne = async () => {
    if (aneRetrying) return;
    setAneRetrying(true);
    try {
      const backend = await retryNeuralEngine();
      setBench(null); // stale — it was timed on the old backend
      Alert.alert(
        backend === "Neural Engine"
          ? "Back on the Neural Engine"
          : "Still on " + (backend ?? "the fallback engine"),
        backend === "Neural Engine"
          ? "The Core ML model compiled — checks are now ~10× faster."
          : "The Neural Engine compile didn't take on this device. The app stays on the fast CPU engine; re-downloading the model is the deeper reset.",
      );
    } catch (e) {
      Alert.alert("Retry failed", e instanceof Error ? e.message : String(e));
    } finally {
      setAneRetrying(false);
    }
  };
  const runBench = async () => {
    if (benchRunning) return;
    setBenchRunning(true);
    try {
      setBench(await runAiBench((text) => aiQueue.run(text, 0)));
    } catch (e) {
      Alert.alert(
        "Speed test failed",
        e instanceof Error ? e.message : String(e),
      );
    } finally {
      setBenchRunning(false);
    }
  };

  useEffect(() => subscribePangram(setState), []);
  useEffect(() => {
    // Heal a stale "downloading"/"preparing" left by a mid-install app kill,
    // so the screen never mounts permanently disabled.
    setState(recoverPangramState());
    void getHfToken().then((tok) => setTokenSaved(!!tok));
  }, []);

  const saveToken = async () => {
    const token = tokenInput.trim();
    if (!token) return;
    setBusy(true);
    try {
      const who = await validateToken(token, hubFetch);
      if (!who.ok) {
        Alert.alert(
          "Token rejected",
          "Hugging Face didn't accept that token. It needs to be a read token from huggingface.co/settings/tokens.",
        );
        return;
      }
      await setHfToken(token);
      setTokenSaved(true);
      setTokenInput("");
      setUsername(who.username ?? null);
    } catch {
      Alert.alert(
        "Couldn't reach Hugging Face",
        "Check your connection and retry.",
      );
    } finally {
      setBusy(false);
    }
  };

  const startDownload = async () => {
    const token = await getHfToken();
    if (!token) return;
    setBusy(true);
    setProgress({ note: "Starting…", frac: 0 });
    const fs = createPangramFs();
    try {
      // The transfer itself rides an OS background session (survives lock),
      // but the verify + rehydrate steps are JS work — keep the screen on
      // so the whole install lands in one visible pass.
      await activateKeepAwakeAsync("janus-ailens");
    } catch {
      /* best-effort */
    }
    const coreml = COREML_MANIFEST; // capture for closure narrowing
    try {
      await installPangram({
        token,
        fs,
        fetchImpl: hubFetch,
        loadGraph: () => loadGraphAsset(fs),
        buildCoreMl: coreml
          ? async (index, onProgress) => {
              await buildCoreMlPackage(
                fs,
                coreml,
                index,
                (dest) => importCoreMlModel(fs, dest),
                onProgress,
              );
              resetCoreMlFence(); // fresh weights — fresh chance at the ANE
              return coreml.weightBinSize;
            }
          : undefined,
        onProgress: (note, frac) => setProgress({ note, frac }),
      });
      announce("AI Lens model installed");
    } catch (e) {
      if (e instanceof HubError && e.gate === "gate-not-accepted")
        markAwaitingApproval();
      Alert.alert(
        e instanceof HubError ? "Access needed" : "Install failed",
        e instanceof Error ? e.message : String(e),
      );
    } finally {
      try {
        void deactivateKeepAwake("janus-ailens");
      } catch {
        /* best-effort */
      }
      setBusy(false);
      setProgress(null);
    }
  };

  // Low-stakes approval poll: the gate is approved by hand on Pangram's
  // side (days, sometimes weeks), so this answers "am I in yet?" inline
  // without the ceremony of a failed download.
  const checkAccess = async () => {
    const token = await getHfToken();
    if (!token) return;
    setBusy(true);
    setAccessNote("Checking…");
    try {
      await fetchRepoInfo(token, hubFetch);
      clearApprovalReminder();
      setAccessNote("Access granted — you're approved. Download below.");
    } catch (e) {
      if (e instanceof HubError && e.gate === "gate-not-accepted") {
        markAwaitingApproval();
        setAccessNote(
          "Still pending. Pangram reviews requests manually — this can take days, sometimes weeks. Your token is saved — Janus will keep checking and flag you in the feed when access opens.",
        );
      } else if (e instanceof HubError) setAccessNote(e.message);
      else setAccessNote("Couldn't reach Hugging Face — try again later.");
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = () => {
    Alert.alert("Delete model", "Remove the AI Lens engine from this device?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void (async () => {
            await unloadPangramEngine();
            unloadCoreMlEngine();
            await uninstallPangram(createPangramFs());
            resetAiLensService();
          })();
        },
      },
    ]);
  };

  const installed = hasPangramModel(state);
  const working =
    busy || state.phase === "downloading" || state.phase === "preparing";

  // VoiceOver (A20, A2): the install is minutes long — speak its start,
  // each quarter and (in startDownload) its completion; failures alert.
  // Status lines that appear in place are announced too.
  useProgressAnnouncements(
    "Model install",
    working && progress ? progress.frac : null,
  );
  useAnnounce(state.phase === "error" ? state.error : null);
  useAnnounce(accessNote);

  const step = (n: string, title: string, body: React.ReactNode) => (
    <View style={[styles.step, { borderBottomColor: t.colors.border }]}>
      <View
        style={[styles.stepBadge, { backgroundColor: t.colors.bgElevated }]}
      >
        <Text style={[t.type.label, { color: t.colors.accentText }]}>{n}</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[t.type.headline, { color: t.colors.text }]}>{title}</Text>
        {body}
      </View>
    </View>
  );

  // --- Installed: status card ----------------------------------------------
  const renderStatus = () => {
    const backend = engineBackend();
    const fast = aiLensFastPath(backend);
    const stats = todayStats();
    const q = aiQueue.status();
    const inFlight = q.pending + (q.running ? 1 : 0);
    const queueText = q.paused
      ? pauseLabel(q.paused)
      : inFlight > 0
        ? `Judging ${inFlight}…`
        : "Idle";
    // Real use beats a one-off test: today's mean forward pass, else the
    // last speed test's comment-sized check.
    const speed =
      stats.windows > 0
        ? `${ms(stats.meanWindowMs)} per check`
        : bench
          ? `${ms(bench.shortMs)} per check`
          : "Not measured";
    const mb = Math.round(
      ((state.dataBytes ?? state.weightsBytes ?? 0) +
        (state.coremlBytes ?? 0)) /
        1e6,
    );
    const coreml = COREML_MANIFEST;
    const needsAneBuild =
      !!coreml &&
      coreMlAvailable() &&
      state.coremlBytes !== coreml.weightBinSize;
    const aneFellBack =
      !!coreml &&
      coreMlAvailable() &&
      state.coremlBytes === coreml.weightBinSize &&
      !!backend &&
      backend !== "Neural Engine";
    return (
      <>
        <ListGroup
          first
          header="Status"
          testID="ai-lens-status"
          footer={
            fast
              ? "On the Neural Engine a check costs about as much as a screen refresh — fast and efficient enough to judge everything you scroll past."
              : undefined
          }
        >
          <ListRow
            icon="checkmark-circle"
            iconTint={t.colors.success}
            title={
              engineAvailable()
                ? "Ready"
                : "Ready — engine missing in this build"
            }
            subtitle={`${state.numLabels} levels · rev ${state.sha?.slice(0, 7)} · ${mb} MB on disk`}
            titleLines={2}
          />
          <ListRow
            icon="hardware-chip-outline"
            title="Engine"
            value={engineLabel(backend)}
          />
          <ActionRow
            icon="speedometer-outline"
            title="Speed"
            subtitle={
              benchRunning
                ? "Timing two checks…"
                : bench
                  ? `Speed test: ${benchSummary(bench)}`
                  : "Tap to run a speed test"
            }
            value={benchRunning ? undefined : speed}
            loading={benchRunning}
            onPress={() => void runBench()}
            accessibilityLabel={`Speed, ${speed}. Run an AI Lens speed test`}
          />
          <ListRow
            icon="checkmark-done-outline"
            title="Judged today"
            value={String(stats.judged)}
          />
          <ListRow
            icon={q.paused ? "pause-circle-outline" : "pulse-outline"}
            title="Queue"
            value={queueText}
            testID="ai-lens-queue"
          />
        </ListGroup>
        {needsAneBuild ? (
          <Banner
            tone="info"
            icon="hardware-chip-outline"
            message="This build added a Neural Engine model (~10× faster). Re-download the model to build it — your token is saved."
          />
        ) : null}
        {aneFellBack ? (
          <Banner
            tone="warning"
            icon="hardware-chip-outline"
            title="Running on the CPU"
            message="The Neural Engine model is built, but its compile failed enough times that auto-retry gave up. Force another attempt (no re-download); if it keeps failing, the model genuinely won't compile on this device."
            primaryAction={{
              label: aneRetrying ? "Recompiling…" : "Retry on Neural Engine",
              onPress: () => void retryAne(),
            }}
          />
        ) : null}
      </>
    );
  };

  // --- Installed: the main control + advanced --------------------------------
  const renderControls = () => {
    const fast = aiLensFastPath();
    return (
      <>
        <ListGroup
          header="Automatic Checks"
          footer={autoDescription(policy.auto, fast)}
        >
          <SegmentedRow
            label="Check automatically"
            value={policy.auto}
            options={AI_AUTO_MODES.map((m) => ({
              id: m,
              label: AUTO_LABELS[m],
            }))}
            onChange={(m) => choose({ auto: m })}
          />
        </ListGroup>

        <ListGroup
          header="Auto-Mute"
          footer={autoMuteFooter(
            policy.autoMute.enabled,
            policy.autoMute.strikes,
            policy.auto === "off",
          )}
        >
          <ToggleRow
            icon="volume-mute-outline"
            label="Auto-mute repeat AI posters"
            value={policy.autoMute.enabled}
            onChange={toggleAutoMute}
            testID="toggle-ai-automute"
          />
          {policy.autoMute.enabled ||
          autoMute.muted.length ||
          autoMute.suggested.length ||
          autoMute.allow.length ? (
            <NavRow
              icon="list-outline"
              title="Auto-muted by AI Lens"
              value={
                autoMute.muted.length + autoMute.suggested.length
                  ? String(autoMute.muted.length + autoMute.suggested.length)
                  : undefined
              }
              onPress={openAutoMuteReview}
              testID="ai-automute-review"
            />
          ) : null}
        </ListGroup>
        <AutoMuteConfirmSheet
          visible={confirmAutoMute}
          strikes={policy.autoMute.strikes}
          onConfirm={confirmAutoMuteOn}
          onClose={() => setConfirmAutoMute(false)}
        />

        <ListGroup>
          <ListRow
            icon="options-outline"
            title="Advanced"
            subtitle="What a verdict does, markers, scan depth"
            expanded={advanced}
            accessory={
              <Ionicons
                name={advanced ? "chevron-up" : "chevron-down"}
                size={t.iconSize.sm}
                color={t.colors.textTertiary}
              />
            }
            onPress={() => setAdvanced((v) => !v)}
            testID="ai-lens-advanced"
          />
        </ListGroup>

        {advanced ? (
          <>
            <ListGroup
              header="What a Verdict Does"
              footer="The detector only labels — you decide what each level does to a comment. Folded or hidden comments stay one tap from visible, and uncertain verdicts never escalate past a label."
            >
              {LEVELS.map(([title, key]) => (
                <PickerRow
                  key={key}
                  label={title}
                  value={policy[key]}
                  options={AI_TREATMENTS.map((tr: AiTreatment) => ({
                    id: tr,
                    label: TREATMENT_LABELS[tr],
                    subtitle: TREATMENT_HINTS[tr],
                  }))}
                  onChange={(tr) =>
                    choose({ [key]: tr } as Partial<AiLensPolicy>)
                  }
                  sheetTitle={title}
                />
              ))}
            </ListGroup>

            <ListGroup header="Markers">
              <ToggleRow
                label="Flag humans too"
                hint="Judged-human content gets a quiet green check, so an unmarked card means “not judged yet”, never “secretly fine”."
                value={policy.showHuman}
                onChange={(v) => choose({ showHuman: v })}
              />
              <ToggleRow
                label="Working indicator"
                hint="Feed cards show “judging” while their check is queued — so you can tell AI Lens is on the job."
                value={policy.showActivity}
                onChange={(v) => choose({ showActivity: v })}
              />
            </ListGroup>

            {!fast ? (
              <ListGroup
                header="Scan Depth"
                footer="How many comments one pass judges on this engine. On the Neural Engine every comment is judged."
              >
                <PickerRow
                  label="Scan pill (per tap)"
                  value={String(policy.scanCap)}
                  options={SCAN_CAP_OPTIONS.map((n) => ({
                    id: String(n),
                    label: `${n} comments`,
                  }))}
                  onChange={(v) => choose({ scanCap: Number(v) })}
                />
                <PickerRow
                  label="Automatic (per visit)"
                  value={String(policy.autoCap)}
                  options={AUTO_CAP_OPTIONS.map((n) => ({
                    id: String(n),
                    label: `${n} comments`,
                  }))}
                  onChange={(v) => choose({ autoCap: Number(v) })}
                />
              </ListGroup>
            ) : null}
          </>
        ) : null}
      </>
    );
  };

  // --- Installed: model housekeeping -----------------------------------------
  const renderModelGroup = () => (
    <ListGroup header="Model">
      <ActionRow
        icon="trash-outline"
        title="Delete model from device"
        destructive
        onPress={confirmDelete}
        accessibilityLabel="Delete the model"
      />
      {tokenSaved ? (
        <ActionRow
          icon="key-outline"
          title="Forget Hugging Face token"
          subtitle="No longer needed once the model is installed"
          onPress={() => {
            void (async () => {
              await clearHfToken();
              setTokenSaved(false);
              setUsername(null);
            })();
          }}
          accessibilityLabel="Forget the Hugging Face token"
        />
      ) : null}
    </ListGroup>
  );

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <ScreenHeader
        title="AI Lens"
        back={() => navigation.goBack()}
        testID="ai-lens-header"
      />

      <ScrollView
        ref={scrollRef}
        innerViewRef={contentRef as React.RefObject<View>}
        contentContainerStyle={{ ...readable, paddingBottom: 48 }}
      >
        {state.phase !== "ready" ? (
          <Banner
            tone="info"
            icon="scan-outline"
            messageLines={0}
            message={
              'Ask "was this written by AI?" about any post or comment — judged entirely on this device by Open Pangram (EditLens, roberta-large). Nothing you check ever leaves your phone, and it works offline. English text only; verdicts are probabilistic, not proof.'
            }
          />
        ) : null}

        {state.phase === "ready" ? renderStatus() : null}
        {state.phase === "ready" ? (
          <AiLensStatsCard
            autoMuted={autoMute.muted.length}
            onOpenAutoMutes={openAutoMuteReview}
          />
        ) : null}
        {state.phase === "downloaded" ? (
          <Banner
            tone="info"
            icon="cube-outline"
            message="Checkpoint downloaded and verified, but this build doesn't bundle the inference graph yet — a future build will finish setup without re-downloading."
          />
        ) : null}
        {state.phase === "error" && state.error ? (
          <Banner tone="warning" message={state.error} />
        ) : null}

        {installed ? renderControls() : null}

        {!installed ? (
          <>
            {step(
              "1",
              "Accept the license on Hugging Face",
              <>
                <Text
                  style={[
                    t.type.small,
                    { color: t.colors.textTertiary, marginTop: spacing.xxs },
                  ]}
                >
                  {PANGRAM_REPO} is gated: sign in with your own HF account and
                  agree to the {PANGRAM_LICENSE} terms. Heads up — Pangram
                  approves requests by hand, and it can take days, sometimes
                  weeks. Save your token below now; everything here will be
                  waiting when access opens.
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                  <Button
                    title="Open model page"
                    icon="open-outline"
                    variant="secondary"
                    size="sm"
                    onPress={() => void openExternal(PANGRAM_REPO_URL)}
                    accessibilityLabel="Open the model page"
                    style={styles.inlineBtn}
                  />
                  {tokenSaved ? (
                    <Button
                      title="Check approval status"
                      icon="refresh-outline"
                      variant="secondary"
                      size="sm"
                      onPress={() => void checkAccess()}
                      disabled={working}
                      accessibilityLabel="Check whether your access request was approved"
                      style={styles.inlineBtn}
                    />
                  ) : null}
                </View>
                {accessNote ? (
                  <Text
                    style={[
                      t.type.small,
                      {
                        color: accessNote.startsWith("Access granted")
                          ? t.colors.accentText
                          : t.colors.textSecondary,
                        marginTop: spacing.sm,
                      },
                    ]}
                  >
                    {accessNote}
                  </Text>
                ) : null}
              </>,
            )}
            {step(
              "2",
              tokenSaved
                ? `Token saved${username ? ` (${username})` : ""}`
                : "Paste a read token",
              <>
                <Text
                  style={[
                    t.type.small,
                    { color: t.colors.textTertiary, marginTop: spacing.xxs },
                  ]}
                >
                  From huggingface.co → Settings → Access Tokens. Stored in the
                  keychain, used only to download this model.
                </Text>
                <View style={styles.tokenRow}>
                  <TextInput
                    value={tokenInput}
                    onChangeText={setTokenInput}
                    placeholder={tokenSaved ? "Replace token…" : "hf_…"}
                    placeholderTextColor={t.colors.textTertiary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    secureTextEntry
                    accessibilityLabel="Hugging Face read token"
                    style={[
                      singleLineInputType(t.type.body),
                      styles.tokenInput,
                      {
                        color: t.colors.text,
                        borderColor: t.colors.border,
                        backgroundColor: t.colors.bgElevated,
                      },
                    ]}
                  />
                  <Button
                    title="Save"
                    size="sm"
                    onPress={() => void saveToken()}
                    disabled={working || !tokenInput.trim()}
                    loading={busy && !!tokenInput.trim()}
                    accessibilityLabel="Save token"
                    style={{ marginLeft: spacing.sm }}
                  />
                </View>
              </>,
            )}
            {step(
              "3",
              "Download the model",
              <Text
                style={[
                  t.type.small,
                  { color: t.colors.textTertiary, marginTop: spacing.xxs },
                ]}
              >
                ~1.4 GB download, straight from the Hub — Wi-Fi strongly
                recommended. The transfer rides an iOS background session, and
                the screen stays awake while Janus builds its int8 engine and
                deletes the download. Briefly needs ~2 GB free; settles at ~510
                MB.
              </Text>,
            )}

            {working && progress ? (
              <View style={{ paddingHorizontal: spacing.lg, marginTop: 14 }}>
                <View
                  {...progressBarA11y(
                    "Model install progress",
                    progress.frac,
                    progress.note,
                  )}
                  style={[
                    styles.progressTrack,
                    { backgroundColor: t.colors.border },
                  ]}
                >
                  <View
                    style={[
                      styles.progressFill,
                      {
                        backgroundColor: t.colors.accent,
                        width: `${Math.round(progress.frac * 100)}%`,
                      },
                    ]}
                  />
                </View>
                <Text
                  style={[
                    t.type.small,
                    { color: t.colors.textTertiary, marginTop: 6 },
                  ]}
                  numberOfLines={1}
                  // Read as the bar's value; don't stop on it twice.
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                >
                  {progress.note}
                </Text>
              </View>
            ) : null}

            <Button
              title={working ? "Installing…" : "Download model (1.4 GB)"}
              icon="cloud-download-outline"
              onPress={() => void startDownload()}
              disabled={working || !tokenSaved}
              loading={working}
              fullWidth
              accessibilityLabel={
                working ? "Installing model" : "Download and install the model"
              }
              style={styles.bigBtn}
            />
          </>
        ) : (
          renderModelGroup()
        )}

        <View style={{ margin: spacing.lg, marginTop: 20 }}>
          <Text style={[t.type.small, { color: t.colors.textTertiary }]}>
            Detection is Open Pangram — research by Pangram Labs (the EditLens
            paper, ICLR 2026), released under {PANGRAM_LICENSE} for personal,
            non-commercial use. Janus adapts the model on your device (int8
            quantization and float16 conversion for the Neural Engine); the
            weights themselves come only from Pangram, via your own download. AI
            detectors make mistakes; treat a verdict as a signal, never as an
            accusation.
          </Text>
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              marginTop: spacing.sm,
            }}
          >
            {(
              [
                ["Pangram Labs", "https://www.pangram.com"],
                ["EditLens paper", "https://arxiv.org/abs/2510.03154"],
                ["Model weights", PANGRAM_REPO_URL],
                [
                  "CC BY-NC-SA 4.0",
                  "https://creativecommons.org/licenses/by-nc-sa/4.0/",
                ],
              ] as [string, string][]
            ).map(([label, url]) => (
              <Pressable
                key={label}
                onPress={() => void openExternal(url)}
                accessibilityRole="link"
                accessibilityLabel={label}
                hitSlop={6}
                style={{ marginRight: 14, marginTop: spacing.xxs }}
              >
                <Text style={[t.type.small, { color: t.colors.accentText }]}>
                  {label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  step: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  stepBadge: {
    width: 24,
    height: 24,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    marginRight: spacing.md,
    marginTop: 1,
  },
  inlineBtn: { marginTop: spacing.sm, marginRight: spacing.sm },
  tokenRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: spacing.sm,
  },
  tokenInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 10,
    paddingVertical: spacing.sm,
  },
  bigBtn: { marginHorizontal: spacing.lg, marginTop: spacing.lg },
  progressTrack: { height: 4, borderRadius: radius.pill, overflow: "hidden" },
  progressFill: { height: 4, borderRadius: radius.pill },
});
