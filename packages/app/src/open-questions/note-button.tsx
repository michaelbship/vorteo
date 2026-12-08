import { MessageSquarePlus } from "lucide-react-native";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";

/** Sits right beside its answer, so a note visibly belongs to that answer and no other. */
export function NoteButton({
  label,
  open,
  disabled,
  onPress,
  testID,
}: {
  label: string;
  open: boolean;
  disabled: boolean;
  onPress: () => void;
  testID: string;
}) {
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
          accessibilityLabel={`Add a note to ${label}`}
          accessibilityState={accessibilityState}
          testID={testID}
        />
      </TooltipTrigger>
      <TooltipContent side="top" offset={6}>
        <TooltipText label="Add a note" description={`Words sent with ${label}`} />
      </TooltipContent>
    </Tooltip>
  );
}
