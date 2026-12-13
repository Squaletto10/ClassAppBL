// Domande e proposte anonime: tutti possono scrivere, solo i rappresentanti (ADMIN) leggono.
import React, { useCallback, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { Stack, useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { apiFetch, useAuth } from "@/src/api";
import { Button, Card, Chip, EmptyState, Input, SectionTitle } from "@/src/ui";
import { radius, spacing, useTheme } from "@/src/theme";

const KINDS = [
  { key: "domanda", label: "❓ Domanda" },
  { key: "proposta", label: "💡 Proposta" },
];
const LEVELS = [
  { key: "bassa", label: "Bassa", color: "#64748B" },
  { key: "normale", label: "Normale", color: "#3B82F6" },
  { key: "alta", label: "Alta", color: "#F59E0B" },
  { key: "urgente", label: "🚨 Urgente", color: "#DC2626" },
];
const levelOf = (k: string) => LEVELS.find((l) => l.key === k) || LEVELS[1];
const RANK: Record<string, number> = { urgente: 0, alta: 1, normale: 2, bassa: 3 };
const STATUS: Record<string, string> = { nuova: "🆕 Nuova", letta: "👀 Letta", risolta: "✅ Risolta" };

export default function Suggestions() {
  const { colors } = useTheme();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const isAdmin = user?.role === "ADMIN";

  const [kind, setKind] = useState("proposta");
  const [level, setLevel] = useState("normale");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [items, setItems] = useState<any[]>([]);
  const [filter, setFilter] = useState<"aperte" | "tutte">("aperte");

  const load = useCallback(async () => {
    if (!isAdmin) return;
    const r = await apiFetch("/suggestions");
    setItems(r.suggestions || []);
  }, [isAdmin]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const submit = async () => {
    if (!text.trim()) { setMsg({ ok: false, text: "Scrivi qualcosa prima di inviare" }); return; }
    setBusy(true); setMsg(null);
    try {
      await apiFetch("/suggestions", { method: "POST", body: JSON.stringify({ kind, importance: level, text }) });
      setText(""); setLevel("normale");
      setMsg({ ok: true, text: "✓ Inviata in forma anonima ai rappresentanti" });
      await load();
    } catch (e: any) { setMsg({ ok: false, text: e.message }); }
    finally { setBusy(false); }
  };
  const setStatus = async (id: string, status: string) => { await apiFetch(`/suggestions/${id}/status`, { method: "POST", body: JSON.stringify({ status }) }); await load(); };
  const del = async (id: string) => { await apiFetch(`/suggestions/${id}`, { method: "DELETE" }); await load(); };

  const shown = items
    .filter((s) => filter === "tutte" || s.status !== "risolta")
    .sort((a, b) => (RANK[a.importance] ?? 2) - (RANK[b.importance] ?? 2) || b.created_at.localeCompare(a.created_at));

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface }} contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: insets.bottom + spacing.xxl }} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: "Domande e proposte" }} />

      <Card>
        <Text style={{ color: colors.onSurface, fontWeight: "900", fontSize: 18 }}>🕵️ Scrivi in anonimo</Text>
        <Text style={{ color: colors.muted, fontSize: 13, marginTop: spacing.xs, marginBottom: spacing.md }}>
          Il tuo nome non viene salvato. Solo i due rappresentanti di classe possono leggere quello che scrivi.
        </Text>
        <View style={{ flexDirection: "row", gap: spacing.sm, marginBottom: spacing.md }}>
          {KINDS.map((k) => <Chip key={k.key} testID={`sugg-kind-${k.key}`} label={k.label} active={kind === k.key} onPress={() => setKind(k.key)} />)}
        </View>
        <Input testID="sugg-text" value={text} onChangeText={setText} placeholder={kind === "domanda" ? "Cosa vuoi chiedere?" : "Cosa proponi?"} multiline />
        <Text style={{ color: colors.onSurface, fontWeight: "800", marginTop: spacing.md, marginBottom: spacing.sm }}>Quanto è importante?</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
          {LEVELS.map((l) => (
            <Pressable key={l.key} testID={`sugg-level-${l.key}`} onPress={() => setLevel(l.key)}
              style={{ paddingHorizontal: spacing.md, height: 36, justifyContent: "center", borderRadius: radius.pill, borderWidth: 2, borderColor: l.color, backgroundColor: level === l.key ? l.color : "transparent" }}>
              <Text style={{ color: level === l.key ? "#fff" : l.color, fontWeight: "800", fontSize: 13 }}>{l.label}</Text>
            </Pressable>
          ))}
        </View>
        {msg && <Text testID="sugg-msg" style={{ color: msg.ok ? colors.success : colors.error, marginTop: spacing.md }}>{msg.text}</Text>}
        <View style={{ marginTop: spacing.md }}><Button testID="sugg-send" label="Invia in anonimo" onPress={submit} loading={busy} /></View>
      </Card>

      {isAdmin && (
        <View>
          <SectionTitle action={
            <View style={{ flexDirection: "row", gap: spacing.xs }}>
              <Chip label="Aperte" active={filter === "aperte"} onPress={() => setFilter("aperte")} />
              <Chip label="Tutte" active={filter === "tutte"} onPress={() => setFilter("tutte")} />
            </View>
          }>📥 Ricevute ({items.filter((s) => s.status === "nuova").length} nuove)</SectionTitle>
          {shown.length === 0 ? <EmptyState emoji="📭" text="Nessuna domanda o proposta" /> : (
            <View style={{ gap: spacing.sm }}>
              {shown.map((s) => {
                const l = levelOf(s.importance);
                return (
                  <Card key={s.id} testID={`sugg-${s.id}`} style={{ borderLeftWidth: 5, borderLeftColor: l.color, opacity: s.status === "risolta" ? 0.6 : 1 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm }}>
                      <View style={{ flexDirection: "row", gap: spacing.xs, flexWrap: "wrap", flex: 1 }}>
                        <Text style={{ color: colors.onSurface, fontWeight: "900" }}>{s.kind === "domanda" ? "❓ Domanda" : "💡 Proposta"}</Text>
                        <View style={{ paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.pill, backgroundColor: l.color + "22" }}>
                          <Text style={{ color: l.color, fontWeight: "900", fontSize: 11 }}>{l.label.toUpperCase()}</Text>
                        </View>
                      </View>
                      <Text style={{ color: colors.muted, fontSize: 11 }}>{STATUS[s.status] || s.status}</Text>
                    </View>
                    <Text selectable style={{ color: colors.onSurface, fontSize: 15, lineHeight: 21, marginTop: spacing.sm }}>{s.text}</Text>
                    <Text style={{ color: colors.muted, fontSize: 11, marginTop: spacing.sm }}>{new Date(s.created_at + "T00:00:00").toLocaleDateString("it-IT", { day: "numeric", month: "long" })}</Text>
                    <View style={{ flexDirection: "row", gap: spacing.lg, marginTop: spacing.md }}>
                      {s.status !== "letta" && s.status !== "risolta" && <Pressable testID={`sugg-read-${s.id}`} onPress={() => setStatus(s.id, "letta")}><Text style={{ color: colors.brandPrimary, fontWeight: "800" }}>👀 Letta</Text></Pressable>}
                      {s.status !== "risolta"
                        ? <Pressable testID={`sugg-done-${s.id}`} onPress={() => setStatus(s.id, "risolta")}><Text style={{ color: colors.success, fontWeight: "800" }}>✅ Risolta</Text></Pressable>
                        : <Pressable onPress={() => setStatus(s.id, "letta")}><Text style={{ color: colors.brandPrimary, fontWeight: "800" }}>↩️ Riapri</Text></Pressable>}
                      <Pressable testID={`sugg-del-${s.id}`} onPress={() => del(s.id)}><Text style={{ color: colors.error, fontWeight: "800" }}>🗑️ Elimina</Text></Pressable>
                    </View>
                  </Card>
                );
              })}
            </View>
          )}
        </View>
      )}
    </ScrollView>
  );
}
