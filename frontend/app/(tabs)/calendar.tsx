import React, { useCallback, useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { apiFetch, useAuth } from "@/src/api";
import { useI18n } from "@/src/i18n";
import { Button, Card, Chip, Input } from "@/src/ui";
import { radius, spacing, useTheme } from "@/src/theme";

export const EVENT_TYPES = [
  { key: "verifica", emoji: "📝", color: "#EF4444" },
  { key: "interrogazione", emoji: "🗣️", color: "#F59E0B" },
  { key: "compito", emoji: "📘", color: "#3B82F6" },
  { key: "consegna", emoji: "📦", color: "#7C3AED" },
  { key: "evento", emoji: "🎉", color: "#10B981" },
  { key: "gita", emoji: "🚌", color: "#06B6D4" },
  { key: "assemblea", emoji: "🗳️", color: "#EC4899" },
  { key: "altro", emoji: "📌", color: "#64748B" },
];
const typeOf = (k: string) => EVENT_TYPES.find((x) => x.key === k) || EVENT_TYPES[EVENT_TYPES.length - 1];

export const IMPORTANCE = [
  { key: "bassa", label: "Bassa", color: "#64748B", flames: "" },
  { key: "normale", label: "Normale", color: "#3B82F6", flames: "" },
  { key: "alta", label: "Alta", color: "#F59E0B", flames: "❗" },
  { key: "critica", label: "Importantissimo", color: "#DC2626", flames: "🚨", adminOnly: true },
];
export const importanceOf = (k?: string) => IMPORTANCE.find((x) => x.key === (k || "normale")) || IMPORTANCE[1];
const HW_COLOR = "#0EA5E9";

const MONTHS = ["Gennaio", "Febbraio", "Marzo", "Aprile", "Maggio", "Giugno", "Luglio", "Agosto", "Settembre", "Ottobre", "Novembre", "Dicembre"];
const WEEKDAYS = ["Lun", "Mar", "Mer", "Gio", "Ven", "Sab", "Dom"];
const WEEKDAYS_LONG = ["Domenica", "Lunedì", "Martedì", "Mercoledì", "Giovedì", "Venerdì", "Sabato"];

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const longDate = (s: string) => { const d = parseYmd(s); return `${WEEKDAYS_LONG[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()].toLowerCase()} ${d.getFullYear()}`; };

/** 6x7 grid of dates starting on Monday. */
function monthGrid(year: number, month: number) {
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - offset);
  return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
}

