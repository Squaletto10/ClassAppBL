// Corri in classe: lo studente in ritardo corre da solo, tu tocchi a tempo di musica per saltare (anche doppio salto). 6 livelli.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, Text, useWindowDimensions, View, ViewStyle } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { apiFetch, useAuth } from "@/src/api";
import { build, DT, Level, LEVELS, newRun, Obj, PH, PW, step } from "@/src/corsaEngine";
import { lineAt, pauseSong, playSong, resumeSong, setMix, songTime, stopSong } from "@/src/corsaMusic";
import { Button } from "@/src/ui";
import { radius, spacing, useTheme } from "@/src/theme";

const GAME = "corsa";
const H = 340;
const FLOOR = 64;                 // altezza del pavimento
const PX = 62;                    // posizione del giocatore sullo schermo
type Save = Record<number, { best: number; stars: boolean[] }>;
type Phase = "menu" | "play" | "dead" | "won";

const points = (s: Save) => LEVELS.reduce((n, l) => n + (s[l.id] ? s[l.id].best + s[l.id].stars.filter(Boolean).length * 50 : 0), 0);

export default function Corsa() {
  const { colors } = useTheme();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const W = Math.min(width - spacing.lg * 2, 640);

  const [phase, setPhase] = useState<Phase>("menu");
  const [level, setLevel] = useState<Level>(LEVELS[0]);
  const [save, setSave] = useState<Save>({});
  const saveRef = useRef<Save>({});
  const [board, setBoard] = useState<any[]>([]);
  const [tries, setTries] = useState(1);
  const [, setFrame] = useState(0);
  const run = useRef(newRun());
  const queued = useRef(false);
  const endedAt = useRef(0);
  const [music, setMusic] = useState(true);
  const [voice, setVoice] = useState(true);
  const built = useMemo(() => build(level), [level]);
  const key = `corsa.${user?.id}`;

  const loadBoard = useCallback(async () => {
    try { setBoard((await apiFetch(`/scores?game=${GAME}`)).leaderboard || []); } catch {}
  }, []);
  useFocusEffect(useCallback(() => {
    loadBoard();
    AsyncStorage.getItem(key).then((v) => { if (v) { const s = JSON.parse(v); saveRef.current = s; setSave(s); } }).catch(() => {});
    return () => { stopSong(); setPhase("menu"); };          // uscendo dalla schermata la partita si ferma
  }, [loadBoard, key]));

  const start = (l: Level, again = false) => {
    run.current = newRun(); queued.current = false;
    playSong(l.id, l.bpm, music, voice);
    setLevel(l); setTries((n) => (again ? n + 1 : 1)); setPhase("play");
  };

  const finish = useCallback((won: boolean) => {
    stopSong(); endedAt.current = Date.now();
    const r = run.current;
    const pct = won ? 100 : Math.min(99, Math.floor((r.x / built.length) * 100));
    const old = saveRef.current[level.id] || { best: 0, stars: [false, false, false] };
    // le stelle valgono solo se finisci il livello
    const next: Save = { ...saveRef.current, [level.id]: { best: Math.max(old.best, pct), stars: old.stars.map((s, i) => s || (won && r.stars[i])) } };
    const better = points(next) > points(saveRef.current);
    saveRef.current = next; setSave(next); setPhase(won ? "won" : "dead");
    if (better) {
      AsyncStorage.setItem(key, JSON.stringify(next)).catch(() => {});
      apiFetch("/scores", { method: "POST", body: JSON.stringify({ score: points(next), game: GAME }) }).then(loadBoard).catch(() => {});
    }
  }, [built, level, key, loadBoard]);

  useEffect(() => {
    if (phase !== "play") return;
    let raf = 0, last = 0, acc = 0, done = 0;
    const loop = (ts: number) => {
      const wall = last ? Math.min((ts - last) / 1000, 0.05) : 0;
      last = ts;
      // con l'audio attivo comanda la musica, altrimenti l'orologio dello schermo
      const st = songTime();
      const gap = st === null ? 0 : st - done;
      acc = st === null || Math.abs(gap) > 0.5 ? acc + wall : Math.max(0, gap);
      const r = run.current;
      while (acc >= DT && !r.dead && !r.won) {
        acc -= DT; done += DT;
        step(r, built, level.speed, queued.current);
        queued.current = false;
      }
      setFrame((f) => f + 1);
      if (r.dead || r.won) { finish(r.won); return; }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    const onHide = () => (document.hidden ? pauseSong() : resumeSong());
    if (Platform.OS === "web") document.addEventListener("visibilitychange", onHide);
    return () => { cancelAnimationFrame(raf); if (Platform.OS === "web") document.removeEventListener("visibilitychange", onHide); };
  }, [phase, built, level, finish]);

  const tap = () => {
    if (phase === "play") queued.current = true;
    else if (phase === "dead" && Date.now() - endedAt.current > 450) start(level, true);   // un tocco e si riparte
  };
  useEffect(() => {
    if (Platform.OS !== "web" || phase === "menu") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" && e.code !== "ArrowUp") return;
      e.preventDefault();
      if (!e.repeat) tap();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const toggles = (
    <View style={{ flexDirection: "row", gap: spacing.sm }}>
      <Toggle testID="corsa-music" label={music ? "🔊 Musica" : "🔇 Musica"} on={music} onPress={() => { setMusic(!music); setMix(!music, voice); }} />
      <Toggle testID="corsa-voice" label="🎤 Voce" on={voice && music} onPress={() => { setVoice(!voice); setMix(music, !voice); }} />
    </View>
  );

  const unlocked = (l: Level) => l.id === 1 || save[l.id - 1]?.best === 100;

  // ---------------- MENU ----------------
  if (phase === "menu") {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: colors.surface }} contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: insets.bottom + spacing.xxl }}>
        <Text style={{ color: colors.onSurface, fontSize: 22, fontWeight: "900" }}>Sei in ritardo: corri! 🔔</Text>
        <Text style={{ color: colors.muted }}>
          Tocca per saltare, tocca ancora in aria per il doppio salto. Finisci un livello per sbloccare il successivo e prendi le 3 stelle.
        </Text>
        <Text style={{ color: colors.muted }}>🎵 Segui la musica: ogni salto cade a tempo. In ogni livello c'è un pezzo della canzone delle avventure di Luca.</Text>
        {toggles}
        {LEVELS.map((l) => {
          const open = unlocked(l), s = save[l.id];
          return (
            <Pressable key={l.id} testID={`corsa-level-${l.id}`} disabled={!open} onPress={() => start(l)}
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: spacing.md, padding: spacing.md, borderRadius: radius.lg, backgroundColor: colors.surfaceSecondary, borderWidth: 1, borderColor: colors.border, opacity: !open ? 0.5 : pressed ? 0.8 : 1 })}>
              <View style={{ width: 52, height: 52, borderRadius: 14, backgroundColor: l.accent, alignItems: "center", justifyContent: "center" }}>
                <Text style={{ fontSize: 26 }}>{open ? l.emoji : "🔒"}</Text>
              </View>
              <View style={{ flex: 1, gap: 5 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                  <Text style={{ color: colors.onSurface, fontWeight: "900", fontSize: 16 }}>{l.id}. {l.name}</Text>
                  <Text style={{ fontSize: 13 }}>{[0, 1, 2].map((i) => <Text key={i} style={{ opacity: s?.stars[i] ? 1 : 0.2 }}>⭐</Text>)}</Text>
                </View>
                <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.border, overflow: "hidden" }}>
                  <View style={{ width: `${s?.best || 0}%`, height: "100%", backgroundColor: l.accent }} />
                </View>
                <Text style={{ color: colors.muted, fontSize: 12 }}>{open ? `${s?.best || 0}% completato` : `Finisci prima "${LEVELS[l.id - 2].name}"`}</Text>
              </View>
            </Pressable>
          );
        })}

        <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "900", marginTop: spacing.sm }}>🏆 Classifica</Text>
        <Text style={{ color: colors.muted, fontSize: 12 }}>1 punto per ogni % completato in ogni livello, 50 per ogni stella. I tuoi punti: {points(save)}</Text>
        {board.length === 0 && <Text style={{ color: colors.muted }}>Ancora nessun punteggio: inizia tu!</Text>}
        {board.slice(0, 10).map((b, i) => (
          <View key={b.user_id} style={{ flexDirection: "row", padding: spacing.sm, backgroundColor: colors.surfaceSecondary, borderRadius: radius.md }}>
            <Text style={{ color: colors.brandPrimary, fontWeight: "900", width: 36 }}>{["🥇", "🥈", "🥉"][i] || `#${i + 1}`}</Text>
            <Text style={{ color: colors.onSurface, flex: 1, fontWeight: "700" }}>{b.name}</Text>
            <Text style={{ color: colors.onSurface, fontWeight: "900" }}>{b.score}</Text>
          </View>
        ))}
      </ScrollView>
    );
  }

  // ---------------- PARTITA ----------------
  const r = run.current;
  const pct = r.won ? 100 : Math.min(99, Math.floor((r.x / built.length) * 100));
  const cam = Math.max(0, r.y - 150);                 // la visuale sale con i salti altissimi
  const sx = (x: number) => x - r.x + PX;
  const top = (y: number, h: number) => H - FLOOR - y - h + cam;
  const next = LEVELS.find((l) => l.id === level.id + 1);
  const exitX = sx(built.length);
  const secs = r.x / level.speed;
  const beat = (secs * level.bpm) / 60;
  const pulse = phase === "play" ? Math.max(0, 1 - (beat % 1) * 2.2) : 0;
  const line = lineAt(level.id, level.bpm, secs);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface }} contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }} scrollEnabled={phase !== "play"}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
        <Text style={{ color: colors.onSurface, fontWeight: "900" }}>{level.emoji} {level.name}</Text>
        <View style={{ flex: 1, height: 10, borderRadius: 5, backgroundColor: colors.border, overflow: "hidden" }}>
          <View style={{ width: `${pct}%`, height: "100%", backgroundColor: level.accent }} />
        </View>
        <Text testID="corsa-pct" style={{ color: colors.onSurface, fontWeight: "900", width: 46, textAlign: "right" }}>{pct}%</Text>
      </View>

      <Pressable testID="corsa-canvas" onPressIn={tap} style={{ alignSelf: "center", width: W, height: H, borderRadius: radius.lg, overflow: "hidden", backgroundColor: level.wall }}>
        <Backdrop x={r.x} W={W} level={level} cam={cam} />
        <View pointerEvents="none" style={[abs(0, 0, W, H), { backgroundColor: level.accent, opacity: pulse * 0.16 }]} />
        <View style={[abs(0, H - FLOOR + cam, W, FLOOR), { backgroundColor: level.floor }]}>
          <View style={{ height: 5, backgroundColor: "rgba(255,255,255,0.35)" }} />
          {Array.from({ length: Math.ceil(W / 70) + 1 }, (_, i) => (
            <View key={i} style={[abs(i * 70 - (r.x % 70), 5, 2, FLOOR), { backgroundColor: "rgba(0,0,0,0.12)" }]} />
          ))}
        </View>

        {built.objs.map((o, i) => {
          const x = sx(o.x);
          if (x > W || x + o.w < 0 || (o.kind === "star" && r.stars[o.n!])) return null;
          return <Thing key={i} o={o} x={x} y={top(o.y, o.h)} accent={level.accent} />;
        })}

        {/* porta dell'aula: traguardo */}
        {exitX < W + 60 && (
          <View style={[abs(exitX + PW, top(0, 120), 66, 120), { backgroundColor: "#7C2D12", borderWidth: 4, borderColor: "#FDE68A", alignItems: "center", paddingTop: 14 }]}>
            <Text style={{ color: "#FDE68A", fontWeight: "900", fontSize: 12 }}>3^BL</Text>
          </View>
        )}

        <Student x={PX} y={top(r.y, PH)} t={r.x} grounded={r.grounded} dead={r.dead} />

        <View style={[abs(10, 10, W - 20, 30), { flexDirection: "row", justifyContent: "space-between" }]}>
          <Text style={{ fontSize: 18 }}>{[0, 1, 2].map((i) => <Text key={i} style={{ opacity: r.stars[i] ? 1 : 0.25 }}>⭐</Text>)}</Text>
          <Text style={{ color: "#1F2937", fontWeight: "800" }}>Tentativo {tries}</Text>
        </View>

        {(phase === "dead" || phase === "won") && (
          <View style={[abs(0, 0, W, H), { backgroundColor: "rgba(15,23,42,0.72)", alignItems: "center", justifyContent: "center", gap: spacing.sm, padding: spacing.lg }]}>
            <Text style={{ color: "#fff", fontSize: 26, fontWeight: "900", textAlign: "center" }}>{phase === "won" ? "🎉 Livello completato!" : "💥 Ahia! Tocca per ripartire"}</Text>
            <Text style={{ color: "#E2E8F0", fontSize: 16, textAlign: "center" }}>
              {phase === "won" ? `Stelle prese: ${r.stars.filter(Boolean).length}/3 · Tentativi: ${tries}` : `Sei arrivato al ${pct}% · Record ${save[level.id]?.best || 0}%`}
            </Text>
            {phase === "won" && next && <Button testID="corsa-next" label={`Livello ${next.id}: ${next.name}`} onPress={() => start(next)} />}
            {phase === "won" && !next && <Text style={{ color: "#FDE68A", fontWeight: "900" }}>Hai finito tutti i livelli! 🏆</Text>}
            <Button testID="corsa-retry" label="🔁 Riprova" variant={phase === "won" ? "secondary" : "primary"} onPress={() => start(level, true)} />
          </View>
        )}
      </Pressable>

      {/* karaoke */}
      <View style={{ minHeight: 64, borderRadius: radius.md, backgroundColor: level.floor, padding: spacing.md, gap: 8, justifyContent: "center" }}>
        <Text testID="corsa-lyric" style={{ color: "#fff", fontWeight: "900", fontSize: 16, textAlign: "center" }}>{line ? `🎤 ${line.text}` : "🥁 3… 2… 1…"}</Text>
        <View style={{ height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.25)", overflow: "hidden" }}>
          <View style={{ width: `${(line?.part || 0) * 100}%`, height: "100%", backgroundColor: "#fff" }} />
        </View>
      </View>
      {toggles}

      <Text style={{ color: colors.muted, textAlign: "center", fontSize: 13 }}>
        Salta libri e pozzanghere, sali sui banchi, non saltare sotto le palline di carta.{Platform.OS === "web" ? " Sul computer va bene anche la barra spaziatrice." : ""}
      </Text>
      <Button testID="corsa-menu" label="‹ Tutti i livelli" variant="ghost" onPress={() => { stopSong(); setPhase("menu"); loadBoard(); }} />
    </ScrollView>
  );
}

