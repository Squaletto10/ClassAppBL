// Ruota della fortuna con i nomi: spicchi colorati, gira e si ferma sotto la freccia in alto.
import React, { useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, Text, View } from "react-native";

const COLORS = ["#EF4444", "#F59E0B", "#10B981", "#3B82F6", "#8B5CF6", "#EC4899", "#14B8A6", "#F97316", "#6366F1", "#84CC16"];

type Props = {
  names: string[];
  size?: number;
  onResult: (index: number) => void;
  disabled?: boolean;
};

export default function Wheel({ names, size = 300, onResult, disabled }: Props) {
  const rot = useRef(new Animated.Value(0)).current;
  const current = useRef(0);
  const [spinning, setSpinning] = useState(false);
  const n = names.length;
  const R = size / 2;
  const seg = n ? 360 / n : 360;

  const spin = () => {
    if (spinning || n < 2 || disabled) return;
    const winner = Math.floor(Math.random() * n);
    const jitter = (Math.random() - 0.5) * seg * 0.7;
    // lo spicchio i è centrato sull'angolo i*seg: per portarlo sotto la freccia (0°) la ruota deve stare a -i*seg
    const target = -winner * seg + jitter;
    const base = current.current;
    const delta = ((target - base) % 360 + 360) % 360;
    const end = base + 360 * 6 + delta;
    setSpinning(true);
    Animated.timing(rot, {
      toValue: end, duration: 4800, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== "web",
    }).start(() => {
      current.current = end;
      setSpinning(false);
      onResult(winner);
    });
  };

  const rotate = rot.interpolate({ inputRange: [-100000, 100000], outputRange: ["-100000deg", "100000deg"] });
  const fontSize = n > 24 ? 10 : n > 16 ? 11 : n > 10 ? 13 : 15;

  return (
    <View style={{ alignItems: "center" }}>
      {/* freccia */}
      <View style={{ zIndex: 2, width: 0, height: 0, borderLeftWidth: 14, borderRightWidth: 14, borderTopWidth: 26, borderLeftColor: "transparent", borderRightColor: "transparent", borderTopColor: "#111827", marginBottom: -12 }} />
      <Pressable onPress={spin} disabled={spinning || disabled} testID="wheel-spin">
        <View style={{ width: size, height: size, borderRadius: R, backgroundColor: "#fff", shadowColor: "#000", shadowOpacity: 0.25, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 6 }}>
          <Animated.View style={{ position: "absolute", left: 0, top: 0, width: size, height: size, borderRadius: R, overflow: "hidden", transform: [{ rotate }] }}>
            {n === 0 && <View style={{ flex: 1, backgroundColor: "#E5E7EB" }} />}
            {n === 1 && <View style={{ flex: 1, backgroundColor: COLORS[0] }} />}
            {n === 2 && [0, 1].map((i) => (
              <View key={i} style={{ position: "absolute", left: 0, width: size, top: i === 0 ? 0 : R, height: R, backgroundColor: COLORS[i] }} />
            ))}
            {n >= 3 && names.map((_, i) => {
              const half = R * Math.tan(Math.PI / n);
              const color = i === n - 1 && n % COLORS.length === 1 ? COLORS[2] : COLORS[i % COLORS.length];
              return (
                <View
                  key={i}
                  style={{
                    position: "absolute", left: R - half, top: 0, width: 0, height: 0,
                    borderLeftWidth: half, borderRightWidth: half, borderTopWidth: R,
                    borderLeftColor: "transparent", borderRightColor: "transparent", borderTopColor: color,
                    transformOrigin: `${half}px ${R}px`, transform: [{ rotate: `${i * seg}deg` }],
                  }}
                />
              );
            })}
            {/* nomi lungo il raggio */}
            {n >= 2 && names.map((name, i) => (
              <View
                key={`t${i}`}
                style={{
                  position: "absolute", left: R, top: R - 11, width: R - 10, height: 22, justifyContent: "center",
                  transformOrigin: "0px 11px", transform: [{ rotate: `${i * seg - 90}deg` }],
                }}
              >
                <Text numberOfLines={1} style={{ textAlign: "right", color: "#fff", fontWeight: "900", fontSize, textShadowColor: "rgba(0,0,0,0.45)", textShadowRadius: 2, paddingLeft: 26 }}>
                  {name}
                </Text>
              </View>
            ))}
          </Animated.View>
          {/* bordo */}
          <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, width: size, height: size, borderRadius: R, borderWidth: 6, borderColor: "#111827" }} />
          {/* perno */}
          <View style={{ position: "absolute", left: R - 24, top: R - 24, width: 48, height: 48, borderRadius: 24, backgroundColor: "#111827", alignItems: "center", justifyContent: "center", borderWidth: 3, borderColor: "#fff" }}>
            <Text style={{ color: "#fff", fontWeight: "900", fontSize: 11 }}>{spinning ? "…" : "GIRA"}</Text>
          </View>
        </View>
      </Pressable>
    </View>
  );
}
