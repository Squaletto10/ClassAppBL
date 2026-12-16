// Estrattore casuale (solo rappresentanti): numeri, nomi della classe, gruppi.
// The draw happens on the server with cryptographic randomness and is saved in the history.
import React, { useCallback, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { Stack, useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { apiFetch, useAuth } from "@/src/api";
import { Button, Card, Chip, EmptyState, Input } from "@/src/ui";
import { radius, spacing, useTheme } from "@/src/theme";
import Wheel from "@/src/Wheel";

type Draw = { id: string; by: string; summary: string; items?: (number | string)[]; groups?: (number | string)[][]; created_at: string };
type Member = { id: string; name: string; surname: string; disabled?: boolean };

// Testo dell'estrazione da mandare in chat
function drawToText(d: { summary: string; items?: (number | string)[]; groups?: (number | string)[][] }) {
  let t = `🎲 ${d.summary}`;
  if (d.items?.length) {
    t += d.items.length === 1 ? `\n👉 ${d.items[0]}` : "\n" + d.items.map((x, i) => (typeof x === "string" ? `${i + 1}. ${x}` : String(x))).join(typeof d.items[0] === "string" ? "\n" : " · ");
  }
  d.groups?.forEach((g, i) => { t += `\n👥 Gruppo ${i + 1}: ${g.join(", ")}`; });
  return t.slice(0, 3900);
}

const toInt = (s: string) => (/^-?\d+$/.test(s.trim()) ? parseInt(s.trim(), 10) : NaN);

// Defined outside the screen: components declared inside it would be recreated on every keystroke (inputs lose focus)
function Seg({ options, value, onChange, testPrefix }: { options: { v: any; l: string }[]; value: any; onChange: (v: any) => void; testPrefix: string }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: "row", backgroundColor: colors.surfaceTertiary, borderRadius: radius.md, padding: 3 }}>
      {options.map((o) => (
        <Pressable key={String(o.v)} testID={`${testPrefix}-${o.v}`} onPress={() => onChange(o.v)}
          style={{ flex: 1, paddingVertical: spacing.sm, borderRadius: radius.md - 2, alignItems: "center", backgroundColor: value === o.v ? colors.surface : "transparent" }}>
          <Text style={{ color: colors.onSurface, fontWeight: value === o.v ? "900" : "600" }}>{o.l}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function Field({ label, value, onChange, testID }: { label: string; value: string; onChange: (v: string) => void; testID: string }) {
  const { colors } = useTheme();
  return (
    <View style={{ flex: 1, gap: 4 }}>
      <Text style={{ color: colors.muted, fontSize: 12 }}>{label}</Text>
      <Input testID={testID} value={value} onChangeText={onChange} keyboardType="number-pad" />
    </View>
  );
}

export default function DrawScreen() {
  const { colors } = useTheme();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const [source, setSource] = useState<"numbers" | "names" | "wheel">("numbers");
  const [wheelWinner, setWheelWinner] = useState<string | null>(null);
  const [wheelSent, setWheelSent] = useState(false);
  const [mode, setMode] = useState<"pick" | "groups">("pick");
  const [min, setMin] = useState("1");
  const [max, setMax] = useState("90");
  const [count, setCount] = useState("1");
  const [unique, setUnique] = useState(true);
  const [groupBy, setGroupBy] = useState<"count" | "size">("count");
  const [groupValue, setGroupValue] = useState("2");
  const [members, setMembers] = useState<Member[]>([]);
  const [present, setPresent] = useState<Record<string, boolean>>({});
  const [result, setResult] = useState<Draw | null>(null);
  const [history, setHistory] = useState<Draw[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState<Record<string, boolean>>({});

  const sendToChat = async (d: Draw) => {
    try {
      await apiFetch("/messages", { method: "POST", body: JSON.stringify({ text: drawToText(d) }) });
      setSent((s) => ({ ...s, [d.id]: true }));
    } catch (e: any) { setErr(e.message); }
  };

  const load = useCallback(async () => {
    const [u, d] = await Promise.all([apiFetch("/users"), apiFetch("/draws")]);
    const list: Member[] = (u.users || []).filter((m: Member) => !m.disabled)
      .sort((a: Member, b: Member) => `${a.surname} ${a.name}`.localeCompare(`${b.surname} ${b.name}`));
    setMembers(list);
    setPresent((p) => Object.fromEntries(list.map((m) => [m.id, p[m.id] ?? true])));
    setHistory(d.draws || []);
  }, []);
  useFocusEffect(useCallback(() => { if (user?.role === "ADMIN") load().catch(() => {}); }, [load, user?.role]));

  if (user?.role !== "ADMIN") {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface, padding: spacing.lg }}>
        <Stack.Screen options={{ title: "🎲 Estrattore" }} />
        <EmptyState emoji="🔒" text="L'estrattore è riservato ai rappresentanti" />
      </View>
    );
  }

  const presentIds = members.filter((m) => present[m.id]).map((m) => m.id);

  const run = async () => {
    setErr(null);
    const body: any = { source, mode, unique, group_by: groupBy };
    if (source === "numbers") {
      body.min = toInt(min); body.max = toInt(max);
      if (isNaN(body.min) || isNaN(body.max)) { setErr("Scrivi due numeri interi (es. da 1 a 90)"); return; }
    } else {
      if (!presentIds.length) { setErr("Seleziona almeno una persona"); return; }
      body.user_ids = presentIds;
    }
    if (mode === "pick") {
      body.count = toInt(count);
      if (isNaN(body.count) || body.count < 1) { setErr("Quanti ne vuoi estrarre? (almeno 1)"); return; }
    } else {
      body.group_value = toInt(groupValue);
      if (isNaN(body.group_value) || body.group_value < 1) { setErr("Scrivi quanti gruppi (o quanti per gruppo)"); return; }
    }
    setBusy(true);
    try {
      const r = await apiFetch("/draw", { method: "POST", body: JSON.stringify(body) });
      setResult(r.draw);
      setHistory((h) => [r.draw, ...h].slice(0, 20));
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };

  const ResultView = ({ d, big }: { d: Draw; big?: boolean }) => (
    <View style={{ gap: spacing.sm }}>
      {d.items && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
          {d.items.map((x, i) => (
            <View key={i} style={{ paddingHorizontal: big ? spacing.lg : spacing.sm, paddingVertical: big ? spacing.md : 4, borderRadius: radius.md, backgroundColor: big ? colors.brandPrimary : colors.surfaceTertiary }}>
              <Text style={{ color: big ? colors.onBrandPrimary : colors.onSurface, fontWeight: "900", fontSize: big ? (typeof x === "number" ? 28 : 18) : 13 }}>
                {d.items!.length > 1 && typeof x === "string" ? `${i + 1}. ` : ""}{x}
              </Text>
            </View>
          ))}
        </View>
      )}
      {d.groups?.map((g, i) => (
        <View key={i} style={{ backgroundColor: colors.surfaceTertiary, borderRadius: radius.md, padding: big ? spacing.md : spacing.sm }}>
          <Text style={{ color: colors.brandPrimary, fontWeight: "900", fontSize: big ? 14 : 12 }}>Gruppo {i + 1} ({g.length})</Text>
          <Text style={{ color: colors.onSurface, fontSize: big ? 16 : 13, fontWeight: big ? "700" : "500", marginTop: 2 }}>{g.join(", ")}</Text>
        </View>
      ))}
    </View>
  );

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface }} contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: insets.bottom + spacing.xxl }} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: "🎲 Estrattore" }} />

      <Card style={{ gap: spacing.md }}>
        <Seg testPrefix="draw-source" value={source} onChange={(v) => { setSource(v); setResult(null); }} options={[{ v: "numbers", l: "🔢 Numeri" }, { v: "names", l: "👥 Nomi" }, { v: "wheel", l: "🎡 Ruota" }]} />
        {source !== "wheel" && <Seg testPrefix="draw-mode" value={mode} onChange={(v) => { setMode(v); setResult(null); }} options={[{ v: "pick", l: "Estrai" }, { v: "groups", l: "Dividi in gruppi" }]} />}

        {source === "numbers" && (
          <View style={{ flexDirection: "row", gap: spacing.sm }}>
            <Field label="Da" value={min} onChange={setMin} testID="draw-min" />
            <Field label="A" value={max} onChange={setMax} testID="draw-max" />
          </View>
        )}

        {source !== "numbers" && (
          <View style={{ gap: spacing.sm }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={{ color: colors.muted, fontSize: 12 }}>Partecipano: {presentIds.length}/{members.length} (togli gli assenti)</Text>
              <View style={{ flexDirection: "row", gap: spacing.md }}>
                <Pressable onPress={() => setPresent(Object.fromEntries(members.map((m) => [m.id, true])))}><Text style={{ color: colors.brandPrimary, fontWeight: "700" }}>Tutti</Text></Pressable>
                <Pressable onPress={() => setPresent(Object.fromEntries(members.map((m) => [m.id, false])))}><Text style={{ color: colors.brandPrimary, fontWeight: "700" }}>Nessuno</Text></Pressable>
              </View>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.xs }}>
              {members.map((m) => (
                <Chip key={m.id} testID={`draw-member-${m.id}`} label={`${present[m.id] ? "✓ " : ""}${m.name} ${m.surname}`} active={!!present[m.id]}
                  onPress={() => setPresent((p) => ({ ...p, [m.id]: !p[m.id] }))} />
              ))}
            </View>
          </View>
        )}

        {source === "wheel" ? (
          <View style={{ alignItems: "center", gap: spacing.md, paddingTop: spacing.sm }}>
            <Wheel
              names={members.filter((m) => present[m.id]).map((m) => (members.filter((x) => x.name === m.name).length > 1 ? `${m.name} ${m.surname.charAt(0)}.` : m.name))}
              size={Math.min(320, 300)}
              onResult={(i) => { const list = members.filter((m) => present[m.id]); setWheelWinner(`${list[i].name} ${list[i].surname}`); setWheelSent(false); }}
            />
            <Text style={{ color: colors.muted, fontSize: 12 }}>Tocca la ruota per farla girare</Text>
            {wheelWinner && (
              <View style={{ alignSelf: "stretch", gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 2, borderColor: colors.brandPrimary, alignItems: "center" }}>
                <Text style={{ color: colors.muted }}>🎡 È uscito…</Text>
                <Text testID="wheel-winner" style={{ color: colors.onSurface, fontSize: 26, fontWeight: "900" }}>{wheelWinner}</Text>
                <Button label={wheelSent ? "✅ Inviato in chat" : "💬 Invia in chat"} variant="secondary" disabled={wheelSent} style={{ alignSelf: "stretch" }}
                  onPress={async () => {
                    try { await apiFetch("/messages", { method: "POST", body: JSON.stringify({ text: `🎡 Ruota dei nomi: è uscito ${wheelWinner}!` }) }); setWheelSent(true); }
                    catch (e: any) { setErr(e.message); }
                  }} />
              </View>
            )}
            {err && <Text style={{ color: colors.error }}>{err}</Text>}
          </View>
        ) : (
          <>
        {mode === "pick" ? (
          <View style={{ gap: spacing.sm }}>
            <View style={{ flexDirection: "row", gap: spacing.sm, alignItems: "flex-end" }}>
              <Field label={source === "names" ? "Quante persone" : "Quanti numeri"} value={count} onChange={setCount} testID="draw-count" />
              {source === "numbers" && (
                <Pressable testID="draw-unique" onPress={() => setUnique((u) => !u)} style={{ flex: 1, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, alignItems: "center" }}>
                  <Text style={{ color: colors.onSurface, fontWeight: "700", fontSize: 13 }}>{unique ? "✓ Senza ripetizioni" : "Con ripetizioni"}</Text>
                </Pressable>
              )}
            </View>
          </View>
        ) : (
          <View style={{ gap: spacing.sm }}>
            <Seg testPrefix="draw-groupby" value={groupBy} onChange={setGroupBy} options={[{ v: "count", l: "N° di gruppi" }, { v: "size", l: "Quanti per gruppo" }]} />
            <Field label={groupBy === "count" ? "Quanti gruppi" : source === "names" ? "Persone per gruppo" : "Numeri per gruppo"} value={groupValue} onChange={setGroupValue} testID="draw-group-value" />
          </View>
        )}

        {err && <Text style={{ color: colors.error }}>{err}</Text>}
        <Button testID="draw-run" label={busy ? "Estrazione…" : "🎲 Estrai"} onPress={run} loading={busy} />
          </>
        )}
      </Card>

      {result && (
        <Card testID="draw-result" style={{ gap: spacing.sm, borderWidth: 2, borderColor: colors.brandPrimary }}>
          <Text style={{ color: colors.muted, fontSize: 12 }}>{result.summary}</Text>
          <ResultView d={result} big />
          <Button testID="draw-send" label={sent[result.id] ? "✅ Inviata in chat" : "💬 Invia in chat"} variant="secondary" disabled={sent[result.id]} onPress={() => sendToChat(result)} />
        </Card>
      )}

      <Text style={{ color: colors.onSurface, fontWeight: "900", fontSize: 16, marginTop: spacing.sm }}>🕑 Ultime estrazioni</Text>
      <Text style={{ color: colors.muted, fontSize: 12 }}>Ogni estrazione è casuale e viene salvata qui, così tutti i rappresentanti possono verificarla.</Text>
      {history.length === 0 ? <EmptyState emoji="🎲" text="Nessuna estrazione ancora" /> : history.map((d) => (
        <Card key={d.id} style={{ gap: spacing.xs }}>
          <Text style={{ color: colors.onSurface, fontWeight: "800" }}>{d.summary}</Text>
          <Text style={{ color: colors.muted, fontSize: 11 }}>
            {new Date(d.created_at).toLocaleString("it-IT", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · {d.by}
          </Text>
          <ResultView d={d} />
          <Pressable onPress={() => sendToChat(d)} disabled={sent[d.id]} style={{ alignSelf: "flex-end", paddingTop: 4 }}>
            <Text style={{ color: sent[d.id] ? colors.muted : colors.brandPrimary, fontWeight: "800", fontSize: 13 }}>{sent[d.id] ? "✅ Inviata" : "💬 Invia in chat"}</Text>
          </Pressable>
        </Card>
      ))}
    </ScrollView>
  );
}
