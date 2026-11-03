import React from "react";
import { StyleSheet, View } from "react-native";
import { trackError } from "../../app/analytics";
import { JText } from "./JText";

/**
 * Draws a one-line note in place of a child that throws while rendering, and
 * reports the error. In a release build an uncaught render error is fatal, so
 * without this one malformed item (a comment a Reddit route mapped wrong)
 * closes the app, and the crash takes its own analytics event down with it.
 *
 * `resetKey` retries the child when it changes (a refetch brings a new copy
 * of the item).
 */
export class RenderGuard extends React.Component<
  {
    surface: "feed" | "thread";
    /** What couldn't be drawn, e.g. "this comment". */
    what: string;
    resetKey?: unknown;
    children: React.ReactNode;
  },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(e: unknown): void {
    trackError(this.props.surface, e);
  }

  componentDidUpdate(prev: { resetKey?: unknown }): void {
    if (this.state.failed && prev.resetKey !== this.props.resetKey)
      this.setState({ failed: false });
  }

  render(): React.ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <View style={styles.row} testID="render-guard">
        <JText variant="small" tone="tertiary">
          {`Couldn't show ${this.props.what}.`}
        </JText>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  row: { paddingHorizontal: 16, paddingVertical: 8 },
});
