import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(root, "src/generated/validation");
const require = createRequire(import.meta.url);
const compiler = dirname(require.resolve("zod-aot"));
const { loadSourceFile } = await import(pathToFileURL(join(compiler, "loader.js")).href);
const { tryCompileEffect } = await import(
  pathToFileURL(join(compiler, "core/extract/effects.js")).href
);

const { extractSchema } = await import(pathToFileURL(join(compiler, "core/extract/index.js")).href);
const { createFastGen, generateFast } = await import(
  pathToFileURL(join(compiler, "core/codegen/fast-path.js")).href
);

// Zod exposes the same getter for a literal and a factory. Check the argument before
// evaluating schemas: even a factory returning a constant must not be frozen at build time.
function isLiteral(node) {
  if (!node) return false;
  if (ts.isStringLiteral(node)) return true;
  if (ts.isNumericLiteral(node)) return Number.isFinite(Number(node.text));
  if (
    [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(
      node.kind,
    )
  )
    return true;
  if (ts.isPrefixUnaryExpression(node))
    return (
      node.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(node.operand) &&
      isLiteral(node.operand)
    );
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(isLiteral);
  if (!ts.isObjectLiteralExpression(node)) return false;
  return node.properties.every(
    (p) =>
      ts.isPropertyAssignment(p) &&
      !ts.isComputedPropertyName(p.name) &&
      p.name.text !== "__proto__" &&
      isLiteral(p.initializer),
  );
}

export function checkDefaults(file, source) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  function inspect(node) {
    if (!ts.isCallExpression(node)) return ts.forEachChild(node, inspect);
    const method = node.expression;
    let key;
    if (ts.isPropertyAccessExpression(method)) key = method.name.text;
    if (ts.isElementAccessExpression(method) && ts.isStringLiteral(method.argumentExpression)) {
      key = method.argumentExpression.text;
    }
    if (["default", "prefault"].includes(key) && !isLiteral(node.arguments[0])) {
      const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
      throw new Error(`${file}:${line + 1}: expected a JSON literal default`);
    }
    ts.forEachChild(node, inspect);
  }
  inspect(ast);
}

async function auditDefaults(dir) {
  for (const file of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, file.name);
    if (file.isDirectory() && file.name !== "generated") await auditDefaults(path);
    if (!file.name.endsWith(".ts") || file.name.endsWith(".test.ts")) continue;
    const source = await readFile(path, "utf8");
    if (/\b(?:default|prefault)\b/.test(source)) checkDefaults(path, source);
  }
}

function literal(value) {
  return JSON.stringify(value, (key, item) => {
    if (
      key === "__proto__" ||
      !(
        item === null ||
        typeof item === "string" ||
        typeof item === "boolean" ||
        Number.isFinite(item) ||
        Array.isArray(item) ||
        (typeof item === "object" && Object.getPrototypeOf(item) === Object.prototype)
      )
    ) {
      throw new Error("Expected a JSON literal default");
    }
    return item;
  });
}

