// Premi della classe: votazioni anonime. I candidati sono tutti i compagni iscritti all'app,
// quindi la lista si allarga da sola ogni volta che qualcuno si registra.
import React, { useCallback, useState } from "react";
import { Modal, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { apiFetch, useAuth } from "@/src/api";
import { radius, spacing, useTheme } from "@/src/theme";
import { Avatar, Button, Input } from "@/src/ui";

type Result = { id: string; name: string; votes: number };
type Award = { id: string; emoji: string; title: string; results: Result[]; total: number; my_vote: string | null };
type Member = { id: string; name: string };

const MEDALS = ["🥇", "🥈", "🥉"];

export default function Premi() {
  const { colors } = useTheme();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const isAdmin = user?.role === "ADMIN";

  const [awards, setAwards] = useState<Award[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState<Award | null>(null);
  const [search, setSearch] = useState("");
  const [msg, setMsg] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newEmoji, setNewEmoji] = useState("");
  const [showAdd, setShowAdd] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch("/awards");
      setAwards(r.awards || []);
      setMembers(r.members || []);
    } catch (e: any) { setMsg("❌ " + e.message); }
    setLoading(false);
  }, []);

  // ricarica entrando nella schermata e ogni 20 secondi mentre è aperta
  useFocusEffect(useCallback(() => {
    load();
    const id = setInterval(load, 20000);
    return () => clearInterval(id);
  }, [load]));

  const vote = async (award: Award, candidateId: string) => {
    setMsg("");
    try {
      await apiFetch(`/awards/${award.id}/vote`, { method: "POST", body: JSON.stringify({ candidate_id: candidateId }) });
      setOpen(null); setSearch(""); await load();
    } catch (e: any) { setMsg("❌ " + e.message); }
  };
  const unvote = async (award: Award) => {
    try { await apiFetch(`/awards/${award.id}/vote`, { method: "DELETE" }); setOpen(null); await load(); } catch {}
  };
  const addAward = async () => {
    try {
      await apiFetch("/awards", { method: "POST", body: JSON.stringify({ title: newTitle, emoji: newEmoji || "🏆" }) });
      setNewTitle(""); setNewEmoji(""); setShowAdd(false); await load();
    } catch (e: any) { setMsg("❌ " + e.message); }
  };
  const delAward = async (a: Award) => {
    try { await apiFetch(`/awards/${a.id}`, { method: "DELETE" }); await load(); } catch (e: any) { setMsg("❌ " + e.message); }
  };

  const nameOf = (id: string | null) => members.find((m) => m.id === id)?.name || "";
  const voted = awards.filter((a) => a.my_vote).length;
  const candidates = members.filter((m) => m.id !== user?.id && m.name.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: insets.bottom + spacing.xxl }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
      >
        <View style={{ padding: spacing.lg, borderRadius: radius.lg, backgroundColor: "#F59E0B" }}>
          <Text style={{ color: "#fff", fontSize: 22, fontWeight: "900" }}>🏆 Premi della 3^BL</Text>
          <Text style={{ color: "#FFFBEB", fontSize: 14, marginTop: 4 }}>
            Vota i tuoi compagni! Il voto è anonimo e puoi cambiarlo quando vuoi.
          </Text>
          <Text style={{ color: "#fff", fontWeight: "800", marginTop: 8 }}>
            👥 {members.length} iscritti · ✅ hai votato {voted}/{awards.length}
          </Text>
        </View>

        {!!msg && <Text style={{ color: colors.onSurface, fontWeight: "700" }}>{msg}</Text>}
        {loading && <Text style={{ color: colors.muted }}>Caricamento…</Text>}

        {awards.map((a) => {
          const top = a.results.slice(0, 3);
          const max = Math.max(1, ...a.results.map((r) => r.votes));
          return (
            <Pressable
              key={a.id} testID={`award-${a.id}`} onPress={() => { setMsg(""); setSearch(""); setOpen(a); }}
              style={({ pressed }) => ({
                padding: spacing.md, borderRadius: radius.lg, backgroundColor: colors.surfaceSecondary,
                borderWidth: 1, borderColor: a.my_vote ? "#F59E0B" : colors.border, gap: spacing.sm, opacity: pressed ? 0.85 : 1,
              })}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
                <Text style={{ fontSize: 32 }}>{a.emoji}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.onSurface, fontWeight: "900", fontSize: 16 }}>{a.title}</Text>
                  <Text style={{ color: colors.muted, fontSize: 12 }}>{a.total} {a.total === 1 ? "voto" : "voti"}</Text>
                </View>
                {isAdmin && (
                  <Pressable hitSlop={10} onPress={() => delAward(a)}>
                    <Text style={{ fontSize: 16 }}>🗑️</Text>
                  </Pressable>
                )}
              </View>

              {top.length === 0 ? (
                <Text style={{ color: colors.muted }}>Nessun voto ancora: sii il primo!</Text>
              ) : (
                top.map((r, i) => (
                  <View key={r.id} style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                    <Text style={{ width: 24, fontSize: 16 }}>{MEDALS[i]}</Text>
                    <View style={{ flex: 1 }}>
                      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                        <Text style={{ color: colors.onSurface, fontWeight: i === 0 ? "900" : "700" }}>{r.name}</Text>
                        <Text style={{ color: colors.onSurface, fontWeight: "800" }}>{r.votes}</Text>
                      </View>
                      <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.border, marginTop: 3, overflow: "hidden" }}>
                        <View style={{ width: `${(r.votes / max) * 100}%`, height: "100%", backgroundColor: i === 0 ? "#F59E0B" : "#94A3B8" }} />
                      </View>
                    </View>
                  </View>
                ))
              )}

              <Text style={{ color: a.my_vote ? "#D97706" : colors.brandPrimary, fontWeight: "800" }}>
                {a.my_vote ? `✅ Il tuo voto: ${nameOf(a.my_vote)} · cambia` : "🗳️ Tocca per votare"}
              </Text>
            </Pressable>
          );
        })}

        {isAdmin && !loading && (
          showAdd ? (
            <View style={{ gap: spacing.sm, padding: spacing.md, borderRadius: radius.lg, backgroundColor: colors.surfaceSecondary, borderWidth: 1, borderColor: colors.border }}>
              <Text style={{ color: colors.onSurface, fontWeight: "800" }}>➕ Nuovo premio</Text>
              <Input value={newEmoji} onChangeText={setNewEmoji} placeholder="Emoji (es. 🎮)" />
              <Input value={newTitle} onChangeText={setNewTitle} placeholder="Es. Il più bravo ai videogiochi" autoCapitalize="sentences" />
              <View style={{ flexDirection: "row", gap: spacing.sm }}>
                <Button label="Aggiungi" onPress={addAward} disabled={newTitle.trim().length < 3} style={{ flex: 1 }} />
                <Button label="Annulla" variant="ghost" onPress={() => setShowAdd(false)} style={{ flex: 1 }} />
              </View>
            </View>
          ) : (
            <Button label="➕ Aggiungi un premio" variant="secondary" onPress={() => setShowAdd(true)} testID="award-add" />
          )
        )}
      </ScrollView>

      {/* scelta del compagno da votare */}
      <Modal visible={!!open} animationType="slide" transparent onRequestClose={() => setOpen(null)}>
        <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" }}>
          <View style={{ maxHeight: "85%", backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: spacing.lg, paddingBottom: insets.bottom + spacing.lg, gap: spacing.sm }}>
            {open && (
              <>
                <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                  <Text style={{ fontSize: 28 }}>{open.emoji}</Text>
                  <Text style={{ flex: 1, color: colors.onSurface, fontWeight: "900", fontSize: 17 }}>{open.title}</Text>
                  <Pressable hitSlop={10} onPress={() => setOpen(null)}><Text style={{ fontSize: 22, color: colors.muted }}>✕</Text></Pressable>
                </View>
                <Input value={search} onChangeText={setSearch} placeholder="🔍 Cerca un compagno" />
                {!!msg && <Text style={{ color: colors.onSurface, fontWeight: "700" }}>{msg}</Text>}
                <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: spacing.xs }}>
                  {candidates.length === 0 && (
                    <Text style={{ color: colors.muted, padding: spacing.md }}>
                      {members.length <= 1 ? "Ancora nessun altro compagno iscritto." : "Nessuno con questo nome."}
                    </Text>
                  )}
                  {candidates.map((m) => {
                    const sel = open.my_vote === m.id;
                    const votes = open.results.find((r) => r.id === m.id)?.votes || 0;
                    return (
                      <Pressable
                        key={m.id} testID={`vote-${m.id}`} onPress={() => vote(open, m.id)}
                        style={({ pressed }) => ({
                          flexDirection: "row", alignItems: "center", gap: spacing.md, padding: spacing.sm, borderRadius: radius.md,
                          backgroundColor: sel ? "#FEF3C7" : colors.surfaceSecondary, borderWidth: 1, borderColor: sel ? "#F59E0B" : colors.border, opacity: pressed ? 0.8 : 1,
                        })}
                      >
                        <Avatar name={m.name} size={36} />
                        <Text style={{ flex: 1, color: sel ? "#92400E" : colors.onSurface, fontWeight: "700" }}>{m.name}</Text>
                        {votes > 0 && <Text style={{ color: sel ? "#92400E" : colors.muted, fontWeight: "700" }}>{votes} 🗳️</Text>}
                        {sel && <Text style={{ fontSize: 18 }}>✅</Text>}
                      </Pressable>
                    );
                  })}
                </ScrollView>
                {open.my_vote && <Button label="Togli il mio voto" variant="ghost" onPress={() => unvote(open)} />}
              </>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}
