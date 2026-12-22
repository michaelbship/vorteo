import type { AcpToolCallSnapshot, AcpTransformer } from "@getpaseo/plugin/server/acp";
import type { ProviderToolCallDetail } from "@getpaseo/plugin/server/provider";

function outputFields(output: AcpToolCallSnapshot["output"]) {
  const result = output && typeof output === "object" && !Array.isArray(output) ? output : {};
  const text = typeof output === "string" ? output : result.output;
  const code = result.exit_code ?? result.exitCode;
  return {
    content: typeof text === "string" ? text : undefined,
    exitCode: typeof code === "number" ? code : undefined,
  };
}

function nativeDetail(call: AcpToolCallSnapshot, name: string): ProviderToolCallDetail | undefined {
  const { input, output } = call;
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const { content, exitCode } = outputFields(output);
  switch (name) {
    case "x_search":
    case "x_keyword_search":
    case "x_semantic_search":
    case "web_search": {
      const query = input.query ?? input.search_query;
      if (typeof query === "string")
        return { type: "search", toolName: "web_search", query, content };
      return;
    }
    case "web_fetch":
      if (typeof input.url === "string") return { type: "fetch", url: input.url, result: content };
      return;
    case "bash":
    case "shell": {
      const command = input.command ?? input.cmd;
      if (typeof command !== "string") return;

      return {
        type: "shell",
        command,
        output: content,
        exitCode,
      };
    }
  }
  return fileDetail({ name, input, content, location: call.locations[0] });
}

interface FileCall {
  name: string;
  input: Record<string, unknown>;
  content?: string;
  location?: string;
}
function fileDetail({
  name,
  input,
  content,
  location,
}: FileCall): ProviderToolCallDetail | undefined {
  const filePath = input.file_path ?? input.path ?? location;
  if (typeof filePath !== "string") return;
  if (name === "read") return { type: "read", filePath, content };
  if (name === "write" && typeof input.content === "string")
    return { type: "write", filePath, content: input.content };
  if (
    name === "edit" &&
    typeof input.old_string === "string" &&
    typeof input.new_string === "string"
  ) {
    return { type: "edit", filePath, oldString: input.old_string, newString: input.new_string };
  }
}

export const mapToolCall: NonNullable<AcpTransformer["toolCall"]> = (call, context) => {
  const name = call.name ?? call.title;
  if (name.startsWith("mcp_")) {
    const parts = /^mcp__(.+?)__(.+)$/.exec(name);
    const servers = new Set([...(context.mcpServerNames ?? []), "paseo"]);
    const matches = [...servers].filter((server) => name.startsWith("mcp_" + server + "_"));
    let label = name;
    if (parts) label = parts[1] + "." + parts[2];
    else if (matches.length === 1) label = matches[0] + "." + name.slice(matches[0].length + 5);
    return {
      ...call,
      name: label,
      detail: { type: "unknown", input: call.input, output: call.output },
    };
  }
  const detail = nativeDetail(call, name);
  return detail ? { ...call, detail } : call;
};
