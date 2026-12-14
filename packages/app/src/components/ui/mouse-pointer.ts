/**
 * Whether a DOM or React Native Web event can open mouse-style hover help.
 * A pen can enter at contact, and compatibility mouse events have no pointer type.
 */
export function isMousePointer(event: unknown): boolean {
  if (!event || typeof event !== "object") return false;
  const native = Reflect.get(event, "nativeEvent");
  const source = native && typeof native === "object" ? native : event;
  const pointerType = Reflect.get(source, "pointerType");
  return pointerType === "mouse" || (pointerType === "pen" && Reflect.get(source, "buttons") === 0);
}
