/**
 * NewMessageSheet — who to write to. People you've talked to come first; type
 * a name and it's looked up on every signed-in account, each result saying
 * which one of yours would send (a Lemmy person's id only means something to
 * the instance that gave it, so the account isn't a separate choice).
 *
 * API:
 *   <NewMessageSheet
 *     visible: boolean
 *     onClose: () => void
 *     adapters: SourceAdapter[]       // the signed-in ones
 *     recent: Conversation[]          // newest first
 *     onPick: (to: MessageRecipient) => void   // after the sheet has gone
 *   />
 */
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, TextInput, View } from "react-native";
import { Image } from "expo-image";

import type { SourceAdapter } from "../../core/adapter";
import { buildId, type JanusId, type SourceKind } from "../../core/ids";
import type { Conversation, User } from "../../core/model";
import { accountLabel } from "../../app/notify/poller";
import { singleLineInputType, useTheme } from "../theme";
import { isHttpUrl } from "../links";
import { lemmyHome } from "../mentions";
import { useSearchField } from "../useSearchField";
import { sameUser } from "../inboxLive";
import { IconButton } from "./IconButton";
import { Icon } from "./Icon";
import { JText } from "./JText";
import { ListRow } from "./ListRow";
import { SectionHeader } from "./SectionHeader";
import { Sheet } from "./Sheet";

export interface MessageRecipient {
  id: JanusId;
  handle: string;
  source: SourceKind;
  instance: string;
}

interface Row extends MessageRecipient {
  avatarUrl?: string;
  /** Under the name: which account writes, or what this row is. */
  note: string;
}

const DEBOUNCE_MS = 350;
const MIN_CHARS = 2;
const PER_ACCOUNT = 8;
/** Asked for when only some will do: everyone of that name, any instance. */
const PER_ACCOUNT_AT_HOST = 50;
const MAX_RECENT = 8;

/**
 * What someone types for a name: "u/alice", "/u/alice", "@alice@lemmy.ml".
 * `host` is there once an "@" follows the name (empty right after it): a
 * Lemmy address. Lemmy's people search only knows names, so the host is for
 * going through what it finds.
 */
export function cleanName(text: string): { name: string; host?: string } {
  const [name, host] = text
    .trim()
    .replace(/^(\/?u\/|@)/i, "")
    .split("@");
  return host === undefined ? { name } : { name, host: host.toLowerCase() };
}

/** Reddit's own rule for a username. */
const REDDIT_NAME = /^[A-Za-z0-9_-]{3,20}$/;

/**
 * The rows for what `adapter` found, plus (Reddit) the exact name typed when
 * search didn't bring it: its people search leaves plenty of accounts out.
 * With a `host`, only people whose home instance starts with it.
 */
export function recipientRows(
  adapter: SourceAdapter,
  name: string,
  found: readonly User[],
  host = "",
): Row[] {
  const from = `From ${accountLabel(adapter)}`;
  const rows: Row[] = found
    .filter(
      (u) =>
        !sameUser(u.id, adapter.account.id) &&
        (!host ||
          lemmyHome(u.handle, undefined, adapter.instance).startsWith(host)),
    )
    .slice(0, PER_ACCOUNT)
    .map((u) => ({
      id: u.id,
      handle: u.handle,
      source: adapter.source,
      instance: adapter.instance,
      avatarUrl: u.avatar,
      note: from,
    }));
  if (adapter.source !== "reddit" || host || !REDDIT_NAME.test(name))
    return rows;
  const exact = buildId({
    source: "reddit",
    instance: adapter.instance,
    kind: "user",
    nativeId: name,
  });
  if (sameUser(exact, adapter.account.id)) return rows;
  const hit = rows.findIndex((r) => sameUser(r.id, exact));
  if (hit >= 0) return [rows[hit], ...rows.filter((_, i) => i !== hit)];
  return [
    {
      id: exact,
      handle: `u/${name}`,
      source: "reddit",
      instance: adapter.instance,
      note: `${from}, to exactly this name`,
    },
    ...rows,
  ];
}

interface Results {
  /** What was asked (see `asked` below). */
  asked: string;
  name: string;
  found: { adapter: SourceAdapter; users: User[] }[];
  /** Accounts whose search failed ("lemmy.world"). */
  failed: string[];
}

export function NewMessageSheet({
  visible,
  onClose,
  adapters,
  recent,
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  adapters: SourceAdapter[];
  recent: Conversation[];
  onPick: (to: MessageRecipient) => void;
}) {
  // Opened afresh each time, with the pick acted on once the sheet has gone
  // (a push under a sheet still sliding out fights its keyboard).
  const picked = useRef<MessageRecipient | null>(null);
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      onDismissed={() => {
        const to = picked.current;
        picked.current = null;
        if (to) onPick(to);
      }}
      title="New message"
      keyboardAware
      testID="new-message"
    >
      <Recipients
        adapters={adapters}
        recent={recent}
        onPick={(to) => {
          picked.current = to;
          onClose();
        }}
      />
    </Sheet>
  );
}

