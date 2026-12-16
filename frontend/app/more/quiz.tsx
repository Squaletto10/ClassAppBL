// Quiz: domande di terza liceo scientifico, per materia o casuali.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Pressable, ScrollView, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { apiFetch, useAuth } from "@/src/api";
import { radius, spacing, useTheme } from "@/src/theme";
import { Button } from "@/src/ui";
import { ALL_KEY, pickQuestions, Question, SUBJECTS, TOTAL_QUESTIONS } from "@/src/quizData";

const ROUND = 10;          // domande per partita
const SECONDS = 15;        // secondi per domanda

type Screen = "menu" | "play" | "end";
type Answer = { q: Question; chosen: number | null };

export default function Quiz() {
  const { colors } = useTheme();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();

  const [screen, setScreen] = useState<Screen>("menu");
  const [mode, setMode] = useState<string>(ALL_KEY);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [idx, setIdx] = useState(0);
  const [chosen, setChosen] = useState<number | null>(null);
  const [timeLeft, setTimeLeft] = useState(SECONDS);
  const [score, setScore] = useState(0);
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [board, setBoard] = useState<any[]>([]);
  const [best, setBest] = useState(0);
  const [newRecord, setNewRecord] = useState(false);
  const lockRef = useRef(false);

  const loadBoards = useCallback(async () => {
    try {
      const a = await apiFetch("/scores?game=quiz");
      const mine = (a.leaderboard || []).find((s: any) => s.user_id === user?.id);
      setBest(mine?.score || 0);
      setBoard(a.leaderboard || []);
    } catch {}
  }, [user?.id]);

  useFocusEffect(useCallback(() => { loadBoards(); }, [loadBoards]));

  const start = (key: string) => {
    const qs: Question[] = pickQuestions(key, ROUND);
    if (!qs.length) return;
    setMode(key); setQuestions(qs); setIdx(0); setChosen(null); setTimeLeft(SECONDS);
    setScore(0); setAnswers([]); setNewRecord(false); lockRef.current = false;
    setScreen("play");
  };

  const finish = useCallback(async (finalScore: number) => {
    setScreen("end");
    if (finalScore > best) setNewRecord(true);
    if (finalScore <= 0) return;
    try {
      await apiFetch("/scores", { method: "POST", body: JSON.stringify({ score: finalScore, game: "quiz" }) });
      loadBoards();
    } catch {}
  }, [best, loadBoards]);

  const answer = useCallback((i: number | null) => {
    if (lockRef.current) return;
    lockRef.current = true;
    const q = questions[idx];
    const right = i !== null && i === q.answer;
    const gained = right ? 100 + timeLeft * 10 : 0;
    const newScore = score + gained;
    setChosen(i === null ? -1 : i);
    setScore(newScore);
    setAnswers((a) => [...a, { q, chosen: i }]);
    setTimeout(() => {
      if (idx + 1 >= questions.length) { finish(newScore); return; }
      setIdx(idx + 1); setChosen(null); setTimeLeft(SECONDS); lockRef.current = false;
    }, right ? 900 : 1600);
  }, [questions, idx, timeLeft, score, finish]);

  // timer della domanda
  useEffect(() => {
    if (screen !== "play" || chosen !== null) return;
    if (timeLeft <= 0) { answer(null); return; }
    const id = setTimeout(() => setTimeLeft((t) => t - 1), 1000);
    return () => clearTimeout(id);
  }, [screen, chosen, timeLeft, answer]);

  const subjectInfo = (key: string) =>
    key === ALL_KEY ? { name: "Tutte le materie", emoji: "🎲", color: colors.brandPrimary }
      : SUBJECTS.find((s) => s.key === key)!;

  // ---------------- MENU ----------------
  if (screen === "menu") {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: colors.surface }} contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: insets.bottom + spacing.xxl }}>
        <Text style={{ color: colors.muted, fontSize: 14 }}>
          {TOTAL_QUESTIONS} domande di terza scientifico · {ROUND} domande a partita · {SECONDS} secondi l'una. Più rispondi veloce, più punti fai!
        </Text>

        <BigTile testID="quiz-random" emoji="🎲" title="Casuale" subtitle="Domande mescolate da tutte le materie" color={colors.brandPrimary} onPress={() => start(ALL_KEY)} />
        <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "800", marginTop: spacing.sm }}>📚 Per materia</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
          {SUBJECTS.map((s) => (
            <Pressable
              key={s.key} testID={`quiz-subject-${s.key}`} onPress={() => start(s.key)}
              style={({ pressed }) => ({
                width: "48%", flexGrow: 1, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.surfaceSecondary,
                borderWidth: 1, borderColor: colors.border, borderLeftWidth: 5, borderLeftColor: s.color, opacity: pressed ? 0.8 : 1,
              })}
            >
              <Text style={{ fontSize: 24 }}>{s.emoji}</Text>
              <Text style={{ color: colors.onSurface, fontWeight: "800", fontSize: 15, marginTop: 4 }}>{s.name}</Text>
              <Text style={{ color: colors.muted, fontSize: 12 }}>{s.questions.length} domande</Text>
            </Pressable>
          ))}
        </View>

        <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "800", marginTop: spacing.md }}>🏆 Classifica</Text>
        <Text style={{ color: colors.muted, fontSize: 13 }}>Il tuo record: {best} punti</Text>
        {board.length === 0 && <Text style={{ color: colors.muted }}>Ancora nessun punteggio: inizia tu!</Text>}
        <FlatList
          data={board.slice(0, 10)} keyExtractor={(x) => x.user_id} scrollEnabled={false}
          ItemSeparatorComponent={() => <View style={{ height: spacing.xs }} />}
          renderItem={({ item, index }) => (
            <View style={{ flexDirection: "row", alignItems: "center", padding: spacing.sm, backgroundColor: colors.surfaceSecondary, borderRadius: radius.md }}>
              <Text style={{ color: colors.brandPrimary, fontWeight: "900", width: 36 }}>{["🥇", "🥈", "🥉"][index] || `#${index + 1}`}</Text>
              <Text style={{ color: colors.onSurface, flex: 1, fontWeight: "700" }}>{item.name}</Text>
              <Text style={{ color: colors.onSurface, fontWeight: "900" }}>{item.score}</Text>
            </View>
          )}
        />
      </ScrollView>
    );
  }

  const info = subjectInfo(mode);

  // ---------------- FINE PARTITA ----------------
  if (screen === "end") {
    const correct = answers.filter((a) => a.chosen === a.q.answer).length;
    const wrong = answers.filter((a) => a.chosen !== a.q.answer);
    const msg = correct === answers.length ? "Perfetto! 🤩" : correct >= answers.length * 0.7 ? "Bravissimo! 🎉" : correct >= answers.length * 0.5 ? "Niente male! 👍" : "Da ripassare… 📚";
    return (
      <ScrollView style={{ flex: 1, backgroundColor: colors.surface }} contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: insets.bottom + spacing.xxl }}>
        <View style={{ alignItems: "center", padding: spacing.xl, borderRadius: radius.lg, backgroundColor: info.color }}>
          <Text style={{ color: "#fff", fontSize: 16, fontWeight: "700" }}>{info.emoji} {info.name}</Text>
          <Text style={{ color: "#fff", fontSize: 26, fontWeight: "900", marginTop: 6 }}>{msg}</Text>
          <Text testID="quiz-final" style={{ color: "#fff", fontSize: 52, fontWeight: "900" }}>{score}</Text>
          <Text style={{ color: "#fff", fontSize: 16 }}>punti · {correct}/{answers.length} giuste</Text>
          {newRecord && <Text style={{ color: "#FEF08A", fontWeight: "900", marginTop: 6 }}>🎉 Nuovo record!</Text>}
        </View>
        <View style={{ flexDirection: "row", gap: spacing.sm }}>
          <Button label="🔁 Rigioca" onPress={() => start(mode)} style={{ flex: 1 }} testID="quiz-again" />
          <Button label="Menu" variant="ghost" onPress={() => { setScreen("menu"); loadBoards(); }} style={{ flex: 1 }} />
        </View>
        {wrong.length > 0 && (
          <>
            <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "800", marginTop: spacing.sm }}>📝 Da ripassare</Text>
            {wrong.map((a, i) => (
              <View key={i} style={{ padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.surfaceSecondary, borderWidth: 1, borderColor: colors.border, gap: 4 }}>
                {a.q.subject && <Text style={{ color: colors.muted, fontSize: 12, fontWeight: "700" }}>{a.q.subject}</Text>}
                <Text style={{ color: colors.onSurface, fontWeight: "700" }}>{a.q.q}</Text>
                {a.chosen !== null && <Text style={{ color: "#DC2626" }}>✗ {a.q.options[a.chosen]}</Text>}
                {a.chosen === null && <Text style={{ color: "#DC2626" }}>⏰ Tempo scaduto</Text>}
                <Text style={{ color: "#16A34A", fontWeight: "700" }}>✓ {a.q.options[a.q.answer]}</Text>
              </View>
            ))}
          </>
        )}
      </ScrollView>
    );
  }

  // ---------------- PARTITA ----------------
  const q = questions[idx];
  const pct = timeLeft / SECONDS;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface }} contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: insets.bottom + spacing.xxl }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text style={{ color: info.color, fontWeight: "900", fontSize: 15 }}>{info.emoji} {q.subject || info.name}</Text>
        <Text style={{ color: colors.onSurface, fontWeight: "800" }}>{idx + 1}/{questions.length} · ⭐ {score}</Text>
      </View>
      {/* barra del tempo */}
      <View style={{ height: 10, borderRadius: 5, backgroundColor: colors.surfaceSecondary, overflow: "hidden", borderWidth: 1, borderColor: colors.border }}>
        <View style={{ width: `${pct * 100}%`, height: "100%", backgroundColor: pct > 0.5 ? "#22C55E" : pct > 0.25 ? "#F59E0B" : "#EF4444" }} />
      </View>
      <Text style={{ color: colors.muted, fontWeight: "700", textAlign: "right" }}>⏱ {timeLeft}s</Text>

      <View style={{ padding: spacing.lg, borderRadius: radius.lg, backgroundColor: colors.surfaceSecondary, borderWidth: 1, borderColor: colors.border, minHeight: 110, justifyContent: "center" }}>
        <Text testID="quiz-question" style={{ color: colors.onSurface, fontSize: 20, fontWeight: "800", lineHeight: 27 }}>{q.q}</Text>
      </View>

      {q.options.map((opt, i) => {
        const reveal = chosen !== null;
        const isRight = i === q.answer;
        const isChosen = i === chosen;
        const bg = !reveal ? colors.surfaceSecondary : isRight ? "#16A34A" : isChosen ? "#DC2626" : colors.surfaceSecondary;
        const fg = reveal && (isRight || isChosen) ? "#fff" : colors.onSurface;
        return (
          <Pressable
            key={i} testID={`quiz-opt-${i}`} disabled={reveal} onPress={() => answer(i)}
            style={({ pressed }) => ({
              flexDirection: "row", alignItems: "center", gap: spacing.md, padding: spacing.md, minHeight: 58,
              borderRadius: radius.md, backgroundColor: bg, borderWidth: 2,
              borderColor: reveal && isRight ? "#16A34A" : colors.border, opacity: reveal && !isRight && !isChosen ? 0.55 : pressed ? 0.8 : 1,
            })}
          >
            <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: reveal && (isRight || isChosen) ? "rgba(255,255,255,0.25)" : info.color }}>
              <Text style={{ color: "#fff", fontWeight: "900" }}>{reveal && isRight ? "✓" : reveal && isChosen ? "✗" : "ABCD"[i]}</Text>
            </View>
            <Text style={{ color: fg, fontSize: 16, fontWeight: "700", flex: 1 }}>{opt}</Text>
          </Pressable>
        );
      })}
      {chosen === -1 && <Text style={{ color: "#DC2626", fontWeight: "800", textAlign: "center" }}>⏰ Tempo scaduto!</Text>}
    </ScrollView>
  );
}

function BigTile({ emoji, title, subtitle, color, onPress, disabled, testID }: { emoji: string; title: string; subtitle: string; color: string; onPress: () => void; disabled?: boolean; testID?: string }) {
  return (
    <Pressable testID={testID} onPress={onPress} disabled={disabled}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: spacing.md, padding: spacing.lg, borderRadius: radius.lg, backgroundColor: color, opacity: disabled ? 0.55 : pressed ? 0.85 : 1 })}>
      <Text style={{ fontSize: 36 }}>{emoji}</Text>
      <View style={{ flex: 1 }}>
        <Text style={{ color: "#fff", fontSize: 20, fontWeight: "900" }}>{title}</Text>
        <Text style={{ color: "rgba(255,255,255,0.9)", fontSize: 13 }}>{subtitle}</Text>
      </View>
      <Text style={{ color: "#fff", fontSize: 24, fontWeight: "900" }}>›</Text>
    </Pressable>
  );
}
