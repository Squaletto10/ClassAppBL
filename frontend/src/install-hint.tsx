// On the web (not yet installed): explains how to add the app to the home screen.
import React, { useEffect, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { radius, spacing, useTheme } from "./theme";

type Mode = "ios" | "android" | "prompt" | null;

export function InstallHint() {
  const { colors } = useTheme();
  const [mode, setMode] = useState<Mode>(null);
  const [deferred, setDeferred] = useState<any>(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as any).standalone;
    if (standalone || localStorage.getItem("cs.installHint") === "off") return;
    const ua = navigator.userAgent || "";
    const ios = /iPhone|iPad|iPod/.test(ua) || (ua.includes("Mac") && "ontouchend" in document);
    if (ios) setMode("ios");
    else if (/Android/.test(ua)) setMode("android");
    const onPrompt = (e: any) => { e.preventDefault(); setDeferred(e); setMode("prompt"); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  if (!mode || hidden) return null;
  const close = () => { setHidden(true); try { localStorage.setItem("cs.installHint", "off"); } catch {} };
  const install = async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; setDeferred(null); setHidden(true); };

  return (
    <View testID="install-hint" style={{ backgroundColor: colors.surfaceSecondary, borderRadius: radius.lg, padding: spacing.md, borderWidth: 1, borderColor: colors.border, gap: spacing.xs }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: colors.onSurface, fontWeight: "900" }}>📲 Installa ClassApp</Text>
        <Pressable onPress={close} hitSlop={10}><Text style={{ color: colors.muted, fontSize: 16 }}>✕</Text></Pressable>
      </View>
      {mode === "ios" && (
        <Text style={{ color: colors.onSurfaceSecondary, fontSize: 13, lineHeight: 19 }}>
          In Safari tocca <Text style={{ fontWeight: "800" }}>Condividi</Text> (il quadrato con la freccia ⬆️), poi <Text style={{ fontWeight: "800" }}>"Aggiungi alla schermata Home"</Text>. L'app si aprirà a schermo intero come le altre.
        </Text>
      )}
      {mode === "android" && (
        <Text style={{ color: colors.onSurfaceSecondary, fontSize: 13, lineHeight: 19 }}>
          In Chrome tocca il menu <Text style={{ fontWeight: "800" }}>⋮</Text> in alto a destra, poi <Text style={{ fontWeight: "800" }}>"Installa app"</Text> (o "Aggiungi a schermata Home").
        </Text>
      )}
      {mode === "prompt" && (
        <Pressable testID="install-button" onPress={install} style={{ backgroundColor: colors.brandPrimary, borderRadius: radius.pill, paddingVertical: spacing.sm, alignItems: "center", marginTop: spacing.xs }}>
          <Text style={{ color: colors.onBrandPrimary, fontWeight: "800" }}>Installa l'app</Text>
        </Pressable>
      )}
    </View>
  );
}
