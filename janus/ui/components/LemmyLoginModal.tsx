import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
// I11: keyboard-controller's KAV tracks the real keyboard frame (floating
// iPad keyboard, Stage Manager windows); RN's adds bogus padding there.
import { KeyboardAvoidingView } from "react-native-keyboard-controller";

import type { SourceAdapter, AccountRef } from "../../core/adapter";
import { readableOn, singleLineInputType, useTheme } from "../theme";
import { focusOn, useAnnounce } from "../a11y";
import { Icon } from "./Icon";
import { JText } from "./JText";
import { LemmyInstanceModal } from "./LemmyInstanceModal";
import { ScreenHeader } from "./ScreenHeader";

/**
 * Lemmy login is a plain credentials flow (unlike Reddit's WebView): the user
 * enters their username/email + password (+ a 2FA code if their account has it)
 * and we POST to the instance's /user/login for a JWT. This is the same shape
 * Voyager uses. The password never leaves the device except to the user's own
 * chosen instance.
 */
export function LemmyLoginModal({
  adapter,
  onSuccess,
  onClose,
  onChangeInstance,
}: {
  adapter: SourceAdapter;
  onSuccess: (account: AccountRef, jwt: string) => void | Promise<void>;
  onClose: () => void;
  /** Switch which instance to log into. */
  onChangeInstance?: (instance: string) => void;
}) {
  const t = useTheme();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [instancePickerOpen, setInstancePickerOpen] = useState(false);
  const [totp, setTotp] = useState("");
  const [showTotp, setShowTotp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [focusTotp, setFocusTotp] = useState(false);
  const titleRef = useRef<View | Text>(null);
  const passwordRef = useRef<TextInput>(null);
  const totpRef = useRef<TextInput>(null);
  // Logging in here again swaps the account this server has.
  const current = adapter.account?.isGuest === false ? adapter.account : null;

  // VoiceOver: land on the title when the overlay opens (A3), and speak a
  // login failure — iOS ignores role="alert" (A2).
  useEffect(() => focusOn(titleRef), []);
  useAnnounce(error ? `Couldn't log in. ${error}` : null);
  // After the render that shows (and re-enables) the field.
  useEffect(() => {
    if (!focusTotp || busy) return;
    totpRef.current?.focus();
    setFocusTotp(false);
  }, [focusTotp, busy]);

  const canSubmit =
    identifier.trim().length > 0 && password.length > 0 && !busy;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(undefined);
    try {
      const { account, secret } = await adapter.completeLogin({
        mode: "credentials",
        usernameOrEmail: identifier,
        password,
        totp: totp.trim() || undefined,
      });
      if (secret.source !== "lemmy")
        throw new Error("Unexpected login result.");
      await onSuccess(account, secret.jwt);
    } catch (e) {
      const msg =
        e instanceof Error ? e.message : "Login failed. Please try again.";
      const wantsCode = /2fa|totp/i.test(msg);
      setError(
        wantsCode && showTotp && totp.trim()
          ? "That code didn't work. Enter the newest one from your authenticator app."
          : msg,
      );
      setBusy(false);
      // A 2FA prompt is a normal first-attempt outcome: reveal the field, and
      // put the cursor in it.
      if (wantsCode) {
        setShowTotp(true);
        setTotp("");
        setFocusTotp(true);
      }
    }
  };

  // Ink on the filled lemmy button (contrast-safe for either scheme).
  const submitInk = readableOn(t.colors.lemmyActive);

  const inputStyle = [
    styles.input,
    // No lineHeight on single-line fields: iOS drops fast typing.
    singleLineInputType(t.type.body),
    {
      color: t.colors.text,
      backgroundColor: t.colors.bgElevated,
      borderColor: t.colors.border,
      borderRadius: t.radius.md,
    },
  ];

  return (
    // A full-screen overlay (not an RN Modal): trap VoiceOver inside it and
    // let the escape gesture (two-finger Z) cancel.
    <View
      style={[
        StyleSheet.absoluteFill,
        { backgroundColor: t.colors.bg, zIndex: 100 },
      ]}
      accessibilityViewIsModal
      onAccessibilityEscape={onClose}
      testID="lemmy-login"
    >
      <ScreenHeader
        title="Log in to Lemmy"
        titleRef={titleRef}
        back={false}
        actions={[{ icon: "close", label: "Cancel login", onPress: onClose }]}
      />
      <SafeAreaView style={styles.fill} edges={["bottom", "left", "right"]}>
        <KeyboardAvoidingView
          // I10: a readable column on iPad, full width on a phone.
          style={[styles.fill, styles.column]}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <ScrollView
            contentContainerStyle={styles.body}
            keyboardShouldPersistTaps="handled"
          >
            <Pressable
              onPress={() => onChangeInstance && setInstancePickerOpen(true)}
              // Mid-login the answer would land on the other server's form.
              disabled={!onChangeInstance || busy}
              accessibilityRole={onChangeInstance ? "button" : "text"}
              accessibilityLabel={`Instance: ${adapter.instance}`}
              accessibilityHint={
                onChangeInstance
                  ? "Choose a different Lemmy instance to log in to"
                  : undefined
              }
              style={[
                styles.instanceRow,
                {
                  backgroundColor: t.colors.bgElevated,
                  borderRadius: t.radius.md,
                  borderColor: t.colors.border,
                },
              ]}
            >
              <Ionicons
                name="server-outline"
                size={t.iconSize.sm}
                color={t.colors.lemmyText}
              />
              <Text
                style={[
                  t.type.meta,
                  { color: t.colors.textSecondary, marginLeft: 8, flex: 1 },
                ]}
              >
                {adapter.instance}
              </Text>
              {onChangeInstance ? (
                <JText variant="label" tone="accent">
                  Change
                </JText>
              ) : null}
            </Pressable>

            {current ? (
              <JText
                variant="small"
                tone="secondary"
                style={{ marginTop: -12, marginBottom: 20 }}
              >
                You&apos;re signed in here as {current.username}. Janus keeps
                one account per server, so logging in as someone else replaces
                it.
              </JText>
            ) : null}

            <Text
              style={[
                t.type.meta,
                { color: t.colors.textSecondary, marginBottom: 6 },
              ]}
            >
              Username or email
            </Text>
            <TextInput
              value={identifier}
              onChangeText={setIdentifier}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="username"
              textContentType="username"
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => passwordRef.current?.focus()}
              placeholder="yourname"
              placeholderTextColor={t.colors.textTertiary}
              style={inputStyle}
              accessibilityLabel="Username or email"
              editable={!busy}
            />

            <Text
              style={[
                t.type.meta,
                {
                  color: t.colors.textSecondary,
                  marginTop: 16,
                  marginBottom: 6,
                },
              ]}
            >
              Password
            </Text>
            <TextInput
              ref={passwordRef}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
              autoComplete="password"
              textContentType="password"
              returnKeyType={showTotp ? "next" : "go"}
              submitBehavior={showTotp ? "submit" : "blurAndSubmit"}
              onSubmitEditing={
                showTotp ? () => totpRef.current?.focus() : submit
              }
              placeholder="••••••••"
              placeholderTextColor={t.colors.textTertiary}
              style={inputStyle}
              accessibilityLabel="Password"
              editable={!busy}
            />

            {showTotp ? (
              <>
                <Text
                  style={[
                    t.type.meta,
                    {
                      color: t.colors.textSecondary,
                      marginTop: 16,
                      marginBottom: 6,
                    },
                  ]}
                >
                  Two-factor code
                </Text>
                <TextInput
                  ref={totpRef}
                  value={totp}
                  onChangeText={setTotp}
                  keyboardType="number-pad"
                  autoComplete="one-time-code"
                  textContentType="oneTimeCode"
                  returnKeyType="go"
                  onSubmitEditing={submit}
                  placeholder="123456"
                  placeholderTextColor={t.colors.textTertiary}
                  style={inputStyle}
                  accessibilityLabel="Two-factor code"
                  editable={!busy}
                />
              </>
            ) : null}

            {error ? (
              <View style={styles.errorRow} accessibilityRole="alert">
                <Icon
                  name="alert-circle-outline"
                  size={t.iconSize.sm}
                  color={t.colors.danger}
                />
                <Text
                  style={[
                    t.type.meta,
                    { color: t.colors.danger, marginLeft: 6, flex: 1 },
                  ]}
                >
                  {error}
                </Text>
              </View>
            ) : null}

            <Pressable
              onPress={submit}
              disabled={!canSubmit}
              accessibilityRole="button"
              accessibilityLabel={busy ? "Logging in" : "Log in"}
              accessibilityState={{ disabled: !canSubmit, busy }}
              testID="lemmy-login-submit"
              style={[
                styles.submit,
                {
                  borderRadius: t.radius.md,
                  backgroundColor:
                    canSubmit || busy ? t.colors.lemmyActive : t.colors.border,
                },
              ]}
            >
              {busy ? (
                <ActivityIndicator color={submitInk} />
              ) : (
                <Text
                  maxFontSizeMultiplier={t.maxFontScale.title}
                  style={[
                    t.type.title,
                    { color: canSubmit ? submitInk : t.colors.textTertiary },
                  ]}
                >
                  Log in
                </Text>
              )}
            </Pressable>

            <Text
              style={[
                t.type.meta,
                {
                  color: t.colors.textTertiary,
                  textAlign: "center",
                  marginTop: 16,
                },
              ]}
            >
              Your password is sent only to {adapter.instance}.
            </Text>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
      {instancePickerOpen && onChangeInstance ? (
        <LemmyInstanceModal
          current={adapter.instance}
          onSelect={(instance) => {
            setInstancePickerOpen(false);
            setError(undefined); // it was the other server's answer
            onChangeInstance(instance);
          }}
          onClose={() => setInstancePickerOpen(false)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { width: "100%", maxWidth: 560, alignSelf: "center" },
  body: { padding: 20 },
  instanceRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 20,
  },
  input: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 46,
  },
  errorRow: { flexDirection: "row", alignItems: "center", marginTop: 16 },
  submit: {
    marginTop: 24,
    minHeight: 50,
    alignItems: "center",
    justifyContent: "center",
  },
});