// Only these compatibility parsers may run user-defined code. An added transform or
// refinement must be reviewed explicitly, even if zod-aot could inline it.
function compatibility(inputs, visit) {
  const m = inputs.messages;
  const server = m.ServerInfoStatusPayloadSchema.in.shape;
  const timeline = m.PullRequestTimelineResponseSchema.shape.payload.unwrap().unwrap().shape;
  const transforms = new Set([
    m.ProjectCheckoutLiteNotGitPayloadSchema.out,
    m.ProjectCheckoutLiteGitNonPaseoPayloadSchema.out,
    m.ProjectCheckoutLiteGitPaseoPayloadSchema.out,
    m.WorkspaceDescriptorPayloadSchema.out,
    m.TextAttachmentSchema.out,
    m.PullRequestTimelineItemSchema.in,
    timeline.error.unwrap().unwrap().unwrap().in,
    server.hostname.unwrap().out,
    server.version.unwrap().out,
    m.ServerInfoStatusPayloadSchema.out,
  ]);
  const attachments = m.SendAgentMessageRequestSchema.shape.attachments.unwrap().out;
  const capabilities = server.capabilities.unwrap().out;
  const commands = inputs.BrowserAutomationHostCapabilitySchema.shape.supportedCommands.out;
  const wait = inputs.BrowserAutomationWaitCommandSchema.shape.args;
  const ports = inputs.PaseoServicePortAllocationSchema;
  return {
    transform(schema) {
      if (schema === attachments) return `v.validItems(${visit(m.AgentAttachmentSchema)})`;
      if (schema === capabilities)
        return `v.fallback(${visit(m.ServerCapabilitiesSchema)},()=>undefined)`;
      if (schema === commands)
        return `v.knownCommands(${literal(inputs.BROWSER_AUTOMATION_COMMAND_NAMES)})`;
      const source = transforms.has(schema) && tryCompileEffect(schema.def.transform);
      if (!source) throw new Error("Unsupported wire transform");
      return source;
    },
    refinement(schema, index, check) {
      if (check.fn === inputs.isHttpUrl)
        return 'v.check(rules.isHttpUrl,"URL must use http or https")';
      if (check.fn === inputs.isValidServicePortRange)
        return 'v.check(rules.isValidServicePortRange,"Expected an inclusive TCP port range from 1-65535")';
      if ((schema === wait || schema === ports) && index === 0) {
        const source = tryCompileEffect(check.fn);
        if (source) return `v.check(${source},"Invalid arguments")`;
      }
      throw new Error("Unsupported wire refinement");
    },
  };
}

const REGEX_COMPLETE_STRING_FORMATS = new Set([
  "regex",
  "uuid",
  "guid",
  "email",
  "datetime",
  "date",
  "time",
  "duration",
  "ipv4",
  "cidrv4",
  "ulid",
  "cuid",
  "cuid2",
  "nanoid",
  "e164",
  "emoji",
  "mac",
]);

function stringFormat(check) {
  if (check.format === "url" && !check.hostname && !check.protocol && !check.normalize)
    return "v.url";
  if (check.format === "starts_with")
    return `v.check(x=>x.startsWith(${literal(check.prefix)}),"Invalid prefix")`;
  if (
    REGEX_COMPLETE_STRING_FORMATS.has(check.format) &&
    check.pattern instanceof RegExp &&
    !check.pattern.global &&
    !check.pattern.sticky
  )
    return `v.check(x=>${check.pattern}.test(x),"Invalid format")`;
  throw new Error(`Unsupported string format: ${check.format}`);
}

function compileCheck(schema, index, check, compat) {
  switch (check.check) {
    case "overwrite":
      if (String(check.tx) === "(input) => input.trim()") return "x=>x.trim()";
      break;
    case "number_format":
      if (check.format === "safeint")
        return 'v.check(Number.isSafeInteger,"Expected a safe integer")';
      break;
    case "greater_than":
    case "less_than": {
      const op = check.check === "greater_than" ? ">" : "<";
      return `v.check(x=>x${op}${check.inclusive ? "=" : ""}${literal(check.value)},"Number out of range")`;
    }
    case "max_length":
      return `v.check(x=>x.length<=${literal(check.maximum)},"Too long")`;
    case "min_length":
      return `v.check(x=>x.length>=${literal(check.minimum)},"Too short")`;
    case "length_equals":
      return `v.check(x=>x.length===${literal(check.length)},"Invalid length")`;
    case "string_format":
      return stringFormat(check);
    case "custom":
      return compat.refinement(schema, index, check);
  }
  throw new Error(`Unsupported wire check: ${check.check} ${check.format ?? ""}`);
}