function Toggle({ label, on, onPress, testID }: { label: string; on: boolean; onPress: () => void; testID: string }) {
  const { colors } = useTheme();
  return (
    <Pressable testID={testID} onPress={onPress} style={{ flex: 1, alignItems: "center", paddingVertical: 10, borderRadius: radius.pill, borderWidth: 1, borderColor: on ? colors.brandPrimary : colors.border, opacity: on ? 1 : 0.6 }}>
      <Text style={{ color: on ? colors.brandPrimary : colors.muted, fontWeight: "800" }}>{label}</Text>
    </Pressable>
  );
}

// Sfondo che scorre più lento: finestre e armadietti
function Backdrop({ x, W, level, cam }: { x: number; W: number; level: Level; cam: number }) {
  const gap = 170, off = (x * 0.35) % gap;
  return (
    <>
      {Array.from({ length: Math.ceil(W / gap) + 2 }, (_, i) => {
        const left = i * gap - off;
        return (
          <React.Fragment key={i}>
            <View style={[abs(left, 62 + cam * 0.4, 78, 74), { backgroundColor: "#BAE6FD", borderWidth: 5, borderColor: "#fff" }]}>
              <View style={{ position: "absolute", left: 31, top: 0, bottom: 0, width: 4, backgroundColor: "#fff" }} />
            </View>
            {[0, 1].map((k) => (
              <View key={k} style={[abs(left + 94 + k * 32, 128 + cam * 0.4, 30, 148), { backgroundColor: level.wall2, borderWidth: 1, borderColor: "rgba(0,0,0,0.08)", alignItems: "center", paddingTop: 12, gap: 4 }]}>
                {[0, 1, 2].map((n) => <View key={n} style={{ width: 14, height: 2, backgroundColor: "rgba(0,0,0,0.12)" }} />)}
              </View>
            ))}
          </React.Fragment>
        );
      })}
    </>
  );
}

