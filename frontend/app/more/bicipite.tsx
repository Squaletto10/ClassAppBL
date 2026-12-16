// Bicipite: tocca velocemente per fare i curl col manubrio.
// Ogni ripetizione aggiunge kg (senza limite) e fa crescere il bicipite. Hai 60 secondi, e col tempo il braccio si stanca.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Dimensions, FlatList, Platform, Pressable, ScrollView, Text, View, ViewStyle } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { apiFetch, useAuth } from "@/src/api";
import { useI18n } from "@/src/i18n";
import { radius, spacing, useTheme } from "@/src/theme";

const GAME = "bicipite";
const GAME_H = 470;
const DURATION = 60;      // secondi
const START_KG = 4;
const BIG_KG = 100;      // a 100 kg il bicipite è già enorme (ma si può andare oltre)
const KG_STEP = 4;        // kg in più a ogni ripetizione
const TOP = 140;          // angolo (gradi) per contare la ripetizione

// pelle
const SKIN_HI = "#F7CFAE";
const SKIN = "#E9B48C";
const SKIN_MID = "#D99D72";
const SKIN_SH = "#B97A52";
const VEIN = "rgba(120,80,140,0.45)";

type Phase = "ready" | "playing" | "over";

export default function Bicipite() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const W = Math.min(Dimensions.get("window").width - spacing.lg * 2, 420);

  const [phase, setPhase] = useState<Phase>("ready");
  const phaseRef = useRef<Phase>("ready");
  const angRef = useRef(0);          // 0 = braccio disteso, 140 = curl completo
  const velRef = useRef(0);
  const kgRef = useRef(START_KG);
  const repsRef = useRef(0);
  const loweringRef = useRef(false); // dopo una ripetizione il braccio torna giù
  const flashRef = useRef(0);        // scritta "+2 kg"
  const timeRef = useRef(DURATION);
  const bonusRef = useRef(0);       // kg regalati dal trucco
  const hackRef = useRef(false);     // l'ultimo "+kg" è venuto dal trucco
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

  const reset = () => {
    angRef.current = 0; velRef.current = 0; kgRef.current = START_KG; bonusRef.current = 0; repsRef.current = 0;
    loweringRef.current = false; flashRef.current = 0; timeRef.current = DURATION;
    setNewRecord(false); setFrame((f) => f + 1);
  };

  const finish = useCallback(async () => {
    setPh("over");
    const kg = kgRef.current + bonusRef.current;
    if (repsRef.current === 0 && bonusRef.current === 0) return;
    if (kg > best) setNewRecord(true);
    try {
      const r = await apiFetch("/scores", { method: "POST", body: JSON.stringify({ score: kg, game: GAME }) });
      setBest(r.personal_best); loadBoard();
    } catch {}
  }, [best, loadBoard]);

  const fatigue = () => 1 - (DURATION - timeRef.current) / DURATION; // 1 → 0

  const tap = () => {
    if (phaseRef.current === "ready") { reset(); setPh("playing"); }
    if (phaseRef.current !== "playing" || loweringRef.current) return;
    // più è pesante e più sei stanco, meno sale a ogni tocco
    const stamina = 0.65 + 0.35 * fatigue();
    velRef.current += (215 * stamina) / (1 + kgRef.current / 55);
  };

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Space" || e.code === "ArrowUp") { e.preventDefault(); if (!e.repeat) tap(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    if (phase !== "playing") return;
    let raf = 0, last = 0;
    const step = (ts: number) => {
      if (!last) last = ts;
      const dt = Math.min((ts - last) / 1000, 0.05);
      last = ts;
      timeRef.current -= dt;
      flashRef.current = Math.max(0, flashRef.current - dt);

      if (loweringRef.current) {
        // discesa controllata (eccentrica)
        angRef.current -= 360 * dt;
        if (angRef.current <= 8) { angRef.current = 8; loweringRef.current = false; velRef.current = 0; }
      } else {
        const gravity = 210 + kgRef.current * 3.6;     // il peso tira giù
        velRef.current -= gravity * dt;
        velRef.current *= Math.pow(0.25, dt);           // attrito
        angRef.current += velRef.current * dt;
        if (angRef.current < 0) { angRef.current = 0; velRef.current = 0; }
        if (angRef.current >= TOP) {
          angRef.current = TOP;
          repsRef.current += 1;
          kgRef.current += KG_STEP;
          flashRef.current = 0.8;
          hackRef.current = false;
          loweringRef.current = true;
        }
      }
      setFrame((f) => f + 1);
      if (timeRef.current <= 0) { timeRef.current = 0; finish(); return; }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [phase, finish]);

  // ---------------- disegno ----------------
  const kg = kgRef.current + bonusRef.current;   // kg mostrati (con il trucco)
  const ang = angRef.current;
  const playing = phase === "playing";
  const g = Math.min((kg - START_KG) / (BIG_KG - START_KG), 1) + Math.min(Math.max(kg - BIG_KG, 0) / 150, 0.4);          // 0 → 1: crescita muscolare
  const contraction = ang / TOP;                        // 0 → 1
  const tired = playing && timeRef.current < DURATION * 0.55;
  const strain = playing ? Math.min(1, contraction * 1.3) : 0;

  const sx = W * 0.5, sy = 170;                         // spalla
  const UPPER = 116, FORE = 112;
  const ex = sx, ey = sy + UPPER;                       // gomito
  const armW = 36 + g * 22;
  const bicW = 34 + g * 84 + contraction * (12 + g * 10);
  const bicH = 70 + g * 52 + contraction * (8 + g * 8);
  const delt = 52 + g * 38;
  const plate = Math.min(38 + kg * 0.62, 100);
  const secs = Math.ceil(timeRef.current);
  const headX = sx - 70, headY = sy - 120;
  const rad = (ang * Math.PI) / 180;
  const handX = ex + (FORE - 10) * Math.sin(rad), handY = ey + (FORE - 10) * Math.cos(rad);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface }} contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xl }}>
      <View style={{ padding: spacing.lg, flexDirection: "row", justifyContent: "space-between" }}>
        <Text testID="bici-score" style={{ color: colors.onSurface, fontSize: 16, fontWeight: "800" }}>🏋️ {kg} kg · {repsRef.current} rip.</Text>
        <Text style={{ color: colors.brandPrimary, fontSize: 16, fontWeight: "800" }}>🏅 {t("best")}: {best} kg</Text>
      </View>

      <Pressable
        testID="bici-canvas"
        onPressIn={tap}
        style={{ alignSelf: "center", width: W, height: GAME_H, borderRadius: radius.lg, overflow: "hidden", backgroundColor: "#111827" }}
      >
        {/* ---- palestra ---- */}
        <LinearGradient colors={["#3A4253", "#262C38"]} style={abs(0, 0, W, GAME_H - 64)} />
        {/* specchio */}
        <LinearGradient
          colors={["rgba(203,213,225,0.22)", "rgba(148,163,184,0.08)"]}
          start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
          style={[abs(W * 0.06, 36, W * 0.88, 250), { borderWidth: 3, borderColor: "#6B7280", borderRadius: 4 }]}
        />
        <View style={[abs(W * 0.22, 40, 18, 240), { backgroundColor: "rgba(255,255,255,0.07)", transform: [{ skewX: "-20deg" }] }]} />
        <View style={[abs(W * 0.3, 40, 7, 240), { backgroundColor: "rgba(255,255,255,0.05)", transform: [{ skewX: "-20deg" }] }]} />
        <Text style={{ position: "absolute", right: 16, top: 10, color: "#F59E0B", fontWeight: "900", fontSize: 14, letterSpacing: 2, textShadowColor: "#F59E0B", textShadowRadius: 8 }}>GYM 3^BL</Text>
        {/* rastrelliera dei manubri */}
        <View style={[abs(10, GAME_H - 118, W - 20, 10), { backgroundColor: "#1F2937", borderRadius: 3 }]} />
        {Array.from({ length: Math.floor((W - 30) / 34) }).map((_, i) => (
          <View key={i} style={[abs(18 + i * 34, GAME_H - 136, 22, 22), { borderRadius: 11, backgroundColor: "#0B0F17", borderWidth: 2, borderColor: "#4B5563" }]} />
        ))}
        <View style={[abs(14, GAME_H - 108, 8, 44), { backgroundColor: "#1F2937" }]} />
        <View style={[abs(W - 22, GAME_H - 108, 8, 44), { backgroundColor: "#1F2937" }]} />
        {/* pavimento in gomma */}
        <LinearGradient colors={["#1F2229", "#0E1015"]} style={abs(0, GAME_H - 64, W, 64)} />
        {[0.2, 0.45, 0.7].map((p) => <View key={p} style={abs(W * p, GAME_H - 64, 2, 64)}><View style={{ flex: 1, backgroundColor: "#2A2E37" }} /></View>)}

        {/* timer */}
        {playing && (
          <View style={[abs(12, 10, 92, 40), { backgroundColor: "rgba(0,0,0,0.45)", borderRadius: 12, alignItems: "center", justifyContent: "center" }]}>
            <Text style={{ color: secs <= 10 ? "#F87171" : "#fff", fontSize: 24, fontWeight: "900", fontVariant: ["tabular-nums"] }}>
              {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}
            </Text>
          </View>
        )}

        {/* ---- corpo ---- */}
        {/* trapezio / collo */}
        <View style={[abs(headX + 8, headY + 54, 46, 46), { backgroundColor: SKIN_MID, borderRadius: 14 }]} />
        <View style={[abs(sx - 112 - g * 6, sy - 40, 150 + g * 10, 44), { backgroundColor: SKIN, borderTopLeftRadius: 40, borderTopRightRadius: 40 }]} />
        {/* canottiera */}
        <LinearGradient
          colors={["#4B5563", "#2B313B"]}
          start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
          style={[abs(sx - 118 - g * 8, sy - 22, 132 + g * 8, GAME_H - (sy - 22) - 40), { borderTopLeftRadius: 30, borderTopRightRadius: 18 }]}
        >
          {/* scollo */}
          <View style={{ position: "absolute", left: 30 + g * 4, top: -10, width: 58, height: 34, borderBottomLeftRadius: 30, borderBottomRightRadius: 30, backgroundColor: SKIN }} />
          {/* pettorale (ombra) */}
          <View style={{ position: "absolute", left: 16, top: 70, width: 100 + g * 8, height: 4, borderRadius: 2, backgroundColor: "rgba(0,0,0,0.25)" }} />
          <Text style={{ position: "absolute", left: 4, top: 86, width: 82, textAlign: "center", color: "#FACC15", fontSize: 17, fontWeight: "900", fontStyle: "italic", letterSpacing: 1, lineHeight: 21 }}>
            YEAH{"\n"}BUDDY!
          </Text>
        </LinearGradient>

        {/* testa */}
        <Head x={headX} y={headY} strain={strain} tired={tired} happy={phase === "over"} />

        {/* ---- braccio ---- */}
        {/* tricipite (dietro) */}
        <LinearGradient colors={[SKIN_MID, SKIN_SH]} start={{ x: 1, y: 0 }} end={{ x: 0, y: 0 }}
          style={[abs(sx - armW / 2 - 8 - g * 6, sy + 4, armW * 0.75 + g * 6, UPPER - 6), { borderRadius: 30 }]} />
        {/* braccio */}
        <LinearGradient colors={[SKIN_MID, SKIN, SKIN_MID]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}
          style={[abs(sx - armW / 2, sy - 6, armW, UPPER + 20), { borderRadius: armW / 2 }]} />
        {/* bicipite */}
        <LinearGradient colors={[SKIN_HI, SKIN, SKIN_SH]} start={{ x: 0.3, y: 0.1 }} end={{ x: 0.9, y: 1 }}
          style={[abs(sx + armW / 2 - bicW * 0.62, sy + 14 - g * 18 + (1 - contraction) * 8, bicW, bicH), { borderRadius: bicW, borderTopRightRadius: bicW * (1.1 - contraction * 0.4) }]}>
          {/* riflesso */}
          <View style={{ position: "absolute", left: bicW * 0.3, top: bicH * 0.14, width: bicW * 0.3, height: bicH * 0.28, borderRadius: 30, backgroundColor: "rgba(255,255,255,0.35)" }} />
          {/* vena */}
          {kg >= 16 && (
            <View style={{ position: "absolute", left: bicW * 0.42, top: bicH * 0.35, width: 3, height: bicH * 0.55, borderRadius: 2, backgroundColor: VEIN, transform: [{ rotate: "14deg" }] }} />
          )}
          {kg >= 56 && (
            <View style={{ position: "absolute", left: bicW * 0.28, top: bicH * 0.48, width: 3, height: bicH * 0.4, borderRadius: 2, backgroundColor: VEIN, transform: [{ rotate: "32deg" }] }} />
          )}
          {kg >= 76 && (
            <View style={{ position: "absolute", left: bicW * 0.62, top: bicH * 0.2, width: 3.5, height: bicH * 0.45, borderRadius: 2, backgroundColor: VEIN, transform: [{ rotate: "-8deg" }] }} />
          )}
          {kg >= 34 && (
            <View style={{ position: "absolute", left: bicW * 0.55, top: bicH * 0.5, width: 2.5, height: bicH * 0.3, borderRadius: 2, backgroundColor: VEIN, transform: [{ rotate: "-22deg" }] }} />
          )}
        </LinearGradient>
        {/* deltoide */}
        <LinearGradient colors={[SKIN_HI, SKIN, SKIN_MID]} start={{ x: 0.2, y: 0 }} end={{ x: 0.8, y: 1 }}
          style={[abs(sx - delt / 2 - 2, sy - 30 - g * 4, delt, delt * 0.95), { borderRadius: delt / 2, borderBottomLeftRadius: delt * 0.3 }]}>
          <View style={{ position: "absolute", left: delt * 0.28, top: delt * 0.14, width: delt * 0.3, height: delt * 0.2, borderRadius: 20, backgroundColor: "rgba(255,255,255,0.3)" }} />
        </LinearGradient>

        {/* avambraccio + manubrio: ruota attorno al gomito */}
        <View style={{
          position: "absolute", left: ex - 22, top: ey - 18, width: 44, height: FORE + plate,
          transformOrigin: "50% 18px", transform: [{ rotate: `${-ang}deg` }],
        }}>
          {/* gomito */}
          <View style={[abs(4, 0, 36, 36), { borderRadius: 18, backgroundColor: SKIN_MID }]} />
          {/* avambraccio affusolato */}
          <LinearGradient colors={[SKIN_MID, SKIN, SKIN_SH]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}
            style={[abs(5, 8, 34, FORE - 10), { borderRadius: 17, borderBottomLeftRadius: 12, borderBottomRightRadius: 12 }]} />
          {/* muscolo dell'avambraccio */}
          <LinearGradient colors={[SKIN_HI, SKIN]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
            style={[abs(2 - g * 8, 14, 26 + g * 16, 50 + g * 14), { borderRadius: 20 }]} />
          {kg >= 24 && <View style={[abs(20, 40, 2.5, 50), { backgroundColor: VEIN, borderRadius: 2, transform: [{ rotate: "-6deg" }] }]} />}
          {/* polso */}
          <View style={[abs(9, FORE - 12, 26, 14), { backgroundColor: SKIN_MID, borderRadius: 5 }]} />

          {/* manubrio visto di lato: spessore + disco */}
          <View style={[abs(22 - plate / 2 + 5, FORE + 8 - plate / 2 + 4, plate, plate), { borderRadius: plate / 2, backgroundColor: "#06080C" }]} />
          <LinearGradient colors={["#5B6472", "#1E242E", "#0D1117"]} start={{ x: 0.2, y: 0 }} end={{ x: 0.8, y: 1 }}
            style={[abs(22 - plate / 2, FORE + 8 - plate / 2, plate, plate), { borderRadius: plate / 2, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: "#7B8494" }]}>
            <View style={{ width: plate * 0.72, height: plate * 0.72, borderRadius: plate, borderWidth: 2, borderColor: "rgba(255,255,255,0.12)" }} />
          </LinearGradient>
          {/* pugno chiuso sull'impugnatura */}
          <LinearGradient colors={[SKIN_HI, SKIN_MID]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
            style={[abs(5, FORE - 8, 34, 26), { borderRadius: 11 }]}>
            {[0, 1, 2].map((i) => <View key={i} style={{ position: "absolute", left: 9 + i * 8, top: 4, width: 1.5, height: 14, backgroundColor: "rgba(120,70,40,0.35)" }} />)}
          </LinearGradient>
        </View>

        {/* cartellino con i kg del manubrio */}
        <View style={[abs(handX - 34, handY + plate / 2 + 4, 68, 22), { alignItems: "center", justifyContent: "center", borderRadius: 11, backgroundColor: "rgba(0,0,0,0.6)" }]}>
          <Text style={{ color: "#FACC15", fontWeight: "900", fontSize: 13 }}>{kg} kg</Text>
        </View>

        {/* +2 kg */}
        {flashRef.current > 0 && (
          <Text style={{ position: "absolute", left: sx + 30, top: sy - 40 - (0.8 - flashRef.current) * 50, color: "#FBBF24", fontSize: 26, fontWeight: "900", opacity: Math.min(1, flashRef.current * 2), textShadowColor: "rgba(0,0,0,0.6)", textShadowRadius: 4 }}>
            {hackRef.current ? "+250 kg 🤫" : `+${KG_STEP} kg`}
          </Text>
        )}

        {/* barra della forza */}
        {playing && (
          <View style={[abs(W - 30, 60, 16, 210), { borderRadius: 8, backgroundColor: "rgba(255,255,255,0.15)", overflow: "hidden" }]}>
            <View style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: `${contraction * 100}%`, backgroundColor: ang > 110 ? "#22C55E" : "#F59E0B" }} />
          </View>
        )}
        {tired && <Text style={{ position: "absolute", left: 14, top: 54, color: "#93C5FD", fontSize: 13, fontWeight: "800" }}>Braccio stanco…</Text>}

        {/* trucco segreto: tocca il timer in alto a sinistra = +250 kg 🤫 */}
        {playing && (
          <Pressable
            testID="bici-secret"
            onPressIn={() => {
              bonusRef.current += 250;   // non pesa davvero: il braccio continua a sollevare
              flashRef.current = 1.2;
              hackRef.current = true;
              setFrame((f) => f + 1);
            }}
            style={abs(0, 0, 110, 60)}
          />
        )}

        {phase === "ready" && (
          <View pointerEvents="none" style={[overlay, { backgroundColor: "rgba(15,23,42,0.62)" }]}>
            <Text style={{ color: "#fff", fontSize: 30, fontWeight: "900" }}>💪 Bicipite</Text>
            <Text style={{ color: "#E2E8F0", fontSize: 15, marginTop: 8, textAlign: "center", paddingHorizontal: 24 }}>
              Tocca velocissimo per fare i curl.{"\n"}Ogni ripetizione: +{KG_STEP} kg e il bicipite cresce.{"\n"}Quanti kg sollevi in 1 minuto? Il braccio si stanca!
            </Text>
            <View style={{ marginTop: spacing.lg, backgroundColor: colors.brandPrimary, paddingHorizontal: spacing.xl, paddingVertical: spacing.md, borderRadius: radius.pill }}>
              <Text style={{ color: colors.onBrandPrimary, fontWeight: "800", fontSize: 16 }}>{t("tapToStart")}</Text>
            </View>
          </View>
        )}

        {phase === "over" && (
          <View style={[overlay, { backgroundColor: "rgba(0,0,0,0.6)" }]}>
            <Text style={{ color: "#FACC15", fontSize: 24, fontWeight: "900", fontStyle: "italic" }}>{kg >= BIG_KG ? "🏆 YEAH BUDDY!" : "LIGHTWEIGHT, BABY!"}</Text>
            <Text style={{ color: "#fff", fontSize: 48, fontWeight: "900", marginTop: 4 }}>{kg} kg</Text>
            <Text style={{ color: "#E2E8F0", fontSize: 16 }}>{repsRef.current} ripetizioni</Text>
            {newRecord && <Text style={{ color: "#FDE68A", fontSize: 16, fontWeight: "800", marginTop: 6 }}>🎉 Nuovo record!</Text>}
            <Pressable
              testID="bici-retry"
              onPress={() => { reset(); setPh("ready"); }}
              style={{ marginTop: spacing.lg, backgroundColor: colors.brandPrimary, paddingHorizontal: spacing.xl, paddingVertical: spacing.md, borderRadius: radius.pill }}
            >
              <Text style={{ color: colors.onBrandPrimary, fontWeight: "800" }}>{t("tryAgain")}</Text>
            </Pressable>
          </View>
        )}
      </Pressable>

      <View style={{ padding: spacing.lg, gap: spacing.sm }}>
        <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "800" }}>🏆 {t("leaderboard")} (kg)</Text>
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
              <Text style={{ color: colors.onSurface, fontWeight: "900" }}>{item.score} kg</Text>
            </View>
          )}
        />
      </View>
    </ScrollView>
  );
}