// Large provider model lists need a single allocation-free loop on Hermes. Only
// admit the plain data subset for which the boolean fast path preserves output.
function canCheckWithoutParsing({ def: d }) {
  if (d.check || d.coerce || d.catchall) return false;
  if (
    d.checks?.some(
      (c) => !["greater_than", "less_than", "number_format"].includes(c._zod.def.check),
    )
  )
    return false;
  switch (d.type) {
    case "boolean":
    case "number":
    case "string":
    case "enum":
      return true;
    case "optional":
      return canCheckWithoutParsing(d.innerType);
    case "array":
      return canCheckWithoutParsing(d.element);
    case "object":
      return Object.values(d.shape).every(canCheckWithoutParsing);
    case "record":
      return d.valueType.type === "unknown" && canCheckWithoutParsing(d.keyType);
    default:
      return false;
  }
}

function modelListGuard(schema, slow) {
  if (!canCheckWithoutParsing(schema)) return slow;
  const ctx = {
    preamble: [],
    counter: 0,
    mode: "inline",
    regexCache: new Map(),
    usedHelpers: new Set(),
  };
  const guard = generateFast(extractSchema(schema), createFastGen("x", ctx));
  if (guard === null || ctx.usedHelpers.size > 0) return slow;
  return `(() => { ${ctx.preamble.join("\n")} return (x,c)=>c.preserveUnknown&&(${guard})?x:${slow}(x,c); })()`;
}

// Intern children first. A node's emitted expression includes its checks, key policy,
// discriminator, literal defaults and child IDs; similar-looking schemas cannot alias.
export function compilerFor(inputs) {
  const modelLists = new Set(
    inputs
      ? [
          inputs.messages.ProviderSnapshotEntrySchema.shape.models.unwrap(),
          inputs.messages.CompactProviderSnapshotEntrySchema.shape.models.unwrap(),
        ]
      : [],
  );
  const seen = new Map();
  const interned = new Map();
  const lines = [];
  const compat = inputs
    ? compatibility(inputs, visit)
    : {
        transform() {
          throw new Error("Unsupported wire transform");
        },
      };
  function intern(expression) {
    if (interned.has(expression)) return interned.get(expression);
    const id = `s${interned.size}`;
    interned.set(expression, id);
    lines.push(`const ${id}: v.Parser = ${expression};`);
    return id;
  }
  function visit(schema) {
    if (seen.has(schema)) return seen.get(schema);
    const def = schema.def;
    if (def.coerce && def.type !== "date") throw new Error("Unsupported coercion");
    let id = intern(emit(schema, def));
    const checks = def.check ? [schema, ...(def.checks ?? [])] : (def.checks ?? []);
    for (const [index, check] of checks.entries()) {
      const next = intern(compileCheck(schema, index, check._zod.def, compat));
      id = intern(`v.pipe(${id},${next})`);
    }
    if (modelLists.has(schema)) id = intern(modelListGuard(schema, id));
    seen.set(schema, id);
    return id;
  }
  function emit(schema, d) {
    switch (d.type) {
      case "optional":
        if (d.innerType.type === "default") return visit(d.innerType);
        return `v.optional(${visit(d.innerType)})`;
      case "nullable":
        return `v.nullable(${visit(d.innerType)})`;
      case "array":
        return `v.array(${visit(d.element)})`;
      case "record":
        if (d.keyType.type !== "string" || d.mode === "loose")
          throw new Error("Unsupported record key policy");
        return `v.record(${visit(d.keyType)},${visit(d.valueType)})`;
      case "intersection":
        return `v.intersection(${visit(d.left)},${visit(d.right)})`;
      case "default":
        return `(x,c)=>x===undefined?${literal(d.defaultValue)}:${visit(d.innerType)}(x,c)`;
      case "prefault": {
        // Only the pull request timeline payload retains Zod's strip policy; any other prefault
        // preserves unknown fields so newer daemons stay wire-compatible.
        const stripsUnknown =
          inputs && schema === inputs.messages.PullRequestTimelineResponseSchema.shape.payload;
        const nextCtx = stripsUnknown ? "{...c,preserveUnknown:false}" : "c";
        return `(x,c)=>${visit(d.innerType)}(x===undefined?${literal(d.defaultValue)}:x,${nextCtx})`;
      }
      case "catch":
        if (String(d.catchValue) !== "() => catchValue")
          throw new Error("Unsupported wire catch factory");
        return `v.fallback(${visit(d.innerType)},()=>(${literal(d.catchValue())}))`;
      case "lazy": {
        // z.json() contains arrays and records of itself. Bind the forward reference
        // before visiting its children, and resolve it only when a value is parsed.
        if (d.checks?.length) throw new Error("Unsupported checks on a lazy schema");
        const ref = "lazy" + seen.size;
        const slot = lines.length;
        seen.set(schema, ref);
        lines.push("");
        const child = visit(d.getter());
        lines[slot] = `const ${ref}: v.Parser = (x,c)=>${child}(x,c);`;
        return ref;
      }
      case "pipe":
        return `v.pipe(${visit(d.in)},${visit(d.out)})`;
      case "transform":
        return compat.transform(schema);
      default:
        return emitShape(d);
    }
  }
  function emitShape(d) {
    switch (d.type) {
      case "string":
      case "number":
      case "boolean":
      case "unknown":
      case "never":
        return `v.${d.type}`;
      case "null":
      case "undefined":
        return `v.values([${d.type}])`;
      case "date":
        if (!d.coerce) throw new Error("Expected a coerced wire timestamp");
        return "v.date";
      case "enum":
        return `v.values(${literal(Object.values(d.entries))})`;
      case "literal":
        return `v.values(${literal(d.values)})`;
      case "object":
        return emitObject(d);
      case "union":
        return emitUnion(d);
      default:
        throw new Error(`Unsupported wire schema: ${d.type}`);
    }
  }
  function emitObject(d) {
    const required = [];
    const fields = Object.entries(d.shape).map(([key, field]) => {
      if (key === "__proto__") throw new Error("Unsupported wire field name");
      const parser = visit(field);
      if (field.type === "unknown" || field.type === "undefined") required.push(key);
      return `${literal(key)}:${parser}`;
    });
    let extra = d.catchall ? "," + visit(d.catchall) : "";
    if (required.length) extra = (extra || ",undefined") + "," + literal(required);
    return `v.object({${fields.join(",")}}${extra})`;
  }
  function emitUnion(d) {
    if (!d.discriminator) return `v.union([${d.options.map(visit).join(",")}])`;
    const entries = new Map();
    for (const option of d.options) {
      const tags = option._zod.propValues[d.discriminator];
      for (const tag of tags) {
        if (entries.has(String(tag)) || tag === "__proto__")
          throw new Error("Invalid discriminator");
        entries.set(String(tag), visit(option));
      }
    }
    const fields = Array.from(entries, ([key, id]) => `${literal(key)}:${id}`);
    return `v.tagged(${literal(d.discriminator)},{${fields.join(",")}})`;
  }
  return { visit, lines };
}

