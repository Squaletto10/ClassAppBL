import React, { useCallback, useState } from "react";
import { FlatList, Modal, Pressable, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { apiFetch, useAuth } from "@/src/api";
import { useI18n } from "@/src/i18n";
import { Avatar, Button, Card, EmptyState } from "@/src/ui";
import { radius, spacing, useTheme } from "@/src/theme";

export default function Members() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const [users, setUsers] = useState<any[]>([]);
  const [target, setTarget] = useState<any | null>(null);   // persona da rimuovere
  const [newCode, setNewCode] = useState(true);             // cambia anche il codice classe
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => { const r = await apiFetch("/users"); setUsers(r.users || []); }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const patch = async (id: string, patch: any) => { await apiFetch(`/users/${id}`, { method: "PATCH", body: JSON.stringify(patch) }); await load(); };

  const askRemove = (u: any) => { setErr(""); setNotice(""); setNewCode(true); setTarget(u); };

  const remove = async () => {
    if (!target || busy) return;
    const name = `${target.name} ${target.surname}`;
    setBusy(true); setErr("");
    try {
      await apiFetch(`/users/${target.id}`, { method: "DELETE" });
    } catch (e: any) { setErr(e.message); setBusy(false); return; }
    let msg = `✅ ${name} non fa più parte della classe.`;
    if (newCode) {
      try {
        const r = await apiFetch("/class/invite/regenerate", { method: "POST" });
        msg += ` Nuovo codice classe: ${r.invite_code}`;
      } catch { msg += " Il codice classe però non è cambiato: rigeneralo dal Pannello Admin."; }
    }
    setNotice(msg); setTarget(null); setBusy(false);
    load().catch(() => {});
  };

  return (
    <>
    <FlatList
      data={users}
      keyExtractor={(u) => u.id}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: insets.bottom + spacing.xxl }}
      style={{ backgroundColor: colors.surface }}
      ListHeaderComponent={notice ? <Card><Text testID="member-notice" selectable style={{ color: colors.onSurface, fontWeight: "700" }}>{notice}</Text></Card> : null}
      ListEmptyComponent={<EmptyState emoji="👥" text="Nessuno studente" />}
      renderItem={({ item }) => (
        <Card>
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
            <Avatar name={`${item.name} ${item.surname}`} size={44} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.onSurface, fontWeight: "800", fontSize: 15 }}>{item.name} {item.surname}</Text>
              <Text style={{ color: colors.muted, fontSize: 12 }}>@{item.username} • {item.role}</Text>
              {item.muted && <Text style={{ color: colors.warning, fontSize: 11, fontWeight: "700" }}>🔇 silenziato</Text>}
              {item.disabled && <Text style={{ color: colors.error, fontSize: 11, fontWeight: "700" }}>⛔ disabilitato</Text>}
            </View>
            {user?.role === "ADMIN" && item.id !== user.id && (
              <View style={{ gap: spacing.xs }}>
                <Pressable testID={`toggle-mute-${item.id}`} onPress={() => patch(item.id, { muted: !item.muted })}>
                  <Text style={{ color: colors.brandPrimary, fontWeight: "700", fontSize: 12 }}>{item.muted ? t("unmute") : t("mute")}</Text>
                </Pressable>
                <Pressable testID={`toggle-disable-${item.id}`} onPress={() => patch(item.id, { disabled: !item.disabled })}>
                  <Text style={{ color: colors.error, fontWeight: "700", fontSize: 12 }}>{item.disabled ? t("enable") : t("disable")}</Text>
                </Pressable>
                {item.role !== "ADMIN" && (
                  <Pressable testID={`remove-${item.id}`} hitSlop={6} onPress={() => askRemove(item)}>
                    <Text style={{ color: colors.error, fontWeight: "900", fontSize: 12 }}>🗑️ Rimuovi</Text>
                  </Pressable>
                )}
              </View>
            )}
          </View>
        </Card>
      )}
    />

    <Modal visible={!!target} transparent animationType="fade" onRequestClose={() => { if (!busy) setTarget(null); }}>
      <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "center", padding: spacing.lg }}>
        <View style={{ alignSelf: "center", width: "100%", maxWidth: 420, backgroundColor: colors.surface, borderRadius: radius.lg, padding: spacing.lg, gap: spacing.md }}>
          <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "900" }}>Rimuovere {target?.name} {target?.surname}?</Text>
          <Text style={{ color: colors.onSurface }}>
            L'account viene cancellato insieme a punteggi e voti dei premi. I messaggi e i materiali già pubblicati restano. Non si può annullare.
          </Text>
          <Pressable testID="remove-newcode" accessibilityRole="checkbox" accessibilityState={{ checked: newCode }} onPress={() => setNewCode((v) => !v)} style={{ flexDirection: "row", gap: spacing.sm }}>
            <Text style={{ fontSize: 18 }}>{newCode ? "☑️" : "⬜"}</Text>
            <Text style={{ flex: 1, color: colors.onSurface, fontWeight: "700" }}>Cambia anche il codice classe, così non può iscriversi di nuovo con quello vecchio</Text>
          </Pressable>
          {!!err && <Text style={{ color: colors.error, fontWeight: "700" }}>{err}</Text>}
          <Button testID="remove-confirm" label="Rimuovi dall'app" variant="danger" loading={busy} onPress={remove} />
          <Button testID="remove-cancel" label="Annulla" variant="ghost" disabled={busy} onPress={() => setTarget(null)} />
        </View>
      </View>
    </Modal>
    </>
  );
}
