import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";

// Load the copies the Expo CLI uses for prebuild, not older hoisted ones.
const requireFromExpo = createRequire(require.resolve("expo/package.json"));
const requireFromExpoCli = createRequire(requireFromExpo.resolve("@expo/cli/package.json"));
const { getPrebuildConfigAsync } = requireFromExpoCli("@expo/prebuild-config");
const { compileModsAsync } = requireFromExpoCli(
  "@expo/config-plugins/build/plugins/mod-compiler.js",
);

const { getConfig } = requireFromExpoCli("@expo/config");
const { getAsyncRoutesFromExpoConfig } = requireFromExpoCli(
  "./build/src/start/server/middleware/metroOptions.js",
);

it("uses asynchronous routes on web while keeping iOS and Android synchronous", () => {
  const { exp } = getConfig(__dirname);
  expect(exp.experiments.typedRoutes).toBe(true);
  for (const mode of ["development", "production"]) {
    expect(getAsyncRoutesFromExpoConfig(exp, mode, "web")).toBe(true);
    expect(getAsyncRoutesFromExpoConfig(exp, mode, "ios")).toBe(false);
    expect(getAsyncRoutesFromExpoConfig(exp, mode, "android")).toBe(false);
  }
});

interface ManifestEntry {
  $: Record<string, string>;
}

const originalFdroidFlag = process.env.PASEO_FDROID_BUILD;

async function resolveAndroidManifest() {
  const { exp } = await getPrebuildConfigAsync(__dirname, { platforms: ["android"] });
  await compileModsAsync(exp, {
    projectRoot: __dirname,
    introspect: true,
    platforms: ["android"],
    assertMissingModProviders: false,
  });
  return exp._internal.modResults.android.manifest.manifest;
}

describe("Android app config", () => {
  afterEach(() => {
    if (originalFdroidFlag === undefined) {
      delete process.env.PASEO_FDROID_BUILD;
    } else {
      process.env.PASEO_FDROID_BUILD = originalFdroidFlag;
    }
  });

  it.each([
    ["Google Play", "0"],
    ["F-Droid", "1"],
  ])(
    "%s build installs on devices without a camera",
    async (_build, fdroidFlag) => {
      process.env.PASEO_FDROID_BUILD = fdroidFlag;
      const manifest = await resolveAndroidManifest();
      const permissions = (manifest["uses-permission"] ?? []).map(
        (entry: ManifestEntry) => entry.$["android:name"],
      );
      const features = (manifest["uses-feature"] ?? []).map((entry: ManifestEntry) => entry.$);

      expect(permissions).toContain("android.permission.CAMERA");
      expect(features).toEqual(
        expect.arrayContaining([
          { "android:name": "android.hardware.camera", "android:required": "false" },
          { "android:name": "android.hardware.camera.autofocus", "android:required": "false" },
        ]),
      );
    },
    30_000,
  );
});

it("follows system rotation on Android", async () => {
  const manifest = await resolveAndroidManifest();
  const activity = manifest.application[0].activity.find(
    (entry: ManifestEntry) => entry.$["android:name"] === ".MainActivity",
  );
  expect(activity.$["android:screenOrientation"]).toBe("unspecified");
}, 30_000);