const clientSchemas = [
  "AgentStatusSchema",
  "CompactionInspectionSchema",
  "AgentTimelineItemPayloadSchema",
  "WorkspaceGitHubRuntimePayloadSchema",
  "WorkspaceProjectMembershipSchema",
  "WorkspaceFactoryMembershipSchema",
  "ProjectSystemMarkerSchema",
  "WorkspaceSystemMembershipSchema",
  "AgentSkillsSaveResultSchema",
  "MutableDaemonConfigSchema",
  "ProjectPlacementPayloadSchema",
  "WorkspaceDescriptorPayloadSchema",
  "WorkspaceProjectDescriptorPayloadSchema",
  "SessionOutboundMessageSchema",
  "WSInboundMessageSchema",
  "ForgeSearchItemSchema",
  "GitHubSearchItemSchema",
  "SessionInboundMessageSchema",
  "AgentSnapshotPayloadSchema",
  "AgentCreateFailedStatusPayloadSchema",
  "AgentCreatedStatusPayloadSchema",
  "AgentRefreshedStatusPayloadSchema",
  "AgentResumedStatusPayloadSchema",
  "RestartRequestedStatusPayloadSchema",
  "ShutdownRequestedStatusPayloadSchema",
  "DaemonUpdateResponseSchema",
  "DaemonOriginAdmissionRequestSchema",
  "DaemonOriginAdmissionInspectRequestSchema",
  "ServerInfoStatusPayloadSchema",
  "NativeSessionRefusalSchema",
  "CompactProviderSnapshotSchema",
  "AgentTimelineEntryPayloadSchema",
];

