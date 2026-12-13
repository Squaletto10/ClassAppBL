// Attachments: pick files / photos, upload them, show and open them.
import React, { useEffect, useState } from "react";
import { ActivityIndicator, Image as RNImage, Linking, Platform, Pressable, Text, View } from "react-native";
import { Image } from "expo-image";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import * as WebBrowser from "expo-web-browser";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import { apiUpload, fileUrl } from "./api";
import { useI18n } from "./i18n";
import { radius, spacing, useTheme } from "./theme";

export type Attachment = { path: string; name: string; type: string; size: number };

const isImage = (a: Attachment) => (a.type || "").startsWith("image/");

export function fileEmoji(a: Attachment) {
  const t = a.type || "";
  const n = (a.name || "").toLowerCase();
  if (t.startsWith("image/")) return "🖼️";
  if (t.startsWith("video/")) return "🎬";
  if (t.startsWith("audio/")) return "🎧";
  if (t === "application/pdf" || n.endsWith(".pdf")) return "📕";
  if (/\.(docx?|odt|rtf|txt)$/.test(n)) return "📝";
  if (/\.(xlsx?|ods|csv)$/.test(n)) return "📊";
  if (/\.(pptx?|odp|key)$/.test(n)) return "📽️";
  if (/\.(zip|rar|7z)$/.test(n)) return "🗜️";
  return "📎";
}

export function formatSize(b: number) {
  if (!b) return "";
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

const MAX_SIDE = 1600; // px: still sharp enough to read a whiteboard or a page, ~300 KB instead of 3-4 MB

/** Shrinks a photo before upload (saves space and data). Animated GIFs and failures keep the original. */
export async function shrinkPhoto(item: { uri: string; name: string; type: string }, width?: number, height?: number) {
  if (item.type === "image/gif") return item;
  try {
    const big = Math.max(width || 0, height || 0);
    const actions = big > MAX_SIDE
      ? [{ resize: (width || 0) >= (height || 0) ? { width: MAX_SIDE } : { height: MAX_SIDE } }]
      : [];
    const r = await manipulateAsync(item.uri, actions, { compress: 0.72, format: SaveFormat.JPEG });
    return { uri: r.uri, name: item.name.replace(/\.[^.]+$/, "") + ".jpg", type: "image/jpeg" };
  } catch {
    return item;
  }
}

export async function openAttachment(a: Attachment) {
  const url = await fileUrl(a.path);
  if (Platform.OS === "web") { window.open(url, "_blank"); return; }
  try { await WebBrowser.openBrowserAsync(url); } catch { Linking.openURL(url); }
}

/** Buttons to add files, gallery photos or a camera photo; uploads immediately. */
export function AttachmentPicker({ onAdded }: { onAdded: (a: Attachment) => void }) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const upload = async (items: { uri: string; name: string; type: string }[]) => {
    setErr(null); setBusy(true);
    try {
      for (const it of items) onAdded(await apiUpload(it.uri, it.name, it.type));
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };

  const pickFile = async () => {
    const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (r.canceled) return;
    setBusy(true);
    const items = await Promise.all(r.assets.map(async (a) => {
      const item = { uri: a.uri, name: a.name, type: a.mimeType || "application/octet-stream" };
      if (!item.type.startsWith("image/")) return item;
      // photos chosen as files get shrunk too
      const size = await new Promise<{ w: number; h: number } | null>((res) =>
        RNImage.getSize(a.uri, (w, h) => res({ w, h }), () => res(null)));
      return size ? shrinkPhoto(item, size.w, size.h) : item;
    }));
    await upload(items);
  };
  const fromAsset = async (a: ImagePicker.ImagePickerAsset, i: number) => {
    const ext = (a.mimeType || "image/jpeg").split("/")[1] || "jpg";
    const item = { uri: a.uri, name: a.fileName || `foto-${Date.now()}-${i}.${ext}`, type: a.mimeType || "image/jpeg" };
    return a.type === "video" ? item : shrinkPhoto(item, a.width, a.height);
  };
  const pickPhoto = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images", "videos"], allowsMultipleSelection: true, quality: 1 });
    if (r.canceled) return;
    setBusy(true);
    await upload(await Promise.all(r.assets.map(fromAsset)));
  };
  const takePhoto = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) { setErr("Permesso fotocamera negato"); return; }
    const r = await ImagePicker.launchCameraAsync({ quality: 1 });
    if (r.canceled) return;
    setBusy(true);
    await upload(await Promise.all(r.assets.map(fromAsset)));
  };

  const Btn = ({ emoji, label, onPress, testID }: any) => (
    <Pressable testID={testID} onPress={onPress} disabled={busy}
      style={({ pressed }) => ({ flex: 1, alignItems: "center", paddingVertical: spacing.md, borderRadius: radius.md, borderWidth: 1, borderStyle: "dashed", borderColor: colors.borderStrong, backgroundColor: colors.surfaceSecondary, opacity: pressed || busy ? 0.6 : 1 })}>
      <Text style={{ fontSize: 20 }}>{emoji}</Text>
      <Text style={{ color: colors.onSurface, fontWeight: "700", fontSize: 12, marginTop: 2 }}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={{ gap: spacing.sm }}>
      <View style={{ flexDirection: "row", gap: spacing.sm }}>
        <Btn testID="attach-file" emoji="📎" label={t("attachFile")} onPress={pickFile} />
        <Btn testID="attach-photo" emoji="🖼️" label={t("attachPhoto")} onPress={pickPhoto} />
        {Platform.OS !== "web" && <Btn testID="attach-camera" emoji="📷" label={t("attachCamera")} onPress={takePhoto} />}
      </View>
      {busy && <View style={{ flexDirection: "row", gap: spacing.sm, alignItems: "center" }}><ActivityIndicator color={colors.brandPrimary} /><Text style={{ color: colors.muted }}>{t("uploading")}</Text></View>}
      {err && <Text style={{ color: colors.error, fontSize: 12 }}>{err}</Text>}
    </View>
  );
}

