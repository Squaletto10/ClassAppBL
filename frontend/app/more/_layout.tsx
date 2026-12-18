import { Stack } from "expo-router";
import { useI18n } from "@/src/i18n";

export default function MoreLayout() {
  const { t } = useI18n();
  return (
    <Stack screenOptions={{ headerShown: true, headerTitleStyle: { fontWeight: "800" } }}>
      <Stack.Screen name="homework" options={{ title: `📝 ${t("homework")}` }} />
      <Stack.Screen name="announcements" options={{ title: `📢 ${t("announcements")}` }} />
      <Stack.Screen name="members" options={{ title: `👥 ${t("classMembers")}` }} />
      <Stack.Screen name="admin" options={{ title: "🛠️ Admin" }} />
      <Stack.Screen name="premi" options={{ title: "🏆 Premi della classe" }} />
      <Stack.Screen name="quiz" options={{ title: "🧠 Quiz" }} />
      <Stack.Screen name="obbligo" options={{ title: "🔥 Obbligo o Verità" }} />
      <Stack.Screen name="corsa" options={{ title: "🎒 Corri in classe" }} />
      <Stack.Screen name="volo" options={{ title: "✈️ Aeroplanino" }} />
      <Stack.Screen name="bicipite" options={{ title: "💪 Bicipite" }} />
    </Stack>
  );
}
