import { MessageSquarePlus } from "lucide-react-native";
import { useMemo } from "react";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import { useVortonTouch } from "@/vorton-touch";

/** Sits right beside its answer, so a note visibly belongs to that answer and no other. */
export function NoteButton({
  label,
  open,
  disabled,
  supportsMedia = false,
  onPress,
  testID,
}: {
  label: string;
  open: boolean;
  disabled: boolean;
  supportsMedia?: boolean;
  onPress: () => void;
  testID: string;
}) {
  const isTouch = useVortonTouch();
  const accessibilityState = useMemo(() => ({ disabled, expanded: open }), [disabled, open]);
  return (
    <Tooltip enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="md"
          leftIcon={MessageSquarePlus}
          disabled={disabled}
          onPress={onPress}
          // A full touch target on any touch device, as the question's delete button has.
          style={isTouch ? styles.touch : undefined}
          accessibilityLabel={
            supportsMedia ? `Add a note or photo to ${label}` : `Add a note to ${label}`
          }
          accessibilityState={accessibilityState}
          testID={testID}
        />
      </TooltipTrigger>
      <TooltipContent side="top" offset={6}>
        <TooltipText
          label={supportsMedia ? "Add a note or photo" : "Add a note"}
          description={
            supportsMedia ? `Words or photos sent with ${label}` : `Words sent with ${label}`
          }
        />
      </TooltipContent>
    </Tooltip>
  );
}

const styles = StyleSheet.create({
  touch: { width: 44, height: 44 },
});