const BOOKS = ["#DC2626", "#2563EB", "#16A34A", "#9333EA", "#EA580C"];

function Thing({ o, x, y, accent }: { o: Obj; x: number; y: number; accent: string }) {
  const box = abs(x, y, o.w, o.h);
  switch (o.kind) {
    case "books": case "wall": {
      const n = Math.max(2, Math.round(o.h / 13));
      return (
        <View style={box}>
          {Array.from({ length: n }, (_, i) => (
            <View key={i} style={{ flex: 1, marginHorizontal: i % 2 ? 2 : 0, backgroundColor: BOOKS[(i + (o.kind === "wall" ? 2 : 0)) % BOOKS.length], borderRadius: 2, borderBottomWidth: 2, borderBottomColor: "#F8FAFC" }} />
          ))}
        </View>
      );
    }
    case "puddle":
      return <View style={[abs(x, y, o.w, 12), { backgroundColor: "#38BDF8", borderRadius: 6, borderTopWidth: 3, borderTopColor: "#E0F2FE" }]} />;
    case "desk":
      return (
        <View style={box}>
          <View style={{ height: 10, backgroundColor: "#D6A063", borderRadius: 3, borderTopWidth: 2, borderTopColor: "#F3D3A4" }} />
          <View style={{ flex: 1, marginHorizontal: 8, backgroundColor: "rgba(71,85,105,0.28)", borderLeftWidth: 5, borderRightWidth: 5, borderColor: "#475569" }} />
        </View>
      );
    case "ball":
      return <View style={[box, { backgroundColor: "#F8FAFC", borderRadius: 9, borderWidth: 2, borderColor: "#94A3B8", transform: [{ rotate: `${-x * 2}deg` }] }]}><View style={{ margin: 5, width: 9, height: 2, backgroundColor: "#94A3B8" }} /></View>;
    case "mat":
      return <View style={[box, { backgroundColor: accent, borderRadius: 4, borderTopWidth: 4, borderTopColor: "#fff" }]} />;
    case "star":
      return <View style={[box, { alignItems: "center", justifyContent: "center" }]}><Text style={{ fontSize: 22 }}>⭐</Text></View>;
  }
}

