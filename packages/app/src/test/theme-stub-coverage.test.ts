import { describe, expect, it } from "vitest";
import { testTheme } from "../../test-stubs/react-native-unistyles";
import { lightTheme } from "@/styles/theme";

// The tests' react-native-unistyles stub (test-stubs/react-native-unistyles.ts) hands components
// a theme. A colour the app's theme has and the stub lacks reaches a component as undefined; the
// Switch's animated track then throws and blanks a whole browser test. Every colour key the real
// light theme has must be in the stub. Syntax colours come from @getpaseo/highlight in both.
function colourPaths(value: unknown, prefix = ""): Map<string, unknown> {
  const paths = new Map<string, unknown>();
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    paths.set(prefix, value);
    return paths;
  }
  for (const [key, child] of Object.entries(value)) {
    if (!prefix && key === "syntax") continue;
    for (const [path, leaf] of colourPaths(child, prefix ? `${prefix}.${key}` : key))
      paths.set(path, leaf);
  }
  return paths;
}

describe("the react-native-unistyles test stub", () => {
  it("has every colour key the app's light theme has", () => {
    const stub = colourPaths(testTheme.colors);
    const real = colourPaths(lightTheme.colors);
    expect(real.size).toBeGreaterThan(20);
    // Each missing key with the real light theme's value, ready to copy into the stub.
    const missing = [...real]
      .filter(([path]) => !stub.has(path))
      .map(([p, v]) => `${p}: ${JSON.stringify(v)}`);
    if (missing.length) console.log(`Missing from the stub:\n${missing.join("\n")}`);
    expect(missing).toEqual([]);
  });
});
