import type { ReactNode } from "react";
import { View } from "react-native";
import type { PickedImageAttachmentInput } from "@/hooks/image-attachment-picker";

export function QuestionAnswerMediaInput({
  children,
}: {
  children: ReactNode;
  enabled: boolean;
  add(images: PickedImageAttachmentInput[]): void;
  disabled: boolean;
  onError(message: string): void;
}) {
  return <View>{children}</View>;
}
