import { Alert, Platform } from "react-native";
import type { ReportOptions, SourceAdapter } from "../core/adapter";
import type { CommunityRule } from "../core/model";
import type { JanusId, SourceKind } from "../core/ids";
import { loadCommunityRules } from "../app/communityExtras";

/**
 * Reporting (W5 / W17). A module store, like {@link ./imageViewer}: the shell
 * mounts one `<ReportSheetHost />` (components/ReportSheet) and any screen
 * opens it without threading state — `openReport(...)` or, for the adapter
 * case, `openReportFor(...)`. The sheet offers the community's rules (Reddit,
 * via getCommunityRules), generic reasons and "Other…" with a length-limited
 * text field, and never sends an empty reason (Lemmy rejects those).
 *
 * `promptReport(what, submit, onResult?)` keeps its original signature for the
 * existing PostScreen / FeedScreen call sites; it now opens the sheet too.
 */

export interface ReportRequest {
  kind: "post" | "comment";
  /** Send the report. `reason` is never empty. */
  submit: (reason: string, opts?: ReportOptions) => Promise<void>;
  /** For the header ("Report post in r/x") and the success toast. */
  communityHandle?: string;
  source?: SourceKind;
  /** The community's rules (Reddit); shown first as reasons. */
  getRules?: () => Promise<CommunityRule[]>;
  /** Max length of a free-text reason (Reddit 100, Lemmy 1000). */
  reasonLimit?: number;
  /**
   * Called with the outcome. When given, the caller owns the feedback; when
   * omitted, the sheet toasts "Reported to … moderators" itself. Failures are
   * also shown inline in the sheet, which stays open for another try.
   */
  onResult?: (ok: boolean) => void;
}

type Host = (req: ReportRequest) => void;
let host: Host | null = null;

/** The ReportSheetHost registers itself here (null on unmount). */
export function setReportHost(fn: Host | null): void {
  host = fn;
}

/** Open the report sheet. Falls back to a plain prompt when no host is mounted. */
export function openReport(req: ReportRequest): void {
  if (host) host(req);
  else legacyPrompt(req);
}

/**
 * Open the sheet for a post/comment through its owning adapter (pass
 * `adapterForEntity(entity)`): wires submit (with Reddit's `rule_reason`),
 * the community's rules when the source supports them, and the reason limit.
 */
export function openReportFor(opts: {
  kind: "post" | "comment";
  target: JanusId;
  adapter: SourceAdapter;
  community?: { id: JanusId; handle: string };
  onResult?: (ok: boolean) => void;
}): void {
  const { adapter, community } = opts;
  const report = adapter.reportContent?.bind(adapter);
  if (!report) return;
  const getRules =
    community && adapter.capabilities.supportsRules && adapter.getCommunityRules
      ? () => loadCommunityRules(adapter, community.id)
      : undefined;
  openReport({
    kind: opts.kind,
    submit: (reason, ro) => report(opts.target, reason, ro),
    communityHandle: community?.handle,
    source: adapter.source,
    getRules,
    reasonLimit: adapter.capabilities.limits?.reportReason,
    onResult: opts.onResult,
  });
}

/**
 * Original API, kept for existing call sites (PostScreen, FeedScreen): opens
 * the report sheet with generic reasons. `submit` receives the chosen reason
 * (never empty); `context` optionally adds the community header / rules.
 */
export function promptReport(
  what: "post" | "comment",
  submit: (reason: string, opts?: ReportOptions) => Promise<void>,
  onResult?: (ok: boolean) => void,
  context?: Pick<
    ReportRequest,
    "communityHandle" | "source" | "getRules" | "reasonLimit"
  >,
): void {
  openReport({ kind: what, submit, onResult, ...context });
}

/** Fallback without a mounted host (e.g. isolated tests): a native prompt. */
const DEFAULT_REASON = "Breaks community rules";

function legacyPrompt(req: ReportRequest): void {
  const run = (reason: string) => {
    req
      .submit(reason.trim() || DEFAULT_REASON)
      .then(() => req.onResult?.(true))
      .catch(() => req.onResult?.(false));
  };
  if (Platform.OS === "ios" && typeof Alert.prompt === "function") {
    Alert.prompt(
      `Report ${req.kind}`,
      "What's wrong with it?",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Report",
          style: "destructive",
          onPress: (v?: string) => run(v ?? ""),
        },
      ],
      "plain-text",
    );
  } else {
    Alert.alert(`Report ${req.kind}`, "Send a report to the moderators?", [
      { text: "Cancel", style: "cancel" },
      { text: "Report", style: "destructive", onPress: () => run("") },
    ]);
  }
}
