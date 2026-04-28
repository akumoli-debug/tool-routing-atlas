import "dotenv/config";
import { writeFile } from "fs/promises";
import { Composio } from "@composio/core";

type ToolkitName = "googlesuper" | "github";

const apiKey = process.env.COMPOSIO_API_KEY;

function makeComposio() {
  try {
    return apiKey
      ? new Composio({ apiKey } as ConstructorParameters<typeof Composio>[0])
      : new Composio();
  } catch {
    return new Composio();
  }
}

function toolCount(payload: unknown): number {
  if (Array.isArray(payload)) return payload.length;
  if (!payload || typeof payload !== "object") return 0;
  const value = payload as Record<string, unknown>;
  for (const key of ["items", "data", "tools", "results"]) {
    if (Array.isArray(value[key])) return value[key].length;
  }
  return 0;
}

async function fetchToolkit(toolkit: ToolkitName, outputPath: string) {
  const composio = makeComposio();
  const tools = await composio.tools.getRawComposioTools({
    toolkits: [toolkit],
    limit: 10000,
  });
  await writeFile(outputPath, JSON.stringify(tools, null, 2), "utf-8");
  console.log(`${toolkit}: ${toolCount(tools)} tools -> ${outputPath}`);
}

await fetchToolkit("googlesuper", "googlesuper_tools.json");
await fetchToolkit("github", "github_tools.json");
