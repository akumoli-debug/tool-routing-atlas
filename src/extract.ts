import { readFileSync, writeFileSync } from "fs";

type JsonObject = Record<string, unknown>;

interface Consumer {
  tool: string;
  toolkit: string;
  param: string;
  normalized_key: string;
  required: boolean;
  description: string;
}

interface Producer {
  tool: string;
  toolkit: string;
  field: string;
  normalized_key: string;
  source: "schema" | "inferred";
  description: string;
}

interface ToolSignature {
  id: string;
  label: string;
  toolkit: string;
  description: string;
  inputs: Record<string, string>;
  outputs: Record<string, string>;
}

interface Signatures {
  tools: ToolSignature[];
  consumers: Consumer[];
  producers: Producer[];
}

const TOOLKIT_FILES = [
  { toolkit: "googlesuper", path: "googlesuper_tools.json" },
  { toolkit: "github", path: "github_tools.json" },
];

const KNOWN_KEYS = new Set([
  "gmail_thread_id",
  "gmail_message_id",
  "email_address",
  "google_drive_file_id",
  "spreadsheet_id",
  "calendar_event_id",
  "github_repo",
  "github_owner",
  "github_issue",
  "github_pull_request",
  "github_branch",
  "github_commit_sha",
  "contact_id",
]);

function isObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function snake(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

function arrayFromPayload(payload: unknown): JsonObject[] {
  if (Array.isArray(payload)) return payload.filter(isObject);
  if (!isObject(payload)) return [];
  for (const key of ["items", "data", "tools", "results"]) {
    if (Array.isArray(payload[key])) return payload[key].filter(isObject);
  }
  return Object.values(payload).filter(isObject);
}

function pickObject(value: JsonObject, paths: string[][]): JsonObject | undefined {
  for (const path of paths) {
    let cursor: unknown = value;
    for (const part of path) {
      cursor = isObject(cursor) ? cursor[part] : undefined;
    }
    if (isObject(cursor)) return cursor;
  }
  return undefined;
}

function getToolId(tool: JsonObject, toolkit: string): string {
  const raw =
    asString(tool.slug) ||
    asString(tool.name) ||
    asString(tool.key) ||
    asString(tool.id) ||
    `${toolkit}_${Math.random().toString(36).slice(2)}`;
  return snake(raw).toUpperCase();
}

function getToolLabel(tool: JsonObject, id: string): string {
  return (
    asString(tool.name) ||
    asString(tool.displayName) ||
    asString(tool.display_name) ||
    id
  );
}

function getDescription(tool: JsonObject): string {
  return (
    asString(tool.description) ||
    asString(tool.desc) ||
    asString(tool.summary) ||
    asString(tool.prompt) ||
    ""
  );
}

function getSchema(tool: JsonObject, kind: "input" | "output"): JsonObject | undefined {
  const inputPaths = [
    ["inputParameters"],
    ["input_parameters"],
    ["inputSchema"],
    ["input_schema"],
    ["parameters"],
    ["schema", "parameters"],
    ["function", "parameters"],
    ["toolkit", "schema", "parameters"],
  ];
  const outputPaths = [
    ["outputParameters"],
    ["output_parameters"],
    ["outputSchema"],
    ["output_schema"],
    ["responseSchema"],
    ["response_schema"],
    ["schema", "output"],
    ["schema", "response"],
    ["returns"],
  ];
  return pickObject(tool, kind === "input" ? inputPaths : outputPaths);
}

function schemaProperties(schema: unknown): Record<string, JsonObject> {
  if (!isObject(schema)) return {};
  if (isObject(schema.properties)) {
    return Object.fromEntries(
      Object.entries(schema.properties).filter((entry): entry is [string, JsonObject] =>
        isObject(entry[1]),
      ),
    );
  }
  if (isObject(schema.parameters)) return schemaProperties(schema.parameters);
  if (isObject(schema.items)) return schemaProperties(schema.items);
  return {};
}

function requiredSet(schema: unknown): Set<string> {
  if (!isObject(schema) || !Array.isArray(schema.required)) return new Set();
  return new Set(schema.required.filter((value): value is string => typeof value === "string"));
}

function textFor(toolId: string, toolkit: string, param = "", description = ""): string {
  return `${toolkit} ${toolId} ${param} ${description}`.toLowerCase();
}

function normalizeKey(toolId: string, toolkit: string, field: string, description = ""): string {
  const fieldKey = snake(field);
  const text = textFor(toolId, toolkit, field, description);

  if (/github|git_hub|repo|repository|issue|pull|branch|commit|owner/.test(text)) {
    if (/owner|org|organization/.test(fieldKey)) return "github_owner";
    if (/repo|repository|full_name/.test(fieldKey)) return "github_repo";
    if (/pull|pr/.test(fieldKey) || /pull request/.test(text)) return "github_pull_request";
    if (/issue/.test(fieldKey) || /issue/.test(text)) return "github_issue";
    if (/branch|ref/.test(fieldKey) || /branch/.test(text)) return "github_branch";
    if (/sha|commit/.test(fieldKey) || /commit/.test(text)) return "github_commit_sha";
  }
  if (/thread/.test(text) && /gmail|mail/.test(text)) return "gmail_thread_id";
  if (/(message|mail)/.test(text) && /gmail|email|mail/.test(text) && /(^|_)id$|message_id|mail_id/.test(fieldKey)) {
    return "gmail_message_id";
  }
  if (
    /(^|_)(email|e_mail|recipient|recipients|sender|from|to|cc|bcc|reply_to)(_|$)/.test(fieldKey) ||
    /email address/.test(text)
  ) {
    return "email_address";
  }
  if (/spreadsheet|sheet/.test(text)) return "spreadsheet_id";
  if (/calendar/.test(text) && /event/.test(text)) return "calendar_event_id";
  if (/drive|file|folder|document|doc/.test(text) && /(^|_)id$|file_id|folder_id|document_id|doc_id/.test(fieldKey)) {
    return "google_drive_file_id";
  }
  if (/contact/.test(text) && /(^|_)id$|contact_id/.test(fieldKey)) return "contact_id";

  return fieldKey || "unknown";
}

function opKind(toolId: string): "read" | "write" | "other" {
  const id = toolId.toLowerCase();
  if (/(^|_)(list|search|get|find|read|fetch|lookup|retrieve)(_|$)/.test(id)) return "read";
  if (/(^|_)(create|update|delete|reply|send|add|modify|comment|assign|share|remove|post|patch|merge)(_|$)/.test(id)) return "write";
  return "other";
}

function inferProducerKeys(toolId: string, toolkit: string, description: string): string[] {
  const text = textFor(toolId, toolkit, "", description);
  const keys = new Set<string>();
  const readish = opKind(toolId) === "read";

  if (/gmail|email|mail/.test(text)) {
    if (/thread/.test(text) || readish) keys.add("gmail_thread_id");
    if (/message|mail/.test(text) || readish) keys.add("gmail_message_id");
    if (/contact|recipient|sender|email/.test(text) || readish) keys.add("email_address");
  }
  if (/drive|file|folder|document|doc/.test(text)) keys.add("google_drive_file_id");
  if (/sheet|spreadsheet/.test(text)) keys.add("spreadsheet_id");
  if (/calendar|event/.test(text)) keys.add("calendar_event_id");
  if (/contact|people|person/.test(text)) {
    keys.add("contact_id");
    keys.add("email_address");
  }
  if (/github|repo|repository|issue|pull|branch|commit/.test(text)) {
    keys.add("github_owner");
    keys.add("github_repo");
    if (/issue/.test(text) || readish) keys.add("github_issue");
    if (/pull|pr/.test(text) || readish) keys.add("github_pull_request");
    if (/branch|ref/.test(text) || readish) keys.add("github_branch");
    if (/commit|sha/.test(text) || readish) keys.add("github_commit_sha");
  }

  return [...keys].filter((key) => KNOWN_KEYS.has(key));
}

function extractTool(tool: JsonObject, fallbackToolkit: string): {
  signature: ToolSignature;
  consumers: Consumer[];
  producers: Producer[];
} {
  const toolkit =
    asString(tool.toolkit) ||
    asString(tool.toolkitSlug) ||
    asString(tool.toolkit_slug) ||
    fallbackToolkit;
  const id = getToolId(tool, toolkit);
  const label = getToolLabel(tool, id);
  const description = getDescription(tool);
  const inputSchema = getSchema(tool, "input");
  const outputSchema = getSchema(tool, "output");
  const inputProps = schemaProperties(inputSchema);
  const outputProps = schemaProperties(outputSchema);
  const required = requiredSet(inputSchema);
  const consumers: Consumer[] = [];
  const producers: Producer[] = [];
  const inputs: Record<string, string> = {};
  const outputs: Record<string, string> = {};

  for (const [param, prop] of Object.entries(inputProps)) {
    const desc = asString(prop.description);
    const normalized_key = normalizeKey(id, toolkit, param, desc);
    consumers.push({
      tool: id,
      toolkit,
      param,
      normalized_key,
      required: required.has(param),
      description: desc,
    });
    inputs[param] = normalized_key;
  }

  for (const [field, prop] of Object.entries(outputProps)) {
    const desc = asString(prop.description);
    const normalized_key = normalizeKey(id, toolkit, field, desc);
    producers.push({
      tool: id,
      toolkit,
      field,
      normalized_key,
      source: "schema",
      description: desc,
    });
    outputs[field] = normalized_key;
  }

  for (const key of inferProducerKeys(id, toolkit, description)) {
    const exists = producers.some((producer) => producer.normalized_key === key);
    if (!exists) {
      producers.push({
        tool: id,
        toolkit,
        field: key,
        normalized_key: key,
        source: "inferred",
        description: `Inferred from ${label}`,
      });
    }
    outputs[key] = key;
  }

  return {
    signature: { id, label, toolkit, description, inputs, outputs },
    consumers,
    producers,
  };
}

const signatures: Signatures = { tools: [], consumers: [], producers: [] };

for (const { toolkit, path } of TOOLKIT_FILES) {
  const payload = JSON.parse(readFileSync(path, "utf-8")) as unknown;
  for (const tool of arrayFromPayload(payload)) {
    const extracted = extractTool(tool, toolkit);
    signatures.tools.push(extracted.signature);
    signatures.consumers.push(...extracted.consumers);
    signatures.producers.push(...extracted.producers);
  }
}

writeFileSync("signatures.json", JSON.stringify(signatures, null, 2), "utf-8");
console.log(
  `signatures: ${signatures.tools.length} tools, ${signatures.consumers.length} consumers, ${signatures.producers.length} producers`,
);
