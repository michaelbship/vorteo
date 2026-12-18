import { useCallback } from "react";
import { Image } from "react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import { StyleSheet } from "react-native-unistyles";
import type { PreviewVersion } from "@getpaseo/protocol/previews";
import type { LightboxImage } from "@/components/attachment-lightbox";
import { thumbnailUrl } from "./model";

export interface PublishedImagesProps {
  base: string;
  versions: PreviewVersion[];
  expand: (uri: string, gallery: LightboxImage[]) => void;
  openOriginal: (source: string) => void;
}

export function PublishedImages({ versions, base, expand }: PublishedImagesProps) {
  const images = versions.map((v) => ({
    uri: thumbnailUrl(base, v.id),
    fileName: v.entry || v.title,
  }));
  const first = images[0];
  const open = useCallback(() => expand(first.uri, images), [expand, first, images]);
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={versions[0].title}
      onPress={open}
    >
      <Image source={first} resizeMode="contain" style={styles.preview} />
    </PressHighlight>
  );
}

const styles = StyleSheet.create({ preview: { width: "100%", height: 360 } });
