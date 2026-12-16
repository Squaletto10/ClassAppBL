// Aeroplanino: tocca per far salire l'aeroplanino di carta e passa tra le matite.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Dimensions, FlatList, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { apiFetch, useAuth } from "@/src/api";
import { useI18n } from "@/src/i18n";
import { radius, spacing, useTheme } from "@/src/theme";

const GAME = "volo";
const GAME_H = 460;
const DESK_H = 46;           // banco in basso
const PLAY_H = GAME_H - DESK_H;
const PLANE_X = 80;
const PLANE_R = 13;          // raggio della "hitbox"
const GRAVITY = 1500;        // px/s²
const FLAP = -430;           // px/s
const MAX_FALL = 620;
const COL_W = 54;
const GAP = 160;           // varco iniziale tra le matite
const MIN_GAP = 96;        // varco più stretto possibile
const SPACING = 210;         // distanza tra le colonne
const START_SPEED = 150;     // px/s
const MAX_SPEED = 330;

type Col = { x: number; gapY: number; gap: number; passed: boolean; id: number };
type Phase = "ready" | "playing" | "over";

export default function Aeroplanino() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const W = Math.min(Dimensions.get("window").width - spacing.lg * 2, 420);

  const [phase, setPhase] = useState<Phase>("ready");
  const phaseRef = useRef<Phase>("ready");
  const yRef = useRef(PLAY_H / 2);
  const vyRef = useRef(0);
  const colsRef = useRef<Col[]>([]);
  const scoreRef = useRef(0);
  const idRef = useRef(0);
  const [, setFrame] = useState(0);
  const [best, setBest] = useState(0);
  const [board, setBoard] = useState<any[]>([]);
  const [newRecord, setNewRecord] = useState(false);

  const setPh = (p: Phase) => { phaseRef.current = p; setPhase(p); };

  const loadBoard = useCallback(async () => {
    try {
      const r = await apiFetch(`/scores?game=${GAME}`);
      setBoard(r.leaderboard || []);
      const mine = (r.leaderboard || []).find((s: any) => s.user_id === user?.id);
      setBest(mine ? mine.score : 0);
    } catch {}
  }, [user?.id]);
  useFocusEffect(useCallback(() => { loadBoard(); }, [loadBoard]));

  // più punti fai, più il varco si stringe
  const gapFor = (score: number) => Math.max(MIN_GAP, GAP - score * 3);
  const newCol = (x: number): Col => {
    const gap = gapFor(scoreRef.current);
    return { x, gap, gapY: 60 + Math.random() * (PLAY_H - gap - 120), passed: false, id: idRef.current++ };
  };

  const reset = () => {
    yRef.current = PLAY_H / 2; vyRef.current = 0; scoreRef.current = 0;
    colsRef.current = [];
    for (let i = 0; i < 3; i++) {
      colsRef.current.push(newCol(W + 60 + i * SPACING));
    }
    setNewRecord(false);
  };

  const submitScore = useCallback(async (final: number) => {
    if (final <= 0) return;
    try {
      const r = await apiFetch("/scores", { method: "POST", body: JSON.stringify({ score: final, game: GAME }) });
      setBest(r.personal_best); loadBoard();
    } catch {}
  }, [loadBoard]);

  const crash = useCallback(() => {
    setPh("over");
    const s = scoreRef.current;
    if (s > best) setNewRecord(true);
    submitScore(s);
  }, [best, submitScore]);

  const tap = () => {
    if (phaseRef.current === "ready") { reset(); setPh("playing"); vyRef.current = FLAP; return; }
    if (phaseRef.current === "playing") { vyRef.current = FLAP; return; }
  };

  // barra spaziatrice sul computer
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Space" || e.code === "ArrowUp") { e.preventDefault(); tap(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ciclo di gioco
  useEffect(() => {
    if (phase !== "playing") return;
    let raf = 0;
    let last = 0;
    const step = (ts: number) => {
      if (!last) last = ts;
      const dt = Math.min((ts - last) / 1000, 0.04);
      last = ts;
      const speed = Math.min(START_SPEED + scoreRef.current * 6, MAX_SPEED); // sempre più veloce

      vyRef.current = Math.min(vyRef.current + GRAVITY * dt, MAX_FALL);
      yRef.current += vyRef.current * dt;
      if (yRef.current < PLANE_R) { yRef.current = PLANE_R; vyRef.current = 0; }

      for (const c of colsRef.current) {
        c.x -= speed * dt;
        if (!c.passed && c.x + COL_W < PLANE_X - PLANE_R) { c.passed = true; scoreRef.current += 1; }
      }
      const first = colsRef.current[0];
      if (first && first.x < -COL_W) {
        colsRef.current.shift();
        const lastCol = colsRef.current[colsRef.current.length - 1];
        colsRef.current.push(newCol(lastCol.x + SPACING));
      }

      // collisioni
      let hit = yRef.current + PLANE_R >= PLAY_H;
      for (const c of colsRef.current) {
        const nx = Math.max(c.x, Math.min(PLANE_X, c.x + COL_W));
        if (Math.abs(nx - PLANE_X) < PLANE_R) {
          if (yRef.current - PLANE_R * 0.8 < c.gapY || yRef.current + PLANE_R * 0.8 > c.gapY + c.gap) hit = true;
        }
      }
      setFrame((f) => f + 1);
      if (hit) { if (yRef.current > PLAY_H - PLANE_R) yRef.current = PLAY_H - PLANE_R; crash(); return; }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [phase, crash]);

  const angle = Math.max(-25, Math.min(70, vyRef.current / 8));
  const score = scoreRef.current;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface }} contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xl }}>
      <View style={{ padding: spacing.lg, gap: spacing.xs }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <Text testID="score-display" style={{ color: colors.onSurface, fontSize: 16, fontWeight: "800" }}>{t("score")}: {score}</Text>
          <Text style={{ color: colors.brandPrimary, fontSize: 16, fontWeight: "800" }}>🏅 {t("best")}: {best}</Text>
        </View>
      </View>

      <Pressable
        testID="volo-canvas"
        onPressIn={tap}
        style={{ alignSelf: "center", width: W, height: GAME_H, backgroundColor: "#24463A", borderRadius: radius.lg, overflow: "hidden", borderWidth: 6, borderColor: "#8B5E34" }}
      >
        {/* scritte col gesso sulla lavagna */}
        <Text style={chalk(18, 24, 22, 0.13)}>3^BL</Text>
        <Text style={chalk(W - 150, 70, 16, 0.1)}>a² + b² = c²</Text>
        <Text style={chalk(30, 250, 15, 0.09)}>E = mc²</Text>
        <Text style={chalk(W - 120, 300, 14, 0.09)}>∫ f(x) dx</Text>

        {/* matite: dall'alto verso il basso e dal basso verso l'alto */}
        {colsRef.current.map((c) => (
          <React.Fragment key={c.id}>
            <Pencil x={c.x} top={0} height={c.gapY} tipDown />
            <Pencil x={c.x} top={c.gapY + c.gap} height={PLAY_H - c.gapY - c.gap} />
          </React.Fragment>
        ))}

        {/* banco */}
        <View style={{ position: "absolute", left: 0, right: 0, top: PLAY_H, height: DESK_H, backgroundColor: "#B07A45" }}>
          <View style={{ height: 6, backgroundColor: "#C9925A" }} />
        </View>

        {/* aeroplanino */}
        <View
          style={{
            position: "absolute", left: PLANE_X - 20, top: yRef.current - 13,
            transform: [{ rotate: `${phase === "ready" ? -8 : angle}deg` }],
          }}
        >
          <PaperPlane />
        </View>

        {/* punteggio grande */}
        {phase === "playing" && (
          <Text style={{ position: "absolute", top: 14, left: 0, right: 0, textAlign: "center", color: "#fff", fontSize: 42, fontWeight: "900", opacity: 0.9 }}>{score}</Text>
        )}

        {phase === "ready" && (
          <View pointerEvents="none" style={[overlay, { justifyContent: "flex-start", paddingTop: 50 }]}>
            <Text style={{ color: "#fff", fontSize: 30, fontWeight: "900" }}>Aeroplanino</Text>
            <Text style={{ color: "#E5F2EA", fontSize: 15, marginTop: 8, textAlign: "center", paddingHorizontal: 24 }}>
              Tocca per salire e passa tra le matite.{Platform.OS === "web" ? "\nSul computer puoi usare la barra spaziatrice." : ""}
            </Text>
            <View style={{ marginTop: spacing.lg, backgroundColor: colors.brandPrimary, paddingHorizontal: spacing.xl, paddingVertical: spacing.md, borderRadius: radius.pill }}>
              <Text style={{ color: colors.onBrandPrimary, fontWeight: "800", fontSize: 16 }}>{t("tapToStart")}</Text>
            </View>
          </View>
        )}

        {phase === "over" && (
          <View style={[overlay, { backgroundColor: "rgba(0,0,0,0.55)" }]}>
            <Text style={{ color: "#fff", fontSize: 30, fontWeight: "900" }}>{t("gameOver")}</Text>
            <Text style={{ color: "#fff", fontSize: 44, fontWeight: "900", marginVertical: 6 }}>{score}</Text>
            {newRecord && <Text style={{ color: "#FDE68A", fontSize: 16, fontWeight: "800" }}>🎉 Nuovo record!</Text>}
            <Pressable
              testID="volo-retry"
              onPress={() => { reset(); setPh("ready"); }}
              style={{ marginTop: spacing.lg, backgroundColor: colors.brandPrimary, paddingHorizontal: spacing.xl, paddingVertical: spacing.md, borderRadius: radius.pill }}
            >
              <Text style={{ color: colors.onBrandPrimary, fontWeight: "800" }}>{t("tryAgain")}</Text>
            </Pressable>
          </View>
        )}
      </Pressable>

      <View style={{ padding: spacing.lg, gap: spacing.sm }}>
        <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "800" }}>🏆 {t("leaderboard")}</Text>
        {board.length === 0 && <Text style={{ color: colors.onSurfaceSecondary }}>Ancora nessun punteggio: inizia tu!</Text>}
        <FlatList
          data={board.slice(0, 10)}
          keyExtractor={(x) => x.user_id}
          scrollEnabled={false}
          ItemSeparatorComponent={() => <View style={{ height: spacing.xs }} />}
          renderItem={({ item, index }) => (
            <View style={{ flexDirection: "row", alignItems: "center", padding: spacing.sm, backgroundColor: colors.surfaceSecondary, borderRadius: radius.md }}>
              <Text style={{ color: colors.brandPrimary, fontWeight: "900", width: 36 }}>{["🥇", "🥈", "🥉"][index] || `#${index + 1}`}</Text>
              <Text style={{ color: colors.onSurface, flex: 1, fontWeight: "700" }}>{item.name}</Text>
              <Text style={{ color: colors.onSurface, fontWeight: "900" }}>{item.score}</Text>
            </View>
          )}
        />
      </View>
    </ScrollView>
  );
}

