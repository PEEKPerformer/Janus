import React, { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";

import { singleLineInputType, useTheme } from "../../../theme";
import { useAdapters } from "../../../AdapterContext";
import { useOffline } from "../../../hooks";
import { useSearchField } from "../../../useSearchField";
import { JText } from "../../../components/JText";
import { Icon } from "../../../components/Icon";
import { useAnnounce } from "../../../a11y";
import { Button } from "../../../components/Button";
import { Banner } from "../../../components/Banner";
import { ListGroup } from "../../../components/ListGroup";
import { ListRow } from "../../../components/ListRow";
import { playHaptic } from "../../../haptics";
import { openExternal } from "../../../links";
import {
  isValidHost,
  probeLemmyInstance,
  validateLemmyInstance,
  type InstanceCheck,
} from "../../../../app/AccountManager";
import { normalizeInstance } from "../../../../sources/lemmy/LemmyInstance";
import {
  compactCount,
  directoryEntry,
  directorySections,
  searchDirectory,
  spokenCount,
} from "../../../../sources/lemmy/instanceDirectory";
import { initialHomeSelection, previousHomePolicy } from "../onboardingLogic";
import { StepScaffold } from "../StepScaffold";
import { useInstanceStats } from "../useInstanceStats";
import type { StepProps } from "../types";

type CustomCheck =
  | { state: "idle" }
  | { state: "checking"; host: string }
  | { state: "done"; host: string; result: InstanceCheck };

/**
 * Step 4 (Lemmy chosen): pick a home instance. The curated directory with
 * live monthly-active counts (bundled snapshot until they load), a search
 * that also accepts any address ("Use ‹host›", validated live), then
 * Continue as a guest, sign in, or create an account on the instance.
 * Continuing validates, persists the home (AccountManager.setHomeInstance)
 * and focuses it; offline doesn't block a curated pick.
 */
export function LemmyHomeStep({ state, next }: StepProps) {
  const t = useTheme();
  const {
    manager,
    accounts,
    requestLogin,
    changeLemmyInstance,
    bumpAccountVersion,
  } = useAdapters();
  const offline = useOffline();

  const lemmyAccounts = accounts.filter((a) => a.source === "lemmy");
  const [selected, setSelected] = useState(() =>
    initialHomeSelection({
      chosen: state.choices.homeInstance,
      signedInLemmy: lemmyAccounts[0]?.instance,
      reentry: state.reentry,
      currentHome: manager.defaultLemmy,
    }),
  );
  // Uncontrolled (useSearchField): a controlled `value` lost the tail of a
  // fast typing burst on iOS ("lemmy." of "lemmy.world"). `query` is the
  // settled text.
  const search = useSearchField();
  const query = search.query;
  const [busy, setBusy] = useState<"continue" | "signin" | null>(null);
  const [error, setError] = useState<string | undefined>();
  // iOS ignores the live region below; speak the error (A2).
  useAnnounce(error);
  const [warning, setWarning] = useState<string | undefined>();

  // ── Search: directory filter + a live-checked custom address ─────────────
  const filtered = useMemo(() => searchDirectory(query), [query]);
  const sections = useMemo(() => directorySections(filtered), [filtered]);
  const typed = normalizeInstance(query);
  const customHost =
    typed && isValidHost(typed) && !directoryEntry(typed) ? typed : null;
  const [custom, setCustom] = useState<CustomCheck>({ state: "idle" });
  useEffect(() => {
    if (!customHost) {
      setCustom({ state: "idle" });
      return;
    }
    const ctrl = new AbortController();
    setCustom({ state: "checking", host: customHost });
    const id = setTimeout(() => {
      void validateLemmyInstance(
        customHost,
        undefined,
        10000,
        ctrl.signal,
      ).then((result) => {
        if (!ctrl.signal.aborted)
          setCustom({ state: "done", host: customHost, result });
      });
    }, 400);
    return () => {
      clearTimeout(id);
      ctrl.abort();
    };
  }, [customHost]);

  // Live MAU for the rows on screen (cached 24 h; snapshot until then).
  const liveMau = useInstanceStats(
    filtered.map((e) => e.host),
    { enabled: !offline },
  );

  // ── Sign-in: your account's server becomes your home ─────────────────────
  const knownAccounts = useRef(new Set(lemmyAccounts.map((a) => a.id)));
  const signedInHere = lemmyAccounts.find(
    (a) => a.instance.toLowerCase() === selected,
  );
  useEffect(() => {
    const fresh = lemmyAccounts.find((a) => !knownAccounts.current.has(a.id));
    if (!fresh) return;
    knownAccounts.current.add(fresh.id);
    const host = fresh.instance.toLowerCase();
    playHaptic("success");
    setSelected(host);
    setError(undefined);
    void manager
      .setHomeInstance(host, { previous: previousHomePolicy(state.reentry) })
      .then(() => {
        // The previous home's adapter may be gone; never leave the focus on it.
        changeLemmyInstance(host);
        bumpAccountVersion();
      })
      .catch(() => {});
  }, [
    lemmyAccounts,
    manager,
    bumpAccountVersion,
    changeLemmyInstance,
    state.reentry,
  ]);

  const select = (host: string) => {
    playHaptic("selection");
    setSelected(host);
    setError(undefined);
    setWarning(undefined);
  };

  /** Validate (light for curated hosts), persist and focus `host`. */
  const commitHome = async (host: string): Promise<boolean> => {
    setError(undefined);
    const curated = !!directoryEntry(host);
    let unreachable = offline;
    let busy = false;
    if (!offline) {
      if (curated) {
        const probe = await probeLemmyInstance(host);
        if (!probe.ok) {
          // "network" covers a timeout AND a busy/shielded server (5xx, 429,
          // a CDN's 403): a curated home is known-good, so continue.
          if (probe.reason === "network") unreachable = busy = true;
          else {
            setError(probe.error);
            return false;
          }
        }
      } else {
        const known =
          custom.state === "done" && custom.host === host
            ? custom.result
            : await validateLemmyInstance(host);
        if (!known.ok) {
          setError(known.error);
          return false;
        }
      }
    }
    if (unreachable && !curated) {
      setError(`Connect to the internet to check ${host}.`);
      return false;
    }
    try {
      await manager.setHomeInstance(host, {
        previous: previousHomePolicy(state.reentry),
      });
    } catch {
      setError("Couldn't save your home instance. Please try again.");
      return false;
    }
    changeLemmyInstance(host);
    bumpAccountVersion();
    if (unreachable)
      setWarning(
        busy
          ? `${host} isn't answering right now. We'll keep trying.`
          : `We'll connect to ${host} when you're back online.`,
      );
    return true;
  };

  const onContinue = async () => {
    setBusy("continue");
    const ok = await commitHome(selected);
    setBusy(null);
    if (ok) next({ homeInstance: selected });
  };

  const onSignIn = async () => {
    setBusy("signin");
    const ok = await commitHome(selected);
    setBusy(null);
    if (ok) requestLogin("lemmy", selected);
  };

  const statsFor = (host: string) => {
    const entry = directoryEntry(host);
    return liveMau[host] ?? entry?.snapshot.mau;
  };

  const customRow = (() => {
    if (!customHost) return null;
    const check =
      custom.state === "done" && custom.host === customHost
        ? custom.result
        : null;
    const subtitle =
      custom.state === "checking" || !check
        ? "Checking…"
        : check.ok
          ? [
              check.name,
              check.stats?.mau !== undefined
                ? `${compactCount(check.stats.mau)} monthly`
                : undefined,
            ]
              .filter(Boolean)
              .join(" · ") || "Lemmy server"
          : check.error;
    return (
      <ListGroup header="Address" inset={false}>
        <ListRow
          icon="globe-outline"
          title={`Use ${customHost}`}
          subtitle={subtitle}
          role="radio"
          accessory="check"
          selected={selected === customHost}
          disabled={!!check && !check.ok}
          onPress={() => select(customHost)}
          testID="onboarding-home-custom"
        />
      </ListGroup>
    );
  })();

  return (
    <StepScaffold
      title="Pick a home for Lemmy"
      subtitle={
        'Lemmy is many servers ("instances") that share posts. Your home sets your default feed and where an account lives. You can read every instance from any home.'
      }
      testID="onboarding-step-lemmy"
      footer={
        signedInHere ? (
          <Button
            title="Continue"
            fullWidth
            loading={busy === "continue"}
            onPress={onContinue}
            testID="onboarding-continue"
          />
        ) : (
          <>
            <Button
              title={`Continue as guest on ${selected}`}
              fullWidth
              loading={busy === "continue"}
              disabled={busy !== null}
              onPress={onContinue}
              testID="onboarding-continue"
            />
            <Button
              title={`Sign in to ${selected}`}
              variant="secondary"
              fullWidth
              loading={busy === "signin"}
              disabled={busy !== null || offline}
              onPress={onSignIn}
              testID="onboarding-lemmy-signin"
            />
            <Button
              title="New to Lemmy? Create an account"
              variant="ghost"
              fullWidth
              icon="open-outline"
              hint="Signing up needs approval from the instance's admins, usually within a day."
              onPress={() => void openExternal(`https://${selected}/signup`)}
              testID="onboarding-lemmy-signup"
            />
          </>
        )
      }
    >
      <View style={{ marginTop: t.spacing.lg, gap: t.spacing.md }}>
        {signedInHere ? (
          <View
            style={styles.row}
            accessible
            accessibilityLabel={`Signed in as ${signedInHere.username} on ${signedInHere.instance}`}
            testID="onboarding-lemmy-signed-in"
          >
            <Icon
              name="checkmark-circle"
              size={t.iconSize.lg}
              color={t.colors.success}
              style={{ marginRight: t.spacing.sm }}
            />
            <JText variant="headline" style={styles.flex}>
              Signed in as {signedInHere.username}@{signedInHere.instance}
            </JText>
          </View>
        ) : null}
        {offline ? (
          <Banner
            compact
            tone="warning"
            icon="cloud-offline-outline"
            message={`You're offline. We'll connect to ${selected} when you're back online.`}
            testID="onboarding-lemmy-offline"
          />
        ) : warning ? (
          <Banner compact tone="warning" message={warning} />
        ) : null}
        <View
          style={[
            styles.search,
            {
              backgroundColor: t.colors.bgElevated,
              borderColor: t.colors.border,
              borderRadius: t.radius.md,
              paddingHorizontal: t.spacing.md,
            },
          ]}
        >
          <Icon
            name="search"
            size={t.iconSize.sm}
            color={t.colors.textTertiary}
          />
          <TextInput
            {...search.inputProps}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="search"
            clearButtonMode="while-editing"
            placeholder="Search, or type an address like lemmy.ca"
            placeholderTextColor={t.colors.textTertiary}
            style={[
              singleLineInputType(t.type.body),
              { minHeight: 41 },
              styles.input,
              { color: t.colors.text, marginLeft: t.spacing.sm },
            ]}
            accessibilityLabel="Search instances, or type an address"
            testID="onboarding-home-search"
          />
        </View>
        {error ? (
          <JText
            tone="danger"
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            testID="onboarding-home-error"
          >
            {error}
          </JText>
        ) : null}
        {customRow}
        {sections.map((s) => (
          <ListGroup key={s.category} header={s.title} inset={false}>
            {s.entries.map((e) => {
              const mau = statsFor(e.host);
              return (
                <ListRow
                  key={e.host}
                  title={e.host}
                  subtitle={e.blurb}
                  value={mau !== undefined ? compactCount(mau) : undefined}
                  valueLabel={
                    mau !== undefined
                      ? `${spokenCount(mau)} monthly users`
                      : undefined
                  }
                  role="radio"
                  accessory="check"
                  selected={selected === e.host}
                  accessibilityLabel={e.host}
                  hint={e.blurb}
                  onPress={() => select(e.host)}
                  testID={`onboarding-home-${e.host}`}
                />
              );
            })}
          </ListGroup>
        ))}
        {sections.length === 0 && !customHost ? (
          <JText tone="secondary" style={{ textAlign: "center" }}>
            No instance matches “{query}”. Type a full address, like
            lemmy.example.org.
          </JText>
        ) : null}
        <JText variant="small" tone="tertiary">
          Monthly active users. Signing up needs approval from the
          instance&apos;s admins, usually within a day. Browse as a guest
          meanwhile.
        </JText>
      </View>
    </StepScaffold>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  flex: { flex: 1 },
  search: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 44,
  },
  input: { flex: 1, paddingVertical: 10 },
});