// Testa disegnata, girata verso destra: sopracciglia, occhi e bocca cambiano con lo sforzo.
function Head({ x, y, strain, tired, happy }: { x: number; y: number; strain: number; tired: boolean; happy: boolean }) {
  const S = 66;
  const browTilt = 8 + strain * 16;
  const eyeH = 6 - strain * 4;
  return (
    <View style={abs(x, y, S + 10, S + 14)}>
      {/* orecchio */}
      <View style={[abs(10, 30, 14, 20), { borderRadius: 8, backgroundColor: SKIN_MID }]} />
      {/* viso */}
      <LinearGradient colors={[SKIN_HI, SKIN, SKIN_MID]} start={{ x: 0.7, y: 0.1 }} end={{ x: 0.1, y: 1 }}
        style={[abs(14, 6, S - 6, S + 4), { borderRadius: S / 2, borderBottomRightRadius: S * 0.35, borderBottomLeftRadius: S * 0.45 }]} />
      {/* mascella */}
      <View style={[abs(30, S - 12, S - 26, 20), { borderRadius: 10, backgroundColor: SKIN }]} />
      {/* capelli rasati */}
      <View style={[abs(12, 2, S - 4, 24), { borderTopLeftRadius: 30, borderTopRightRadius: 30, borderBottomLeftRadius: 8, backgroundColor: "#2B1D14" }]} />
      <View style={[abs(12, 18, 16, 16), { borderBottomLeftRadius: 10, backgroundColor: "#2B1D14" }]} />
      {/* sopracciglio */}
      <View style={[abs(S - 22, 26, 16, 4), { borderRadius: 2, backgroundColor: "#2B1D14", transform: [{ rotate: `${browTilt}deg` }] }]} />
      {/* occhio */}
      <View style={[abs(S - 18, 34 + (6 - eyeH) / 2, 7, Math.max(2, eyeH)), { borderRadius: 4, backgroundColor: "#1F2937" }]} />
      {/* naso */}
      <View style={[abs(S + 2, 36, 10, 14), { borderTopRightRadius: 6, borderBottomRightRadius: 8, borderBottomLeftRadius: 4, backgroundColor: SKIN_MID }]} />
      {/* bocca */}
      {happy ? (
        <View style={[abs(S - 16, 54, 20, 9), { borderBottomLeftRadius: 10, borderBottomRightRadius: 10, backgroundColor: "#7F1D1D" }]} />
      ) : strain > 0.35 ? (
        <View style={[abs(S - 18, 53, 22, 9), { borderRadius: 3, backgroundColor: "#F8FAFC", borderWidth: 1.5, borderColor: "#7F1D1D" }]}>
          <View style={{ position: "absolute", left: 0, right: 0, top: 3, height: 1, backgroundColor: "#CBD5E1" }} />
        </View>
      ) : (
        <View style={[abs(S - 14, 56, 16, 3), { borderRadius: 2, backgroundColor: "#7F1D1D" }]} />
      )}
      {/* rossore da sforzo */}
      {strain > 0.5 && <View style={[abs(S - 30, 42, 18, 10), { borderRadius: 6, backgroundColor: "rgba(239,68,68,0.3)" }]} />}
      {/* sudore */}
      {tired && (
        <>
          <View style={[abs(S - 34, 14, 7, 10), { borderRadius: 5, borderTopLeftRadius: 1, backgroundColor: "#93C5FD", transform: [{ rotate: "45deg" }] }]} />
          <View style={[abs(20, 44, 6, 9), { borderRadius: 5, borderTopLeftRadius: 1, backgroundColor: "#93C5FD", transform: [{ rotate: "45deg" }] }]} />
        </>
      )}
    </View>
  );
}

function abs(left: number, top: number, width: number, height: number): ViewStyle {
  return { position: "absolute", left, top, width, height };
}

const overlay = {
  position: "absolute" as const, top: 0, bottom: 0, left: 0, right: 0,
  alignItems: "center" as const, justifyContent: "center" as const,
};