const overlay = {
  position: "absolute" as const, top: 0, bottom: 0, left: 0, right: 0,
  alignItems: "center" as const, justifyContent: "center" as const,
};

function chalk(left: number, top: number, size: number, opacity: number) {
  return { position: "absolute" as const, left, top, fontSize: size, color: "#fff", opacity, fontWeight: "700" as const };
}

// Matita: corpo giallo, punta (legno + mina) verso il varco, gomma rosa dall'altra parte.
function Pencil({ x, top, height, tipDown }: { x: number; top: number; height: number; tipDown?: boolean }) {
  if (height <= 0) return null;
  const tip = Math.min(26, height);
  const eraser = Math.min(16, Math.max(0, height - tip));
  const body = Math.max(0, height - tip - eraser);
  const parts = [
    <View key="e" style={{ height: eraser, backgroundColor: "#F49AB0", borderRadius: 3 }}>
      <View style={{ position: "absolute", left: 0, right: 0, bottom: tipDown ? 0 : undefined, top: tipDown ? undefined : 0, height: 5, backgroundColor: "#B8BEC8" }} />
    </View>,
    <View key="b" style={{ height: body, flexDirection: "row" }}>
      <View style={{ flex: 1, backgroundColor: "#F6C445" }} />
      <View style={{ flex: 1, backgroundColor: "#F2B72C" }} />
      <View style={{ flex: 1, backgroundColor: "#E6A51E" }} />
    </View>,
    <View key="t" style={{ height: tip, alignItems: "center", flexDirection: tipDown ? "column" : "column-reverse" }}>
      <View style={{ width: COL_W, height: tip * 0.6, backgroundColor: "#F1D3A6" }} />
      <View style={{ width: COL_W * 0.35, height: tip * 0.4, backgroundColor: "#3F3F46", borderRadius: 2 }} />
    </View>,
  ];
  return (
    <View style={{ position: "absolute", left: x, top, width: COL_W, height }}>
      {tipDown ? parts : parts.reverse()}
    </View>
  );
}

// Aeroplanino di carta disegnato (uguale su iPhone, Android e computer).
function PaperPlane() {
  const tri = (h: number, w: number, color: string, extra: object = {}) => ({
    position: "absolute" as const, width: 0, height: 0,
    borderTopWidth: h, borderBottomWidth: h, borderLeftWidth: w,
    borderTopColor: "transparent", borderBottomColor: "transparent", borderLeftColor: color, ...extra,
  });
  return (
    <View style={{ width: 42, height: 26 }}>
      <View style={tri(13, 42, "#FFFFFF", { left: 0, top: 0 })} />
      <View style={tri(6, 30, "#CBD5E1", { left: 0, top: 14 })} />
      <View style={{ position: "absolute", left: 2, top: 12.5, width: 38, height: 1.5, backgroundColor: "#94A3B8" }} />
    </View>
  );
}
