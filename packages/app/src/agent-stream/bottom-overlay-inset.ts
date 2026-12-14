export function shouldReserveColumnFade({
  split,
  isNative,
  inlineCardsHost,
}: {
  split: boolean;
  isNative: boolean;
  inlineCardsHost: boolean;
}): boolean {
  // Only native split columns mount the fixed <ColumnFade /> overlay; web fades with a
  // dynamic scroll mask that shrinks to 0px at the bottom of the transcript.
  return split && isNative && !inlineCardsHost;
}

export function resolveBottomOverlayTailInset({
  requiredTailClearance,
  existingTailSpacing,
}: {
  requiredTailClearance: number;
  existingTailSpacing: number;
}): number {
  return Math.max(0, requiredTailClearance - existingTailSpacing);
}