function Thumb({ a, size }: { a: Attachment; size: number }) {
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => { fileUrl(a.path).then(setUri); }, [a.path]);
  if (!uri) return <View style={{ width: size, height: size }} />;
  return <Image source={{ uri }} style={{ width: size, height: size, borderRadius: radius.md }} contentFit="cover" />;
}

/** Images as a thumbnail grid, other files as rows. Tap to open. */
export function AttachmentList({ items, onRemove, thumbSize = 84 }: { items: Attachment[]; onRemove?: (a: Attachment) => void; thumbSize?: number }) {
  const { colors } = useTheme();
  if (!items?.length) return null;
  const images = items.filter(isImage);
  const files = items.filter((a) => !isImage(a));
  const X = ({ a }: { a: Attachment }) => onRemove ? (
    <Pressable testID={`remove-att-${a.name}`} onPress={() => onRemove(a)} hitSlop={8}
      style={{ position: "absolute", top: -6, right: -6, width: 22, height: 22, borderRadius: 11, backgroundColor: colors.error, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ color: "#fff", fontSize: 12, fontWeight: "900" }}>✕</Text>
    </Pressable>
  ) : null;
  return (
    <View style={{ gap: spacing.sm }}>
      {images.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
          {images.map((a) => (
            <Pressable key={a.path} onPress={() => openAttachment(a)}>
              <Thumb a={a} size={thumbSize} />
              <X a={a} />
            </Pressable>
          ))}
        </View>
      )}
      {files.map((a) => (
        <Pressable key={a.path} testID={`att-${a.name}`} onPress={() => openAttachment(a)}
          style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, padding: spacing.sm, borderRadius: radius.md, backgroundColor: colors.surfaceTertiary }}>
          <Text style={{ fontSize: 20 }}>{fileEmoji(a)}</Text>
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={{ color: colors.onSurface, fontWeight: "700", fontSize: 13 }}>{a.name}</Text>
            {a.size ? <Text style={{ color: colors.muted, fontSize: 11 }}>{formatSize(a.size)}</Text> : null}
          </View>
          <X a={a} />
        </Pressable>
      ))}
    </View>
  );
}