function Recipients({
  adapters,
  recent,
  onPick,
}: {
  adapters: SourceAdapter[];
  recent: Conversation[];
  onPick: (to: MessageRecipient) => void;
}) {
  const t = useTheme();
  const field = useSearchField({ debounceMs: DEBOUNCE_MS });
  const { name, host } = cleanName(field.query);
  const asking = name.length >= MIN_CHARS;
  const address = host !== undefined;
  // Typing the rest of the host only narrows what this found.
  const asked = address ? `${name}@` : name;
  const [results, setResults] = useState<Results | null>(null);

  useEffect(() => {
    if (!asking) {
      setResults(null);
      return;
    }
    const ctrl = new AbortController();
    // Nobody on Reddit has an address.
    const pool = adapters.filter((a) => !address || a.source !== "reddit");
    const limit = address ? PER_ACCOUNT_AT_HOST : PER_ACCOUNT;
    void Promise.allSettled(
      pool.map((a) => a.search(name, "users", { limit, signal: ctrl.signal })),
    ).then((settled) => {
      if (ctrl.signal.aborted) return;
      const failed: string[] = [];
      const found = pool.map((adapter, i) => {
        const r = settled[i];
        if (r.status === "rejected")
          failed.push(
            adapter.source === "reddit" ? "Reddit" : adapter.instance,
          );
        return {
          adapter,
          users: r.status === "fulfilled" ? (r.value.items as User[]) : [],
        };
      });
      setResults({ asked, name, found, failed });
    });
    return () => ctrl.abort();
  }, [adapters, asked, name, address, asking]);
  const rows = (results?.found ?? []).flatMap((f) =>
    recipientRows(f.adapter, results!.name, f.users, host),
  );

  const row = (r: Row) => (
    <ListRow
      key={`${r.source}:${r.instance}:${r.id}`}
      surface="none"
      title={r.handle}
      subtitle={r.note}
      leading={
        isHttpUrl(r.avatarUrl) ? (
          <Image
            source={{ uri: r.avatarUrl }}
            style={styles.avatar}
            contentFit="cover"
            accessible={false}
          />
        ) : undefined
      }
      icon="person-circle-outline"
      iconTint={r.source === "reddit" ? t.colors.reddit : t.colors.lemmy}
      onPress={() => onPick(r)}
    />
  );

  const accounts = new Map(
    adapters.map((a) => [`${a.source}:${a.instance}`, a]),
  );
  const recentRows: Row[] = recent.slice(0, MAX_RECENT).map((c) => {
    const from = accounts.get(`${c.source}:${c.instance}`);
    return {
      id: c.id,
      handle: c.correspondent.handle,
      source: c.source,
      instance: c.instance,
      avatarUrl: c.correspondent.avatarUrl,
      note: from ? `From ${accountLabel(from)}` : c.instance,
    };
  });

  let body: React.ReactNode;
  if (!asking)
    body =
      recentRows.length > 0 ? (
        <>
          <SectionHeader title="Recent" first />
          {recentRows.map(row)}
        </>
      ) : (
        <Hint text="Type the name of someone on Reddit or your Lemmy instance." />
      );
  else if (results?.asked !== asked)
    // The last answers stay up while the next ones are on their way.
    body = rows.length ? (
      rows.map(row)
    ) : (
      <ActivityIndicator
        color={t.colors.accentText}
        style={{ marginVertical: t.spacing.xl }}
        accessible
        accessibilityLabel="Searching"
      />
    );
  else
    body = (
      <>
        {rows.map(row)}
        {results.failed.length > 0 ? (
          <Hint
            text={`Couldn't search ${results.failed.join(" or ")}. Try again in a moment.`}
          />
        ) : rows.length === 0 ? (
          <Hint text={`Nobody called "${host ? `${name}@${host}` : name}".`} />
        ) : null}
      </>
    );

  return (
    <View>
      <View
        style={[
          styles.field,
          {
            backgroundColor: t.colors.bg,
            borderColor: t.colors.border,
            borderRadius: t.radius.md,
            marginHorizontal: t.spacing.sm,
            marginBottom: t.spacing.sm,
            paddingLeft: t.spacing.md,
          },
        ]}
      >
        <Icon
          name="search"
          size={t.iconSize.sm}
          color={t.colors.textTertiary}
        />
        <TextInput
          {...field.inputProps}
          onSubmitEditing={field.flush}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          submitBehavior="submit"
          placeholder="Username"
          placeholderTextColor={t.colors.textTertiary}
          accessibilityLabel="Who to message"
          testID="new-message-input"
          style={[
            singleLineInputType(t.type.body),
            styles.input,
            { color: t.colors.text, marginLeft: t.spacing.sm },
          ]}
        />
        {field.hasText ? (
          <IconButton
            icon="close-circle"
            size="sm"
            tone="tertiary"
            label="Clear"
            onPress={field.clear}
          />
        ) : null}
      </View>
      {/* A floor, so the sheet doesn't bob as answers come and go. */}
      <View style={styles.rows}>{body}</View>
    </View>
  );
}

function Hint({ text }: { text: string }) {
  const t = useTheme();
  return (
    <JText
      variant="body"
      tone="secondary"
      style={{ padding: t.spacing.lg, textAlign: "center" }}
    >
      {text}
    </JText>
  );
}

const styles = StyleSheet.create({
  field: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: { flex: 1, minHeight: 44, paddingVertical: 0 },
  avatar: { width: 28, height: 28, borderRadius: 14 },
  rows: { minHeight: 220 },
});
