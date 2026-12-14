// Push notifications for the installed web app (iPhone: Home screen app, iOS 16.4+; Android: Chrome).
import React, { useCallback, useEffect, useState } from "react";
import { Platform, Pressable, Switch, Text, View } from "react-native";
import { apiFetch } from "./api";
import { radius, spacing, useTheme } from "./theme";

type Support = "ok" | "ios-install" | "unsupported" | "denied";

const isWeb = Platform.OS === "web" && typeof window !== "undefined";
const isIOS = () => isWeb && /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = () =>
  isWeb && (window.matchMedia?.("(display-mode: standalone)").matches || (navigator as any).standalone === true);

export function pushSupport(): Support {
  if (!isWeb) return "unsupported";
  const hasApis = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (isIOS() && !isStandalone()) return "ios-install";   // on iPhone they only work from the Home screen app
  if (!hasApis) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  return "ok";
}

/** Registers the service worker at startup (needed so tapping a notification opens the app). */
export function registerServiceWorker() {
  if (!isWeb || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

function b64ToBytes(b64: string) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function currentSubscription() {
  if (!isWeb || !("serviceWorker" in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return reg ? reg.pushManager.getSubscription() : null;
}

/** Asks permission and subscribes this device. Must be called from a tap (iPhone requires it). */
export async function enablePush() {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error(perm === "denied"
    ? "Hai negato le notifiche: riattivale dalle impostazioni del telefono"
    : "Permesso non concesso");
  const reg = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  const { public_key } = await apiFetch("/push/key");
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(public_key) });
  const j = sub.toJSON() as any;
  await apiFetch("/push/subscribe", { method: "POST", body: JSON.stringify({ endpoint: j.endpoint, keys: j.keys }) });
}

export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  await apiFetch("/push/unsubscribe", { method: "POST", body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

export function usePushState() {
  const [support, setSupport] = useState<Support>("unsupported");
  const [enabled, setEnabled] = useState(false);
  const refresh = useCallback(async () => {
    const s = pushSupport();
    setSupport(s);
    setEnabled(s === "ok" && Notification.permission === "granted" && !!(await currentSubscription()));
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  return { support, enabled, refresh };
}

const PREF_LABELS: { key: string; label: string; adminOnly?: boolean }[] = [
  { key: "critical", label: "🚨 Avvisi importantissimi" },
  { key: "polls", label: "📊 Nuovi sondaggi" },
  { key: "announcements", label: "📢 Annunci" },
  { key: "chat", label: "💬 Messaggi della chat" },
  { key: "suggestions", label: "🙋 Domande e proposte anonime", adminOnly: true },
];

function Hint({ support }: { support: Support }) {
  const { colors } = useTheme();
  const text = support === "ios-install"
    ? "Su iPhone le notifiche arrivano solo dall'app installata: in Safari tocca Condividi ⬆️ → \"Aggiungi alla schermata Home\", poi apri ClassApp dall'icona (serve iOS 16.4 o successivo)."
    : support === "denied"
      ? "Le notifiche sono bloccate. Riattivale dalle impostazioni del telefono (Impostazioni → Notifiche → ClassApp) e riapri l'app."
      : "Questo browser non supporta le notifiche. Su Android usa Chrome, su iPhone installa l'app dalla schermata Home.";
  return <Text style={{ color: colors.onSurfaceSecondary, fontSize: 13, lineHeight: 19 }}>{text}</Text>;
}

/** Full card for the profile: switch on/off, choose what to receive, send a test. */
export function NotificationsCard({ isAdmin }: { isAdmin: boolean }) {
  const { colors } = useTheme();
  const { support, enabled, refresh } = usePushState();
  const [prefs, setPrefs] = useState<Record<string, boolean> | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => { apiFetch("/push/prefs").then((r) => setPrefs(r.prefs)).catch(() => {}); }, []);

  const toggleMain = async () => {
    setMsg(null); setBusy(true);
    try {
      if (enabled) { await disablePush(); setMsg("Notifiche disattivate su questo dispositivo"); }
      else { await enablePush(); setMsg("Notifiche attivate ✅"); }
    } catch (e: any) { setMsg(e.message); }
    finally { setBusy(false); refresh(); }
  };
  const setPref = async (key: string, value: boolean) => {
    setPrefs((p) => ({ ...(p || {}), [key]: value }));
    try { const r = await apiFetch("/push/prefs", { method: "PUT", body: JSON.stringify({ [key]: value }) }); setPrefs(r.prefs); }
    catch (e: any) { setMsg(e.message); }
  };
  const test = async () => {
    setMsg(null);
    try { const r = await apiFetch("/push/test", { method: "POST" }); setMsg(r.sent ? "Notifica di prova inviata: dovrebbe arrivare tra pochi secondi" : "Invio non riuscito, riprova ad attivarle"); }
    catch (e: any) { setMsg(e.message); }
  };

  return (
    <View testID="notifications-card" style={{ gap: spacing.md }}>
      <Text style={{ color: colors.onSurface, fontWeight: "900", fontSize: 16 }}>🔔 Notifiche</Text>
      {support !== "ok" ? <Hint support={support} /> : (
        <>
          <Pressable testID="push-toggle" onPress={toggleMain} disabled={busy}
            style={{ backgroundColor: enabled ? colors.surfaceTertiary : colors.brandPrimary, borderRadius: radius.md, padding: spacing.md, alignItems: "center", opacity: busy ? 0.6 : 1 }}>
            <Text style={{ color: enabled ? colors.onSurface : colors.onBrandPrimary, fontWeight: "800" }}>
              {busy ? "Attendi…" : enabled ? "Disattiva su questo dispositivo" : "🔔 Attiva le notifiche"}
            </Text>
          </Pressable>
          {enabled && (
            <Pressable testID="push-test" onPress={test}>
              <Text style={{ color: colors.brandPrimary, fontWeight: "700" }}>Invia una notifica di prova</Text>
            </Pressable>
          )}
        </>
      )}
      {prefs && (
        <View style={{ gap: spacing.sm }}>
          <Text style={{ color: colors.muted, fontSize: 12 }}>Cosa vuoi ricevere</Text>
          {PREF_LABELS.filter((p) => !p.adminOnly || isAdmin).map((p) => (
            <View key={p.key} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ color: colors.onSurface, flex: 1 }}>{p.label}</Text>
              <Switch testID={`pref-${p.key}`} value={!!prefs[p.key]} onValueChange={(v) => setPref(p.key, v)} />
            </View>
          ))}
        </View>
      )}
      {msg && <Text style={{ color: colors.onSurfaceSecondary, fontSize: 13 }}>{msg}</Text>}
    </View>
  );
}

/** Small banner on the home page inviting to switch notifications on (once, dismissable). */
export function PushPrompt() {
  const { colors } = useTheme();
  const { support, enabled, refresh } = usePushState();
  const [hidden, setHidden] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { try { setHidden(localStorage.getItem("cs.pushPrompt") === "off"); } catch { setHidden(false); } }, []);
  if (!isWeb || hidden || enabled || support === "unsupported" || support === "denied") return null;
  const close = () => { setHidden(true); try { localStorage.setItem("cs.pushPrompt", "off"); } catch {} };
  const on = async () => { setErr(null); try { await enablePush(); await refresh(); } catch (e: any) { setErr(e.message); } };
  return (
    <View testID="push-prompt" style={{ backgroundColor: colors.surfaceSecondary, borderRadius: radius.lg, padding: spacing.md, borderWidth: 1, borderColor: colors.border, gap: spacing.sm }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text style={{ color: colors.onSurface, fontWeight: "900" }}>🔔 Non perderti niente</Text>
        <Pressable onPress={close} hitSlop={10}><Text style={{ color: colors.muted, fontSize: 16 }}>✕</Text></Pressable>
      </View>
      {support === "ios-install" ? <Hint support={support} /> : (
        <>
          <Text style={{ color: colors.onSurfaceSecondary, fontSize: 13 }}>Ricevi sul telefono avvisi importanti, nuovi sondaggi e annunci.</Text>
          <Pressable testID="push-prompt-on" onPress={on} style={{ backgroundColor: colors.brandPrimary, borderRadius: radius.md, padding: spacing.sm, alignItems: "center" }}>
            <Text style={{ color: colors.onBrandPrimary, fontWeight: "800" }}>Attiva le notifiche</Text>
          </Pressable>
        </>
      )}
      {err && <Text style={{ color: colors.error, fontSize: 12 }}>{err}</Text>}
    </View>
  );
}
