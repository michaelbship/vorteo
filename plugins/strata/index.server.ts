// This plugin is client-only: its two themes register from index.client.ts. Built-ins need a server
// entry to start, so this one contributes nothing.
export default function contribute() {
  return () => {};
}
