/**
 * Whether a pointer event came from a mouse or pen. Browsers replay a tap as mouse events without
 * a pointer type, so on a touch-capable screen only an event that names a mouse or pen proves a
 * hover. Accepts a DOM event or a React Native Web synthetic event.
 */
export function isMousePointer(event: unknown): boolean {
  if (!event || typeof event !== "object") return false;
  const native = Reflect.get(event, "nativeEvent");
  const source = native && typeof native === "object" ? native : event;
  const pointerType = Reflect.get(source, "pointerType");
  return pointerType === "mouse" || pointerType === "pen";
}
