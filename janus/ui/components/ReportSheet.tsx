/**
 * ReportSheet (W17) — report a post or comment from a {@link Sheet}:
 *
 *   Report post in r/x
 *   ( ) <community rules, Reddit — from getCommunityRules>
 *   ( ) Spam · Harassment · Breaks community rules
 *   ( ) Other…  → a text field with a counter (100 on Reddit, 1000 on Lemmy)
 *   [Cancel]                [Report]   (destructive, disabled until chosen)
 *
 * Never sends an empty reason (Lemmy rejects it, W5). A cited rule goes to the
 * adapter as `{ ruleReason }` (Reddit `rule_reason`). Success closes the sheet
 * and toasts "Reported to r/x moderators" (unless the caller passed
 * `onResult`); failure stays open with the error inline.
 *
 * Mount `<ReportSheetHost />` once (JanusApp); open it with `openReport` /
 * `openReportFor` / `promptReport` from ../reportFlow.
 */
import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { useTheme } from "../theme";
import { Sheet } from "./Sheet";
import { JText } from "./JText";
import { ListGroup } from "./ListGroup";
import { ListRow } from "./ListRow";
import { Button } from "./Button";
import { CharCounter } from "./CharCounter";
import { showToast } from "./Toast";
import { setReportHost, type ReportRequest } from "../reportFlow";
import { writeErrorMessage } from "../writeErrors";
import type { CommunityRule } from "../../core/model";
import { useAnnounce } from "../a11y";

const GENERIC = ["Spam", "Harassment", "Breaks community rules"] as const;
const OTHER = "__other__";
const DEFAULT_LIMIT = 100;

type Choice =
  | { kind: "rule"; name: string }
  | { kind: "generic"; label: string };

/**
 * Who sees what. Reddit reports are anonymous to moderators; Lemmy's report
 * views include the reporter, so promising anonymity there would be false.
 */
export function reportPrivacyNote(source: string | undefined): string {
  if (source === "reddit") return "Moderators see the reason, not who sent it.";
  if (source === "lemmy") return "Moderators see the reason and your username.";
  return "Moderators see the reason you give.";
}