// Studente con zaino: gambe che corrono in base alla distanza percorsa
function Student({ x, y, t, grounded, dead }: { x: number; y: number; t: number; grounded: boolean; dead: boolean }) {
  const a = grounded ? Math.sin(t / 13) * 38 : 30;
  const leg = (deg: number, c: string) => (
    <View style={[abs(9, 27, 7, 15), { backgroundColor: c, borderRadius: 3, transformOrigin: "50% 0px", transform: [{ rotate: `${deg}deg` }] }]} />
  );
  return (
    <View pointerEvents="none" style={[abs(x, y, PW, PH), { transform: [{ rotate: dead ? "-70deg" : grounded ? "4deg" : "-8deg" }] }]}>
      {leg(-a, "#1E3A8A")}
      {leg(a, "#1D4ED8")}
      <View style={[abs(-5, 13, 11, 16), { backgroundColor: "#F97316", borderRadius: 4 }]} />
      <View style={[abs(5, 13, 14, 17), { backgroundColor: "#0F766E", borderRadius: 4 }]} />
      <View style={[abs(5, 0, 16, 15), { backgroundColor: "#F2C09B", borderRadius: 7 }]} />
      <View style={[abs(4, -2, 16, 7), { backgroundColor: "#3F2A1D", borderTopLeftRadius: 7, borderTopRightRadius: 7 }]} />
      <View style={[abs(16, 6, 3, 3), { backgroundColor: "#111827", borderRadius: 2 }]} />
    </View>
  );
}

function abs(left: number, top: number, width: number, height: number): ViewStyle {
  return { position: "absolute", left, top, width, height };
}
