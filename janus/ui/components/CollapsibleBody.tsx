import React, { useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme, withAlpha } from "../theme";

/** Stacked translucent strips → a soft fade without a gradient dependency. */
const FADE_STEPS = [0.15, 0.35, 0.55, 0.75, 0.92];
const FADE_STEP_H = 10;

/**
 * Clamps a tall body to `collapsedHeight` with a Read more / Show less toggle.
 * The inner view reports its natural height via onLayout even while the outer is
 * clipped, so we can detect "is this long enough to bother collapsing?" without
 * measuring twice. Short bodies render untouched (no toggle).
 */
export function CollapsibleBody({
  children,
  collapsedHeight = 360,
  fadeColor,
}: {
  children: React.ReactNode;
  collapsedHeight?: number;
  /** Surface behind the body (#rrggbb) — the clamp fades into it. Default bg. */
  fadeColor?: string;
}) {
  const t = useTheme();
  const [fullHeight, setFullHeight] = useState(0);
  const [collapsed, setCollapsed] = useState(true);
  const tall = fullHeight > collapsedHeight + 48;

  const onLayout = (e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    if (h && Math.abs(h - fullHeight) > 1) setFullHeight(h);
  };

  return (
    <View>
      <View
        style={
          tall && collapsed
            ? { height: collapsedHeight, overflow: "hidden" }
            : null
        }
      >
        <View onLayout={onLayout}>{children}</View>
        {tall && collapsed ? (
          <View style={styles.fade} pointerEvents="none">
            {FADE_STEPS.map((a) => (
              <View
                key={a}
                style={{
                  height: FADE_STEP_H,
                  backgroundColor: withAlpha(fadeColor ?? t.colors.bg, a),
                }}
              />
            ))}
          </View>
        ) : null}
      </View>
      {tall ? (
        <Pressable
          onPress={() => setCollapsed((c) => !c)}
          accessibilityRole="button"
          accessibilityLabel={collapsed ? "Read more" : "Show less"}
          accessibilityState={{ expanded: !collapsed }}
          style={[styles.toggle, { borderTopColor: t.colors.border }]}
        >
          <Ionicons
            name={collapsed ? "chevron-down" : "chevron-up"}
            size={t.iconSize.sm}
            color={t.colors.accentText}
          />
          <Text
            style={[
              t.type.label,
              { color: t.colors.accentText, marginLeft: 6 },
            ]}
          >
            {collapsed ? "Read more" : "Show less"}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fade: { position: "absolute", left: 0, right: 0, bottom: 0 },
  toggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 10,
    marginTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
