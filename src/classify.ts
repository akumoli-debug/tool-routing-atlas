import "dotenv/config";
import { readFileSync, writeFileSync } from "fs";

type EdgeType =
  | "ID_CHAIN"
  | "RESOLUTION_LOOKUP"
  | "AUTH_PREREQ"
  | "RESOURCE_CONTEXT"
  | "SEARCH_THEN_ACT"
  | "USER_INPUT_REQUIRED"
  | "INVALID";

interface ToolSignature {
  id: string;
  label: string;
  toolkit: string;
  description: string;
  inputs: Record<string, string>;
  outputs: Record<string, string>;
}

interface Consumer {
  tool: string;
  toolkit: string;
  param: string;
  normalized_key: string;
  required: boolean;
  description: string;
}

interface Signatures {
  tools: ToolSignature[];
  consumers: Consumer[];
}

interface CandidateEdge {
  source: string;
  target: string;
  via_field: string;
  normalized_key: string;
  score: number;
  producer_field: string;
  consumer_param: string;
  producer_toolkit: string;
  consumer_toolkit: string;
}

interface GraphNode {
  id: string;
  label: string;
  toolkit: string;
  type: string;
  description: string;
  inputs: Record<string, string>;
  outputs: Record<string, string>;
}

interface GraphEdge {
  source: string;
  target: string;
  via_field: string;
  edge_type: Exclude<EdgeType, "INVALID">;
  confidence: number;
  reasoning: string;
}

const signatures = JSON.parse(readFileSync("signatures.json", "utf-8")) as Signatures;
const candidates = JSON.parse(readFileSync("candidate_edges.json", "utf-8")) as CandidateEdge[];

const toolById = new Map(signatures.tools.map((tool) => [tool.id, tool]));
const readOps = /(^|_)(list|search|get|find|read|fetch|lookup|retrieve)(_|$)/;
const mutationOps = /(^|_)(create|update|delete|reply|send|add|modify|comment|assign|share|remove|post|patch|merge)(_|$)/;
const userInputFields = new Set(["body", "title", "comment", "message", "content", "query"]);

function lowerTool(id: string): string {
  const tool = toolById.get(id);
  return `${id} ${tool?.label ?? ""} ${tool?.description ?? ""}`.toLowerCase();
}

function classify(candidate: CandidateEdge): { edge_type: EdgeType; confidence: number; reasoning: string } {
  const key = candidate.normalized_key;
  const sourceText = lowerTool(candidate.source);
  const targetText = lowerTool(candidate.target);
  const sourceRead = readOps.test(candidate.source.toLowerCase());
  const targetMutation = mutationOps.test(candidate.target.toLowerCase());

  if (/(auth|token|credential)/.test(key)) {
    return { edge_type: "AUTH_PREREQ", confidence: 0.9, reasoning: "Authentication or credential prerequisite." };
  }
  if (key === "email_address" || key === "contact_id") {
    return { edge_type: "RESOLUTION_LOOKUP", confidence: 0.85, reasoning: "Contact or email output resolves a recipient-style input." };
  }
  if (["github_owner", "github_repo", "github_branch"].includes(key)) {
    return { edge_type: "RESOURCE_CONTEXT", confidence: 0.8, reasoning: "Repository, owner, or branch context scopes the target tool." };
  }
  if (
    [
      "gmail_thread_id",
      "gmail_message_id",
      "google_drive_file_id",
      "spreadsheet_id",
      "calendar_event_id",
      "github_issue",
      "github_pull_request",
      "github_commit_sha",
    ].includes(key)
  ) {
    return { edge_type: "ID_CHAIN", confidence: 0.82, reasoning: "A concrete resource identifier can be chained into the target tool." };
  }
  if (sourceRead && targetMutation) {
    return { edge_type: "SEARCH_THEN_ACT", confidence: 0.82, reasoning: "A read/search/list tool feeds a mutation/action tool." };
  }
  if (/search|list|find|read|get/.test(sourceText) && /create|update|send|reply|comment|share|assign|delete/.test(targetText)) {
    return { edge_type: "SEARCH_THEN_ACT", confidence: 0.75, reasoning: "Tool names indicate discovery followed by action." };
  }
  return { edge_type: "INVALID", confidence: 0.4, reasoning: "No deterministic dependency rule matched." };
}

function isSearchThenAct(candidate: CandidateEdge): boolean {
  return (
    readOps.test(candidate.source.toLowerCase()) &&
    mutationOps.test(candidate.target.toLowerCase())
  );
}

function addEdge(edges: GraphEdge[], edge: GraphEdge, seen: Set<string>) {
  const key = `${edge.source}->${edge.target}:${edge.via_field}:${edge.edge_type}`;
  if (seen.has(key)) return;
  seen.add(key);
  edges.push(edge);
}