export async function generate() {
  await auditDefaults(join(root, "src"));
  const inputs = await loadSourceFile(join(root, "codegen/schemas.ts"), { cacheBust: true });
  const m = inputs.messages;
  const { visit, lines } = compilerFor(inputs);
  const header = "// AUTO-GENERATED by generate-validation-aot.mjs — DO NOT EDIT";
  const tags = m.SessionOutboundMessageSchema.options.map((o) => o.shape.type.value);
  if (new Set(tags).size !== tags.length) throw new Error("Duplicate session tags");
  const validators = m.SessionOutboundMessageSchema.options.map(
    (option, index) =>
      `export const SessionOutboundMessage${index}: v.Validator<SessionOutboundMessage> = v.validator(${visit(option)}, {preserveUnknown:true});`,
  );
  const envelope = visit(inputs.WSOutboundEnvelopeSchema);
  const declarations = [];
  function bind(name, schema, module) {
    if (!schema) throw new Error(`Missing schema: ${name}`);
    const type = `typeof import("../../${module}.js").${name}`;
    declarations.push(
      `export const ${name}: v.Validator<z.output<${type}>> = v.validator(${visit(schema)});`,
    );
  }
  for (const name of clientSchemas) bind(name, m[name], "messages");
  bind(
    "BrowserAutomationHostCapabilitySchema",
    inputs.BrowserAutomationHostCapabilitySchema,
    "browser-automation/capabilities",
  );
  bind("FileBeginMetadataSchema", inputs.FileBeginMetadataSchema, "binary-frames/file-transfer");
  bind(
    "TerminalReplayMetadataSchema",
    inputs.TerminalReplayMetadataSchema,
    "binary-frames/terminal",
  );

  const generated = [
    "// @ts-nocheck",
    header,
    'import * as v from "../../validation/compiled.js";',
    'import * as rules from "../../validation/wire-checks.js";',
    'import type { z } from "zod";',
    'import type { SessionOutboundMessage, WSOutboundMessage } from "../../messages.js";',
    ...lines,
    `export const WSOutboundEnvelope: v.Validator<WSOutboundMessage> = v.validator(${envelope},{preserveUnknown:true});`,
    ...validators,
    'export const SessionOutboundMessageValidators: Record<SessionOutboundMessage["type"], v.Validator<SessionOutboundMessage>> = {',
    ...tags.map((tag, index) => `  ${literal(tag)}: SessionOutboundMessage${index},`),
    "};",
    ...declarations,
    "",
  ].join("\n");
  const metadata = [
    header,
    `export const DASHBOARD_SCOPE_MAX_HOURS = ${literal(m.DASHBOARD_SCOPE_MAX_HOURS)};`,
    `export const WORKSPACE_MATCH_DRAFT_MAX_LENGTH = ${literal(m.WORKSPACE_MATCH_DRAFT_MAX_LENGTH)};`,
    `export const REVIEWED_CONFIGURATION_SETTING_NAMES = ${literal(inputs.REVIEWED_CONFIGURATION_SETTING_NAMES)} as const;`,
    "",
  ].join("\n");
  return { "ws-outbound.aot.ts": generated, "ws-outbound-schema-metadata.ts": metadata };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = await generate();
  await mkdir(output, { recursive: true });
  for (const [name, source] of Object.entries(files)) {
    const target = join(output, name);
    const tmp = `${target}.${process.pid}.tmp`;
    await writeFile(tmp, source);
    await rename(tmp, target);
    console.info(`generated ${name}: ${Buffer.byteLength(source)} bytes`);
  }
}
