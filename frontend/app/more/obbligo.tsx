// Obbligo o Verità con i nomi della classe: la ruota sceglie chi gioca, poi Obbligo o Verità.
import React, { useCallback, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { apiFetch } from "@/src/api";
import { radius, spacing, useTheme } from "@/src/theme";
import { Chip } from "@/src/ui";
import Wheel from "@/src/Wheel";
import { fillNames, TOD_MODES } from "@/src/truthOrDare";

type Member = { id: string; name: string; surname: string; disabled?: boolean };

export default function ObbligoVerita() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [members, setMembers] = useState<Member[]>([]);
  const [playing, setPlaying] = useState<Record<string, boolean>>({});
  const [modeKey, setModeKey] = useState("normale");
  const [player, setPlayer] = useState<string | null>(null);
  const [kind, setKind] = useState<"truth" | "dare" | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [penalty, setPenalty] = useState<string | null>(null);
  const [showPlayers, setShowPlayers] = useState(false);
  const used = useRef<Record<string, Set<number>>>({});
  const scrollRef = useRef<ScrollView>(null);

  const load = useCallback(async () => {
    try {
      const u = await apiFetch("/users");
      const list: Member[] = (u.users || []).filter((m: Member) => !m.disabled)
        .sort((a: Member, b: Member) => a.name.localeCompare(b.name));
      setMembers(list);
      setPlaying((p) => Object.fromEntries(list.map((m) => [m.id, p[m.id] ?? true])));
    } catch {}
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  // nome corto: solo il nome, con l'iniziale del cognome se due persone si chiamano uguale
  const shortName = useMemo(() => {
    const counts: Record<string, number> = {};
    members.forEach((m) => { counts[m.name] = (counts[m.name] || 0) + 1; });
    return (m: Member) => (counts[m.name] > 1 ? `${m.name} ${m.surname.charAt(0)}.` : m.name);
  }, [members]);

  const players = members.filter((m) => playing[m.id]);
  const allNames = members.map(shortName);
  const mode = TOD_MODES.find((m) => m.key === modeKey)!;

  const draw = (k: "truth" | "dare") => {
    const list = k === "truth" ? mode.truths : mode.dares;
    const key = `${mode.key}-${k}`;
    let set = used.current[key];
    if (!set || set.size >= list.length) set = used.current[key] = new Set();
    let i = Math.floor(Math.random() * list.length);
    let guard = 0;
    while (set.has(i) && guard++ < 100) i = Math.floor(Math.random() * list.length);
    set.add(i);
    setKind(k);
    setPenalty(null);
    setPrompt(fillNames(list[i], allNames, player || undefined));
  };

  const pass = () => {
    const list = mode.penalties;
    setPenalty(fillNames(list[Math.floor(Math.random() * list.length)], allNames, player || undefined));
  };

  const next = () => { setPlayer(null); setKind(null); setPrompt(null); setPenalty(null); scrollRef.current?.scrollTo({ y: 0, animated: true }); };

  return (
    <ScrollView ref={scrollRef} style={{ flex: 1, backgroundColor: colors.surface }} contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: insets.bottom + spacing.xxl }}>
      {/* modalità */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
        {TOD_MODES.map((m) => (
          <Pressable
            key={m.key} testID={`tod-mode-${m.key}`} onPress={() => { setModeKey(m.key); setKind(null); setPrompt(null); setPenalty(null); }}
            style={{ flexGrow: 1, width: "46%", paddingVertical: spacing.sm, paddingHorizontal: spacing.md, borderRadius: radius.md, backgroundColor: modeKey === m.key ? m.color : colors.surfaceSecondary, borderWidth: 1, borderColor: modeKey === m.key ? m.color : colors.border, alignItems: "center" }}
          >
            <Text style={{ fontSize: 20 }}>{m.emoji}</Text>
            <Text style={{ color: modeKey === m.key ? "#fff" : colors.onSurface, fontWeight: "800" }}>{m.name}</Text>
          </Pressable>
        ))}
      </View>

      {/* chi gioca */}
      <Pressable onPress={() => setShowPlayers((s) => !s)}>
        <Text style={{ color: colors.brandPrimary, fontWeight: "800" }}>
          👥 Giocano {players.length}/{members.length} {showPlayers ? "▲" : "▼ (tocca per scegliere)"}
        </Text>
      </Pressable>
      {showPlayers && (
        <View style={{ gap: spacing.sm }}>
          <View style={{ flexDirection: "row", gap: spacing.md }}>
            <Pressable onPress={() => setPlaying(Object.fromEntries(members.map((m) => [m.id, true])))}><Text style={{ color: colors.brandPrimary, fontWeight: "700" }}>Tutti</Text></Pressable>
            <Pressable onPress={() => setPlaying(Object.fromEntries(members.map((m) => [m.id, false])))}><Text style={{ color: colors.brandPrimary, fontWeight: "700" }}>Nessuno</Text></Pressable>
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.xs }}>
            {members.map((m) => (
              <Chip key={m.id} label={`${playing[m.id] ? "✓ " : ""}${m.name} ${m.surname}`} active={!!playing[m.id]} onPress={() => setPlaying((p) => ({ ...p, [m.id]: !p[m.id] }))} />
            ))}
          </View>
        </View>
      )}

      {/* ruota */}
      {!player && (
        <View style={{ alignItems: "center", gap: spacing.sm, paddingTop: spacing.sm }}>
          {players.length < 2 ? (
            <Text style={{ color: colors.muted, textAlign: "center" }}>Servono almeno 2 giocatori iscritti all'app per girare la ruota.</Text>
          ) : (
            <>
              <Wheel names={players.map(shortName)} size={310} onResult={(i) => setPlayer(shortName(players[i]))} />
              <Text style={{ color: colors.muted }}>Tocca la ruota: chi esce, gioca!</Text>
            </>
          )}
        </View>
      )}

      {/* turno */}
      {player && (
        <View style={{ gap: spacing.md }}>
          <View style={{ alignItems: "center", padding: spacing.lg, borderRadius: radius.lg, backgroundColor: mode.color }}>
            <Text style={{ color: "#fff", opacity: 0.9, fontWeight: "700" }}>{mode.emoji} {mode.name}</Text>
            <Text testID="tod-player" style={{ color: "#fff", fontSize: 30, fontWeight: "900", marginTop: 4 }}>Tocca a {player}!</Text>
          </View>

          {!prompt ? (
            <View style={{ flexDirection: "row", gap: spacing.md }}>
              <Pressable testID="tod-truth" onPress={() => draw("truth")} style={({ pressed }) => ({ flex: 1, padding: spacing.xl, borderRadius: radius.lg, backgroundColor: "#0EA5E9", alignItems: "center", opacity: pressed ? 0.85 : 1 })}>
                <Text style={{ fontSize: 34 }}>🗣️</Text>
                <Text style={{ color: "#fff", fontSize: 22, fontWeight: "900" }}>Verità</Text>
              </Pressable>
              <Pressable testID="tod-dare" onPress={() => draw("dare")} style={({ pressed }) => ({ flex: 1, padding: spacing.xl, borderRadius: radius.lg, backgroundColor: "#F43F5E", alignItems: "center", opacity: pressed ? 0.85 : 1 })}>
                <Text style={{ fontSize: 34 }}>🔥</Text>
                <Text style={{ color: "#fff", fontSize: 22, fontWeight: "900" }}>Obbligo</Text>
              </Pressable>
            </View>
          ) : (
            <>
              <View style={{ padding: spacing.xl, borderRadius: radius.lg, backgroundColor: colors.surfaceSecondary, borderWidth: 3, borderColor: kind === "truth" ? "#0EA5E9" : "#F43F5E", gap: spacing.sm, minHeight: 160, justifyContent: "center" }}>
                <Text style={{ color: kind === "truth" ? "#0EA5E9" : "#F43F5E", fontWeight: "900", fontSize: 15 }}>
                  {kind === "truth" ? "🗣️ VERITÀ" : "🔥 OBBLIGO"}
                </Text>
                <Text testID="tod-prompt" style={{ color: colors.onSurface, fontSize: 22, fontWeight: "800", lineHeight: 30 }}>{prompt}</Text>
                {modeKey === "piccante" && kind === "dare" && (
                  <Text style={{ color: colors.muted, fontSize: 12, marginTop: 4 }}>🤝 Le sfide con contatto valgono solo se chi è coinvolto è d'accordo.</Text>
                )}
              </View>
              {penalty ? (
                <View testID="tod-penalty" style={{ padding: spacing.lg, borderRadius: radius.lg, backgroundColor: "#1F2937", gap: spacing.sm }}>
                  <Text style={{ color: "#FBBF24", fontWeight: "900", fontSize: 15 }}>😈 PENITENZA per {player}</Text>
                  <Text style={{ color: "#fff", fontSize: 20, fontWeight: "800", lineHeight: 28 }}>{penalty}</Text>
                </View>
              ) : (
                <Pressable testID="tod-pass" onPress={pass} style={({ pressed }) => ({ padding: spacing.md, borderRadius: radius.pill, backgroundColor: "#1F2937", alignItems: "center", opacity: pressed ? 0.85 : 1 })}>
                  <Text style={{ color: "#FBBF24", fontWeight: "900" }}>😬 Non lo faccio → penitenza!</Text>
                </Pressable>
              )}
              <View style={{ flexDirection: "row", gap: spacing.sm }}>
                <Pressable onPress={() => draw(kind!)} style={{ flex: 1, padding: spacing.md, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, alignItems: "center" }}>
                  <Text style={{ color: colors.onSurface, fontWeight: "800" }}>🔄 Un'altra</Text>
                </Pressable>
                <Pressable testID="tod-next" onPress={next} style={{ flex: 1, padding: spacing.md, borderRadius: radius.pill, backgroundColor: colors.brandPrimary, alignItems: "center" }}>
                  <Text style={{ color: colors.onBrandPrimary, fontWeight: "800" }}>🎡 Prossimo</Text>
                </Pressable>
              </View>
            </>
          )}
        </View>
      )}

      <Text style={{ color: colors.muted, fontSize: 12, textAlign: "center", marginTop: spacing.md }}>
        Giocate con rispetto: si può sempre dire "passo" 😉
      </Text>
    </ScrollView>
  );
}