const nodes: GraphNode[] = signatures.tools.map((tool) => ({
  id: tool.id,
  label: tool.label,
  toolkit: tool.toolkit,
  type: "tool",
  description: tool.description,
  inputs: tool.inputs,
  outputs: tool.outputs,
}));

nodes.unshift(
  {
    id: "USER_INPUT",
    label: "User Input",
    toolkit: "system",
    type: "source",
    description: "Human-provided free text such as body, title, message, comment, content, or query.",
    inputs: {},
    outputs: Object.fromEntries([...userInputFields].map((field) => [field, field])),
  },
  {
    id: "AUTH",
    label: "Auth",
    toolkit: "system",
    type: "source",
    description: "Authenticated account prerequisite for important mutation tools.",
    inputs: {},
    outputs: { auth: "auth" },
  },
  {
    id: "CONTACT_RESOLUTION",
    label: "Contact Resolution",
    toolkit: "system",
    type: "source",
    description: "Resolved contact and email address context.",
    inputs: {},
    outputs: { email_address: "email_address", contact_id: "contact_id" },
  },
  {
    id: "SEARCH_RESULTS",
    label: "Search Results",
    toolkit: "system",
    type: "source",
    description: "Generic search results that bridge discovery into action.",
    inputs: {},
    outputs: { result: "result" },
  },
);

const edges: GraphEdge[] = [];
const seen = new Set<string>();

for (const candidate of candidates) {
  const result = classify(candidate);
  if (result.edge_type === "INVALID" || result.confidence < 0.7) continue;
  addEdge(
    edges,
    {
      source: candidate.source,
      target: candidate.target,
      via_field: candidate.via_field,
      edge_type: result.edge_type,
      confidence: Math.max(result.confidence, Math.min(0.95, candidate.score)),
      reasoning: result.reasoning,
    },
    seen,
  );
}

let searchThenActExtras = 0;
for (const candidate of candidates) {
  if (searchThenActExtras >= 80 || !isSearchThenAct(candidate)) continue;
  addEdge(
    edges,
    {
      source: candidate.source,
      target: candidate.target,
      via_field: candidate.via_field,
      edge_type: "SEARCH_THEN_ACT",
      confidence: 0.78,
      reasoning: "A discovery/read tool result can be used immediately by an action or mutation tool.",
    },
    seen,
  );
  searchThenActExtras += 1;
}

for (const consumer of signatures.consumers) {
  const param = consumer.param.toLowerCase();
  const target = toolById.get(consumer.tool);
  if (!target) continue;
  if (consumer.required && userInputFields.has(param)) {
    addEdge(
      edges,
      {
        source: "USER_INPUT",
        target: consumer.tool,
        via_field: consumer.param,
        edge_type: "USER_INPUT_REQUIRED",
        confidence: 0.9,
        reasoning: "Required free-text content must come from the user.",
      },
      seen,
    );
  }
  if (consumer.normalized_key === "email_address" && /send|email|mail|gmail/.test(lowerTool(consumer.tool))) {
    addEdge(
      edges,
      {
        source: "CONTACT_RESOLUTION",
        target: consumer.tool,
        via_field: consumer.param,
        edge_type: "RESOLUTION_LOOKUP",
        confidence: 0.88,
        reasoning: "Email sending tools require a resolved recipient address.",
      },
      seen,
    );
  }
}

const authTargets = signatures.tools
  .filter((tool) => mutationOps.test(tool.id.toLowerCase()))
  .filter((tool) => /(send|reply|delete|create|update|share|comment|assign|merge|add)/.test(tool.id.toLowerCase()))
  .slice(0, 40);

for (const tool of authTargets) {
  addEdge(
    edges,
    {
      source: "AUTH",
      target: tool.id,
      via_field: "auth",
      edge_type: "AUTH_PREREQ",
      confidence: 0.86,
      reasoning: "Important mutation tools require an authenticated connected account.",
    },
    seen,
  );
}

const by_edge_type = edges.reduce<Record<string, number>>((acc, edge) => {
  acc[edge.edge_type] = (acc[edge.edge_type] ?? 0) + 1;
  return acc;
}, {});

const graph = {
  nodes,
  edges,
  stats: {
    tool_count: nodes.length,
    edge_count: edges.length,
    by_edge_type,
  },
};

writeFileSync("graph.json", JSON.stringify(graph, null, 2), "utf-8");
console.log(`graph: ${nodes.length} nodes, ${edges.length} edges`);
console.log(JSON.stringify(by_edge_type, null, 2));
