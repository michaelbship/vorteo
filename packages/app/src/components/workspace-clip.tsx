import { useState } from "react";
import { StyleSheet } from "react-native-unistyles";
import { Text } from "react-native";
import { usePreviewsHttpBase } from "@/previews/use-previews";
import { useSessionStore } from "@/stores/session-store";
import { resolveFilePreviewReadTarget } from "@/file-explorer/preview-target";
import { ClipPlayer } from "./clip-player";

export function WorkspaceClip({
  path,
  root,
  serverId,
  mime,
}: {
  path: string;
  root?: string;
  serverId: string;
  mime: string;
  title?: import("react").ReactNode;
}) {
  const base = usePreviewsHttpBase(serverId);
  const client = useSessionStore((state) => state.sessions[serverId]?.client);
  const [uri, setUri] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const label = path.split("/").pop() || path;
  async function play() {
    const target = resolveFilePreviewReadTarget({ path, workspaceRoot: root });
    if (!base || !client || !target) {
      setError("Connect directly to the host to play this clip.");
      return;
    }
    setPending(true);
    try {
      const result = await client.requestDownloadToken(target.cwd, target.path);
      if (!result.playbackToken)
        throw new Error(result.error || "This host does not offer streaming for this file.");
      const url = new URL("/api/files/download", base);
      url.searchParams.set("playback", "1");
      url.searchParams.set("token", result.playbackToken);
      setUri(url.href);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Playback unavailable");
    } finally {
      setPending(false);
    }
  }
  if (uri) return <ClipPlayer uri={uri} mime={mime} label={label} autoPlay />;
  return (
    <Text
      style={styles.play}
      accessibilityRole="button"
      accessibilityLabel={"Play " + label}
      onPress={pending ? undefined : play}
    >
      {" "}
      {pending ? "Loading…" : "▶ Play"} {error}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({ play: { color: theme.colors.accent } }));