export function ReportSheet({
  request,
  visible,
  onClose,
  onDismissed,
}: {
  request: ReportRequest | null;
  visible: boolean;
  onClose: () => void;
  onDismissed?: () => void;
}) {
  const t = useTheme();
  const [rules, setRules] = useState<CommunityRule[] | null>(null);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);
  // "Other…" sits under every rule: once the keyboard has shrunk the capped
  // sheet, scroll its (auto-focused) field into view.
  const scrollRef = useRef<ScrollView>(null);
  const otherChosen = choice === OTHER;
  useEffect(() => {
    if (!otherChosen) return;
    const reveal = () => scrollRef.current?.scrollToEnd({ animated: true });
    const sub = Keyboard.addListener("keyboardDidShow", reveal);
    const id = setTimeout(reveal, 50);
    return () => {
      sub.remove();
      clearTimeout(id);
    };
  }, [otherChosen]);
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // iOS ignores role="alert" (A2).
  useAnnounce(error ? `Couldn't send the report. ${error}` : null);

  // Reset per request; load the community's rules when the source has them.
  useEffect(() => {
    setChoice(null);
    setOther("");
    setError(undefined);
    setBusy(false);
    setRules(null);
    if (!request?.getRules) return;
    let alive = true;
    setRulesLoading(true);
    request
      .getRules()
      .then((r) => alive && setRules(r))
      .catch(() => alive && setRules([]))
      .finally(() => alive && setRulesLoading(false));
    return () => {
      alive = false;
    };
  }, [request]);

  if (!request) return null;
  const limit = request.reasonLimit ?? DEFAULT_LIMIT;
  const what = request.kind;
  const where = request.communityHandle;
  const title = where ? `Report ${what} in ${where}` : `Report ${what}`;

  const resolve = (): { reason: string; ruleReason?: string } | null => {
    if (!choice) return null;
    if (choice === OTHER) {
      const text = other.trim();
      return text ? { reason: text.slice(0, limit) } : null;
    }
    const parsed = JSON.parse(choice) as Choice;
    if (parsed.kind === "rule")
      return { reason: parsed.name.slice(0, limit), ruleReason: parsed.name };
    return { reason: parsed.label };
  };
  const chosen = resolve();
  const tooLong = choice === OTHER && other.trim().length > limit;

  const submit = async () => {
    if (!chosen || busy || tooLong) return;
    setBusy(true);
    setError(undefined);
    try {
      await request.submit(
        chosen.reason,
        chosen.ruleReason ? { ruleReason: chosen.ruleReason } : undefined,
      );
      if (request.onResult) request.onResult(true);
      else
        showToast({
          message: where
            ? `Reported to ${where} moderators`
            : "Reported to moderators",
          icon: "checkmark-circle",
          tone: "success",
        });
      onClose();
    } catch (e) {
      setError(
        writeErrorMessage(e, { source: request.source, action: "report" }),
      );
      request.onResult?.(false);
    } finally {
      setBusy(false);
    }
  };

  const ruleKey = (name: string) =>
    JSON.stringify({ kind: "rule", name } satisfies Choice);
  const genericKey = (label: string) =>
    JSON.stringify({ kind: "generic", label } satisfies Choice);

  const row = (key: string, label: string, subtitle?: string) => (
    <ListRow
      key={key}
      title={label}
      subtitle={subtitle}
      titleLines={2}
      role="radio"
      accessory="check"
      selected={choice === key}
      onPress={() => setChoice(key)}
      haptic="selection"
    />
  );

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      onDismissed={onDismissed}
      keyboardAware
      scrollRef={scrollRef}
      maxHeight={0.85}
      dismissLabel="Cancel report"
      accessibilityLabel={title}
      testID="report-sheet"
      header={
        <View style={{ paddingHorizontal: t.spacing.lg }}>
          <JText
            variant="headline"
            accessibilityRole="header"
            numberOfLines={2}
          >
            {title}
          </JText>
          <JText variant="small" tone="tertiary">
            {reportPrivacyNote(request.source)}
          </JText>
        </View>
      }
    >
      <View style={{ paddingBottom: t.spacing.md }}>
        {request.getRules ? (
          rulesLoading ? (
            <View style={styles.loading}>
              <ActivityIndicator
                color={t.colors.accentText}
                accessibilityLabel="Loading rules"
              />
            </View>
          ) : rules && rules.length ? (
            // Not "<handle> rules": the section header is uppercased, which
            // turned "r/pics" into "R/PICS". The sheet title names it.
            <ListGroup header="Community rules">
              {rules.map((r) => row(ruleKey(r.name), r.name))}
            </ListGroup>
          ) : null
        ) : null}
        <ListGroup header="Reason" first={!request.getRules}>
          {GENERIC.map((g) => row(genericKey(g), g))}
          {row(OTHER, "Other…")}
        </ListGroup>
        {choice === OTHER ? (
          <View style={{ paddingHorizontal: t.spacing.lg }}>
            <TextInput
              value={other}
              onChangeText={setOther}
              placeholder="Briefly, what's wrong with it?"
              placeholderTextColor={t.colors.textTertiary}
              multiline
              autoFocus
              maxLength={limit + 50}
              accessibilityLabel="Report reason"
              style={[
                t.type.body,
                styles.input,
                {
                  color: t.colors.text,
                  backgroundColor: t.colors.bg,
                  borderColor: t.colors.border,
                  borderRadius: t.radius.md,
                  padding: t.spacing.md,
                },
              ]}
            />
            <View style={styles.counter}>
              <CharCounter length={other.trim().length} limit={limit} />
            </View>
          </View>
        ) : null}
        {error ? (
          <JText
            variant="small"
            tone="danger"
            accessibilityRole="alert"
            style={{
              paddingHorizontal: t.spacing.lg,
              marginTop: t.spacing.sm,
            }}
          >
            {error}
          </JText>
        ) : null}
        <View
          style={[
            styles.buttons,
            { paddingHorizontal: t.spacing.lg, marginTop: t.spacing.md },
          ]}
        >
          <Button title="Cancel" variant="secondary" onPress={onClose} />
          <View style={styles.flex} />
          <Button
            title="Report"
            variant="destructive"
            haptic="warning"
            loading={busy}
            disabled={!chosen || tooLong}
            accessibilityLabel={`Report ${what}`}
            onPress={() => void submit()}
          />
        </View>
      </View>
    </Sheet>
  );
}

/**
 * Mount once near the app root (inside ToastProvider). Registers with
 * reportFlow so `openReport(...)` from anywhere presents the sheet.
 */
export function ReportSheetHost() {
  const [request, setRequest] = useState<ReportRequest | null>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    setReportHost((req) => {
      setRequest(req);
      setVisible(true);
    });
    return () => setReportHost(null);
  }, []);
  return (
    <ReportSheet
      request={request}
      visible={visible}
      onClose={() => setVisible(false)}
    />
  );
}

const styles = StyleSheet.create({
  loading: { paddingVertical: 16, alignItems: "center" },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 80,
    textAlignVertical: "top",
    marginTop: 8,
  },
  counter: { alignItems: "flex-end", minHeight: 18, marginTop: 4 },
  buttons: { flexDirection: "row", alignItems: "center" },
  flex: { flex: 1 },
});
