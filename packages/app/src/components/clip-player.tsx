import { useMemo } from "react";
import { WebView } from "react-native-webview";
import { Text } from "react-native";
const navigationAllowed = (request: { url: string }) => request.url === "about:blank";
const whitelist = ["*"];
const audioStyle = { height: 54, width: "100%" } as const;
const videoStyle = { height: 220, width: "100%" } as const;
export interface ClipPlayerProps {
  uri: string;
  mime: string;
  label: string;
  autoPlay?: boolean;
}
export function ClipPlayer({ uri, mime, label }: ClipPlayerProps) {
  const url = new URL(uri);
  const tag = mime.startsWith("video/") ? "video" : "audio";
  const src = url.href.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  const html =
    '<meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0"><' +
    tag +
    ' style="width:100%;max-height:100vh" controls playsinline preload="none" src="' +
    src +
    '"></' +
    tag +
    ">";
  const source = useMemo(() => ({ html }), [html]);
  if (!["https:", "http:"].includes(url.protocol)) return <Text>Playback unavailable</Text>;
  return (
    <WebView
      accessibilityLabel={label}
      source={source}
      originWhitelist={whitelist}
      onShouldStartLoadWithRequest={navigationAllowed}
      javaScriptEnabled={false}
      allowFileAccess={false}
      allowsFullscreenVideo
      allowsInlineMediaPlayback
      style={tag === "video" ? videoStyle : audioStyle}
    />
  );
}