it("allows all orientations on iPhone and iPad", async () => {
  const { cp, mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "paseo-ios-config-"));
  try {
    await cp(join(__dirname, "assets/appearance-fonts"), join(root, "assets/appearance-fonts"), {
      recursive: true,
    });
    const { exp } = await getPrebuildConfigAsync(__dirname, { platforms: ["ios"] });
    await compileModsAsync(exp, {
      projectRoot: root,
      introspect: true,
      platforms: ["ios"],
      assertMissingModProviders: false,
    });
    const plist = exp._internal.modResults.ios.infoPlist;
    const orientations = [
      "UIInterfaceOrientationPortrait",
      "UIInterfaceOrientationPortraitUpsideDown",
      "UIInterfaceOrientationLandscapeLeft",
      "UIInterfaceOrientationLandscapeRight",
    ];
    expect(plist.UISupportedInterfaceOrientations).toEqual(orientations);
    expect(plist["UISupportedInterfaceOrientations~ipad"]).toEqual(orientations);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("uses Expo scene startup with paste input and retains native fonts", async () => {
  const { cp, mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "vorteo-ios-scenes-"));
  try {
    await cp(join(__dirname, "assets/appearance-fonts"), join(root, "assets/appearance-fonts"), {
      recursive: true,
    });
    const { exp } = await getPrebuildConfigAsync(__dirname, { platforms: ["ios"] });
    await compileModsAsync(exp, {
      projectRoot: root,
      introspect: true,
      platforms: ["ios"],
      assertMissingModProviders: false,
    });
    const plist = exp._internal.modResults.ios.infoPlist;
    expect(plist.UIApplicationSceneManifest.UIApplicationSupportsMultipleScenes).toBe(false);
    expect(
      plist.UIApplicationSceneManifest.UISceneConfigurations.UIWindowSceneSessionRoleApplication,
    ).toEqual([expect.objectContaining({ UISceneDelegateClassName: "PaseoSceneDelegate" })]);
    expect(plist.UIAppFonts).toEqual(expect.arrayContaining([expect.stringContaining("Barlow")]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

// Scene startup is the integration boundary for the iOS keyboard window.
describe("hardware keyboard scene integration", () => {
  it("installs observation after Expo creates the scene window and is idempotent", () => {
    const {
      configureHardwareKeyboardAppDelegate,
    } = require("./modules/paseo-hardware-keyboard/app.plugin.js");
    const source =
      "import Expo\nclass Scene {\n  super.scene(scene, willConnectTo: session, options: connectionOptions)\n}\n";
    const configured = configureHardwareKeyboardAppDelegate(source);
    expect(configured).toContain("import PaseoHardwareKeyboard");
    expect(configured).toContain("PaseoHardwareKeyboardWindow.observing(window)");
    expect(configured.indexOf("super.scene")).toBeLessThan(
      configured.indexOf(".observing(window)"),
    );
    expect(configureHardwareKeyboardAppDelegate(configured)).toBe(configured);
  });
});

// The manifest is inlined into the web entry and parsed on every native start. Large text
// (the release notes, xterm's stylesheet) reaches the app through Metro's transformer
// instead, as modules imported on demand (bundled-text-modules.cjs).
describe("bundled text modules", () => {
  const path = require("node:path");
  const { readFileSync } = require("node:fs");
  const transformer = require("./metro-babel-transformer.cjs");
  const { BUNDLED_TEXT_MODULES } = require("./bundled-text-modules.cjs");
  const generate = require("@babel/generator").default;

  function bundledExport(filename: string): unknown {
    const { ast } = transformer.transform({
      filename,
      src: 'export default "";',
      plugins: [],
      options: {
        projectRoot: __dirname,
        dev: false,
        hot: false,
        minify: false,
        platform: "web",
        type: "module",
        customTransformOptions: {},
        enableBabelRCLookup: true,
      },
    });
    const exports: { default?: unknown } = {};
    new Function("exports", generate(ast).code)(exports);
    return exports.default;
  }

  it("keep the release notes out of the app manifest", () => {
    const { default: config } = require("./app.config.js");
    expect(config.expo.extra).not.toHaveProperty("vorteoChangelog");
    expect(JSON.stringify(config).length).toBeLessThan(64 * 1024);
    expect(require("./metro.config.cjs").transformer.babelTransformerPath).toBe(
      require.resolve("./metro-babel-transformer.cjs"),
    );
  });

  it.each([...BUNDLED_TEXT_MODULES])("bundle %s as the text of %s", (module, source) => {
    const text = readFileSync(source, "utf8");
    expect(text.length).toBeGreaterThan(0);
    expect(bundledExport(path.relative(__dirname, module))).toBe(text);
  });

  it("leave every other module's source alone", () => {
    expect(bundledExport("src/changelog/internal/other-module.ts")).toBe("");
    // Same name, but not a file on disk (a virtual module): an ordinary module.
    expect(bundledExport("virtual/release-notes-text.ts")).toBe("");
  });
});

// The app renders Markdown with math off, but the web renderer's KaTeX loader holds a
// literal require that would otherwise put all of KaTeX in the web bundle.
it("resolves the web Markdown renderer's KaTeX to an empty module", () => {
  const path = require("node:path");
  const katexLoader = path.join(
    path.dirname(require.resolve("react-native-enriched-markdown/package.json")),
    "src/web/katex.ts",
  );
  const { resolver } = require("./metro.config.cjs");

  expect(resolver.resolveRequest({ originModulePath: katexLoader }, "katex", "web")).toEqual({
    type: "empty",
  });
});
