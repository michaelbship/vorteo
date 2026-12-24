// Catalog-only provider fixture. Unexpected inference must fail.
const readline = require("node:readline");

const version = process.env.CATALOG_CLAUDE_VERSION || "2.1.285";

function versionAtLeast(current, minimum) {
  const a = current.split(".").map(Number);
  const b = minimum.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

function fixtureModels() {
  const models = [];
  const hasOpus55 = versionAtLeast(version, "2.1.280");
  const defaultId = hasOpus55 ? "claude-opus-5-5" : "claude-opus-5";
  models.push({
    value: "default",
    resolvedModel: defaultId,
    displayName: "Default (recommended)",
    description: hasOpus55 ? "Opus 5.5" : "Opus 5",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
    supportsFastMode: true,
    supportsThinkingOff: !hasOpus55,
  });
  if (hasOpus55) {
    models.push({
      value: "opus",
      resolvedModel: "claude-opus-5-5",
      displayName: "Opus 5.5",
      description: "Opus 5.5 · Latest release",
      supportsEffort: true,
      supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
      supportsFastMode: true,
      supportsThinkingOff: false,
    });
  }
  models.push(
    {
      value: "claude-opus-5",
      resolvedModel: "claude-opus-5",
      displayName: "Opus 5",
      description: "Opus 5 · Previous release",
      supportsEffort: true,
      supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
      supportsFastMode: true,
      supportsThinkingOff: true,
    },
    {
      value: "sonnet",
      resolvedModel: "claude-sonnet-5",
      displayName: "Sonnet 5",
      description: "Sonnet 5 · Everyday tasks",
      supportsEffort: true,
      supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
      supportsThinkingOff: true,
    },
    {
      value: "claude-haiku-4-5",
      resolvedModel: "claude-haiku-4-5",
      displayName: "Haiku 4.5",
      description: "Haiku 4.5 · Fastest for quick answers",
      supportsThinkingOff: true,
    },
  );
  return models;
}

if (process.argv.includes("--version")) {
  process.stdout.write(`${version} (Claude Code)\n`);
} else if (process.argv.slice(-2).join(" ") === "auth status") {
  // With a saved setup token the check passes --settings first and expects a first-party OAuth
  // login, so answer as one either way.
  process.stdout.write(
    JSON.stringify({ loggedIn: true, authMethod: "oauth_token", apiProvider: "firstParty" }),
  );
} else if (process.argv.includes("--input-format")) {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (
      msg &&
      msg.type === "control_request" &&
      msg.request &&
      msg.request.subtype === "initialize"
    ) {
      process.stdout.write(
        `${JSON.stringify({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: msg.request_id,
            response: {
              commands: [],
              output_style: "default",
              available_output_styles: ["default"],
              models: fixtureModels(),
              account: {},
              agents: [],
            },
          },
        })}\n`,
      );
    }
  });
} else {
  process.stderr.write("Unexpected catalog fixture command\n");
  process.exitCode = 1;
}