export default function Calendar() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const isAdmin = user?.role === "ADMIN";

  const todayStr = ymd(new Date());
  const [cursor, setCursor] = useState(() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() }; });
  const [selected, setSelected] = useState(todayStr);
  const [events, setEvents] = useState<any[]>([]);
  const [homework, setHomework] = useState<any[]>([]);
  const [subjects, setSubjects] = useState<any[]>([]);

  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [type, setType] = useState("verifica");
  const [subjectId, setSubjectId] = useState<string | null>(null);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [desc, setDesc] = useState("");
  const [formErr, setFormErr] = useState<string | null>(null);
  const [importance, setImportance] = useState("normale");

  const load = useCallback(async () => {
    const [e, h, s] = await Promise.all([apiFetch("/events"), apiFetch("/homework"), apiFetch("/subjects")]);
    setEvents(e.events || []); setHomework(h.homework || []); setSubjects(s.subjects || []);
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const byDay = useMemo(() => {
    const m: Record<string, { events: any[]; homework: any[] }> = {};
    const get = (k: string) => (m[k] = m[k] || { events: [], homework: [] });
    for (const e of events) get(e.date).events.push(e);
    for (const h of homework) get(h.due_date).homework.push(h);
    for (const k of Object.keys(m)) m[k].events.sort((a, b) => (a.time || "99").localeCompare(b.time || "99"));
    return m;
  }, [events, homework]);

  const grid = useMemo(() => monthGrid(cursor.y, cursor.m), [cursor]);
  const day = byDay[selected] || { events: [], homework: [] };
  const subjName = (id?: string | null) => subjects.find((s) => s.id === id)?.name;

  const shift = (delta: number) => setCursor(({ y, m }) => { const d = new Date(y, m + delta, 1); return { y: d.getFullYear(), m: d.getMonth() }; });
  const goToday = () => { const d = new Date(); setCursor({ y: d.getFullYear(), m: d.getMonth() }); setSelected(todayStr); };
  const pick = (d: Date) => { setSelected(ymd(d)); if (d.getMonth() !== cursor.m) setCursor({ y: d.getFullYear(), m: d.getMonth() }); };

  const openCreate = () => { setDate(selected); setTime(""); setTitle(""); setDesc(""); setSubjectId(null); setType("verifica"); setImportance("normale"); setFormErr(null); setCreating(true); };
  const create = async () => {
    setFormErr(null);
    if (!title.trim()) { setFormErr("Scrivi un titolo"); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { setFormErr("Data nel formato AAAA-MM-GG"); return; }
    if (time && !/^\d{1,2}:\d{2}$/.test(time)) { setFormErr("Ora nel formato HH:MM"); return; }
    try {
      await apiFetch("/events", { method: "POST", body: JSON.stringify({ title, type, subject_id: subjectId, date, time: time || null, description: desc, importance }) });
    } catch (e: any) { setFormErr(e.message); return; }
    setCreating(false); setSelected(date); const d = parseYmd(date); setCursor({ y: d.getFullYear(), m: d.getMonth() }); await load();
  };
  const del = async (id: string) => { await apiFetch(`/events/${id}`, { method: "DELETE" }); await load(); };
  const toggleHw = async (id: string) => { await apiFetch(`/homework/${id}/toggle`, { method: "POST" }); await load(); };

  const monthCount = events.filter((e) => { const d = parseYmd(e.date); return d.getFullYear() === cursor.y && d.getMonth() === cursor.m; }).length;

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface, paddingTop: insets.top }}>
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl + 64 }}>
        <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.lg, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ color: colors.onSurface, fontSize: 28, fontWeight: "900" }}>📅 {t("calendar")}</Text>
          <Pressable testID="cal-today" onPress={goToday} style={{ paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.brandTertiary }}>
            <Text style={{ color: colors.onBrandTertiary, fontWeight: "800", fontSize: 12 }}>{t("today")}</Text>
          </Pressable>
        </View>

        {/* Month grid */}
        <View style={{ margin: spacing.lg, backgroundColor: colors.surfaceSecondary, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.md }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: spacing.md }}>
            <Pressable testID="cal-prev" onPress={() => shift(-1)} hitSlop={10} style={{ padding: spacing.sm }}><Text style={{ color: colors.brandPrimary, fontSize: 22, fontWeight: "900" }}>‹</Text></Pressable>
            <View style={{ alignItems: "center" }}>
              <Text testID="cal-month-label" style={{ color: colors.onSurface, fontSize: 18, fontWeight: "900" }}>{MONTHS[cursor.m]} {cursor.y}</Text>
              <Text style={{ color: colors.muted, fontSize: 11 }}>{monthCount} {monthCount === 1 ? "evento" : "eventi"}</Text>
            </View>
            <Pressable testID="cal-next" onPress={() => shift(1)} hitSlop={10} style={{ padding: spacing.sm }}><Text style={{ color: colors.brandPrimary, fontSize: 22, fontWeight: "900" }}>›</Text></Pressable>
          </View>
          <View style={{ flexDirection: "row" }}>
            {WEEKDAYS.map((w, i) => (
              <Text key={w} style={{ width: `${100 / 7}%`, textAlign: "center", color: i >= 5 ? colors.error : colors.muted, fontSize: 11, fontWeight: "800", marginBottom: spacing.xs }}>{w}</Text>
            ))}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
            {grid.map((d) => {
              const k = ymd(d);
              const inMonth = d.getMonth() === cursor.m;
              const isSel = k === selected;
              const isToday = k === todayStr;
              const info = byDay[k];
              const dots = [...(info?.events || []).map((e) => typeOf(e.type).color), ...((info?.homework || []).length ? [HW_COLOR] : [])].slice(0, 4);
              const hasCritical = (info?.events || []).some((e) => e.importance === "critica");
              return (
                <Pressable key={k} testID={`cal-day-${k}`} onPress={() => pick(d)} style={{ width: `${100 / 7}%`, aspectRatio: 1, padding: 2 }}>
                  <View style={{
                    flex: 1, borderRadius: radius.md, alignItems: "center", justifyContent: "center",
                    backgroundColor: isSel ? colors.brandPrimary : isToday ? colors.brandTertiary : "transparent",
                    borderWidth: hasCritical && !isSel ? 2 : 0, borderColor: "#DC2626",
                  }}>
                    <Text style={{
                      fontSize: 15, fontWeight: isSel || isToday ? "900" : "600",
                      color: isSel ? colors.onBrandPrimary : !inMonth ? colors.borderStrong : isToday ? colors.onBrandTertiary : colors.onSurface,
                    }}>{d.getDate()}</Text>
                    <View style={{ flexDirection: "row", gap: 2, height: 6, marginTop: 2 }}>
                      {dots.map((c, i) => <View key={i} style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: isSel ? colors.onBrandPrimary : c, opacity: inMonth ? 1 : 0.4 }} />)}
                    </View>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Selected day */}
        <View style={{ paddingHorizontal: spacing.lg, gap: spacing.md }}>
          <Text testID="cal-selected-label" style={{ color: colors.onSurface, fontSize: 20, fontWeight: "900" }}>{longDate(selected)}</Text>

          {day.events.length === 0 && day.homework.length === 0 && (
            <Card><Text style={{ color: colors.muted, textAlign: "center" }}>🌤️ {t("nothingThisDay")}</Text></Card>
          )}

          {day.events.map((e) => {
            const tt = typeOf(e.type);
            const imp = importanceOf(e.importance);
            const critical = imp.key === "critica";
            const subj = subjName(e.subject_id);
            return (
              <Card key={e.id} testID={`cal-event-${e.id}`} style={{ borderLeftWidth: 5, borderLeftColor: critical ? imp.color : tt.color, ...(critical ? { borderColor: imp.color, borderWidth: 2, backgroundColor: "#FEF2F2" } : {}) }}>
                {critical && <Text style={{ color: imp.color, fontWeight: "900", fontSize: 12, marginBottom: spacing.sm }}>🚨 AVVISO IMPORTANTISSIMO DEI RAPPRESENTANTI</Text>}
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm }}>
                  <View style={{ flexDirection: "row", gap: spacing.xs, flexWrap: "wrap", flex: 1 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs, paddingHorizontal: spacing.sm, paddingVertical: 3, borderRadius: radius.pill, backgroundColor: tt.color + "22" }}>
                      <Text style={{ fontSize: 12 }}>{tt.emoji}</Text>
                      <Text style={{ color: tt.color, fontSize: 11, textTransform: "uppercase", fontWeight: "900" }}>{t(e.type as any)}</Text>
                    </View>
                    {imp.key !== "normale" && !critical && (
                      <View style={{ paddingHorizontal: spacing.sm, paddingVertical: 3, borderRadius: radius.pill, backgroundColor: imp.color + "22" }}>
                        <Text style={{ color: imp.color, fontSize: 11, fontWeight: "900" }}>{imp.flames} {imp.label.toUpperCase()}</Text>
                      </View>
                    )}
                  </View>
                  {e.time ? <Text style={{ color: critical ? "#0F172A" : colors.onSurface, fontWeight: "900", fontSize: 15 }}>🕒 {e.time}</Text> : <Text style={{ color: colors.muted, fontSize: 12 }}>Tutto il giorno</Text>}
                </View>
                <Text style={{ color: critical ? "#0F172A" : colors.onSurface, fontWeight: "900", fontSize: 18, marginTop: spacing.sm }}>{e.title}</Text>
                {subj ? <Text style={{ color: colors.brandPrimary, fontWeight: "700", marginTop: 2 }}>📚 {subj}</Text> : null}
                {e.description ? <Text style={{ color: critical ? "#334155" : colors.onSurfaceSecondary, marginTop: spacing.sm, fontSize: 15, lineHeight: 21 }}>{e.description}</Text> : null}
                {e.author_name ? <Text style={{ color: colors.muted, fontSize: 11, marginTop: spacing.sm }}>Aggiunto da {e.author_name}</Text> : null}
                {(isAdmin || e.author_id === user?.id) && (
                  <Pressable testID={`del-event-${e.id}`} onPress={() => del(e.id)} style={{ marginTop: spacing.md, alignSelf: "flex-start" }}>
                    <Text style={{ color: colors.error, fontWeight: "700" }}>🗑️ {t("delete")}</Text>
                  </Pressable>
                )}
              </Card>
            );
          })}

          {day.homework.length > 0 && (
            <Text style={{ color: colors.onSurface, fontWeight: "800", fontSize: 16, marginTop: spacing.sm }}>📘 {t("dueHomework")}</Text>
          )}
          {day.homework.map((h) => (
            <Card key={h.id} testID={`cal-hw-${h.id}`} style={{ borderLeftWidth: 5, borderLeftColor: HW_COLOR }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
                <Pressable testID={`cal-hw-toggle-${h.id}`} onPress={() => toggleHw(h.id)} hitSlop={8}
                  style={{ width: 26, height: 26, borderRadius: 8, borderWidth: 2, borderColor: h.completed ? colors.success : colors.borderStrong, backgroundColor: h.completed ? colors.success : "transparent", alignItems: "center", justifyContent: "center" }}>
                  {h.completed && <Text style={{ color: "#fff", fontWeight: "900" }}>✓</Text>}
                </Pressable>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.onSurface, fontWeight: "800", fontSize: 15, textDecorationLine: h.completed ? "line-through" : "none" }}>{h.title}</Text>
                  {subjName(h.subject_id) ? <Text style={{ color: colors.brandPrimary, fontSize: 12, fontWeight: "700" }}>{subjName(h.subject_id)}</Text> : null}
                  {h.description ? <Text style={{ color: colors.onSurfaceSecondary, fontSize: 13, marginTop: 2 }}>{h.description}</Text> : null}
                </View>
              </View>
            </Card>
          ))}

          {/* Legend */}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.md, marginTop: spacing.md }}>
            {[...EVENT_TYPES.map((x) => ({ c: x.color, l: t(x.key as any) })), { c: HW_COLOR, l: "Compiti" }].map((x) => (
              <View key={x.l} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: x.c }} />
                <Text style={{ color: colors.muted, fontSize: 11 }}>{x.l}</Text>
              </View>
            ))}
          </View>
        </View>
      </ScrollView>

      <View style={{ position: "absolute", left: spacing.lg, right: spacing.lg, bottom: insets.bottom + spacing.md }}>
        <Button testID="show-create-event" label={`+ ${t("newEvent")}`} onPress={openCreate} />
      </View>

      <Modal visible={creating} animationType="slide" transparent onRequestClose={() => setCreating(false)}>
        <View style={{ flex: 1, backgroundColor: "rgba(15,23,42,0.4)", justifyContent: "flex-end" }}>
          <View style={{ backgroundColor: colors.surface, borderTopLeftRadius: 28, borderTopRightRadius: 28, maxHeight: "92%" }}>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.xl, paddingBottom: insets.bottom + spacing.lg, gap: spacing.md }}>
              <Text style={{ color: colors.onSurface, fontSize: 20, fontWeight: "900" }}>{t("newEvent")}</Text>
              <Input testID="event-title-input" value={title} onChangeText={setTitle} placeholder={t("title")} />
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
                {EVENT_TYPES.map((tt) => (
                  <Chip key={tt.key} label={`${tt.emoji} ${t(tt.key as any)}`} active={type === tt.key} onPress={() => setType(tt.key)} testID={`type-${tt.key}`} />
                ))}
              </ScrollView>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
                <Chip label="Nessuna materia" active={subjectId === null} onPress={() => setSubjectId(null)} />
                {subjects.map((s) => <Chip key={s.id} label={s.name} active={subjectId === s.id} onPress={() => setSubjectId(s.id)} testID={`event-subj-${s.id}`} />)}
              </ScrollView>
              <Text style={{ color: colors.onSurface, fontWeight: "800" }}>Importanza</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
                {IMPORTANCE.filter((x) => !x.adminOnly || isAdmin).map((x) => (
                  <Pressable key={x.key} testID={`imp-${x.key}`} onPress={() => setImportance(x.key)}
                    style={{ paddingHorizontal: spacing.md, height: 36, justifyContent: "center", borderRadius: radius.pill, borderWidth: 2, borderColor: x.color, backgroundColor: importance === x.key ? x.color : "transparent" }}>
                    <Text style={{ color: importance === x.key ? "#fff" : x.color, fontWeight: "800", fontSize: 13 }}>{x.flames ? x.flames + " " : ""}{x.label}</Text>
                  </Pressable>
                ))}
              </View>
              {importance === "critica" && <Text style={{ color: "#DC2626", fontSize: 12 }}>Comparirà come avviso a schermo nella home di tutta la classe.</Text>}
              <View style={{ flexDirection: "row", gap: spacing.sm }}>
                <View style={{ flex: 3 }}><Input testID="event-date-input" value={date} onChangeText={setDate} placeholder="AAAA-MM-GG" /></View>
                <View style={{ flex: 2 }}><Input testID="event-time-input" value={time} onChangeText={setTime} placeholder="HH:MM" /></View>
              </View>
              <Input testID="event-desc-input" value={desc} onChangeText={setDesc} placeholder={t("description")} multiline />
              {formErr && <Text style={{ color: colors.error }}>{formErr}</Text>}
              <View style={{ flexDirection: "row", gap: spacing.sm }}>
                <View style={{ flex: 1 }}><Button label={t("cancel")} onPress={() => setCreating(false)} variant="secondary" /></View>
                <View style={{ flex: 1 }}><Button testID="create-event-button" label={t("save")} onPress={create} /></View>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}
