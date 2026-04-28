# Agent Dependency Atlas

An interactive dependency atlas for tool-calling agents. It maps tools as typed routing prerequisites, showing what an agent needs to fetch, resolve, or ask before safely calling downstream tools.

## Overview

Tool dependency graphs should model agent execution prerequisites, not just matching parameter names.

The core idea is simple: before an agent calls a tool, it often needs missing context. A useful graph should show whether that context can be produced by another tool, resolved from a human reference, inferred from account or resource scope, or requested from the user/model.

This project analyzes Composio tools from `googlesuper` and `github` and renders the resulting routing graph as a browser-based atlas.

## Why This Matters

Agents often fail because they call tools before resolving required context.

- Replying to an email requires resolving the right thread first.
- Commenting on a GitHub issue requires repo and issue context first.
- Sharing a Drive file requires resolving both the file ID and the recipient.

The atlas is designed as a preflight layer: it helps an agent decide what to fetch, resolve, or ask before taking action.

## Features

- Interactive graph UI
- Typed dependency edges
- Edge type filters
- Toolkit filters
- Tool search
- Node and edge side panels
- Guided routes and trace evidence
- Isolated tools hidden by default
- High-confidence edge philosophy focused on precision over fake completeness

## Edge Taxonomy

| Edge type | Meaning |
|---|---|
| `ID_CHAIN` | A source tool can provide a concrete resource identifier needed by a downstream tool. |
| `RESOLUTION_LOOKUP` | A tool resolves an ambiguous human reference into an executable identifier, such as an email address. |
| `AUTH_PREREQ` | A downstream action requires authenticated account context. |
| `RESOURCE_CONTEXT` | A tool needs surrounding scope such as owner, repo, branch, issue, or pull request context. |
| `SEARCH_THEN_ACT` | An agent should discover candidate resources before mutating or acting on one. |
| `USER_INPUT_REQUIRED` | The input is user/model-authored text or intent, not a deterministic tool output. |

## Design Philosophy

The graph favors precision over fake completeness.

Generic `id` fields are not automatically connected. An ID is only useful when the resource context is known. A Gmail message ID, Google Drive file ID, GitHub issue number, and calendar event ID are different routing artifacts.

Freeform fields like `body`, `subject`, `query`, and `description` usually require user or model input. They are modeled separately instead of being connected to unrelated text-producing tools.

Disconnected tools are intentionally preserved in `graph.json` but hidden by default in the UI. This keeps the default graph focused on high-confidence routing structure without deleting any analyzed tools.

## Example Routes

| User task | Agent route | Dependency types |
|---|---|---|
| Reply to the latest email from Sarah | Search Gmail -> resolve `gmail_thread_id` -> reply to thread -> provide body | `SEARCH_THEN_ACT`, `ID_CHAIN`, `USER_INPUT_REQUIRED` |
| Email Alex the meeting notes | Search contacts -> resolve `email_address` -> send Gmail message -> provide body | `RESOLUTION_LOOKUP`, `ID_CHAIN`, `USER_INPUT_REQUIRED` |
| Share a Drive file | Search Drive -> resolve `google_drive_file_id` -> resolve recipient email -> share file | `SEARCH_THEN_ACT`, `ID_CHAIN`, `RESOLUTION_LOOKUP` |
| Comment on a GitHub issue | Resolve repo context -> list/search issues -> resolve issue -> comment | `RESOURCE_CONTEXT`, `SEARCH_THEN_ACT`, `ID_CHAIN` |
| Review a pull request | Resolve repo context -> list PRs -> resolve PR -> create review/comment | `RESOURCE_CONTEXT`, `SEARCH_THEN_ACT`, `ID_CHAIN` |

## Project Structure

| Path | Purpose |
|---|---|
| `src/fetch.ts` | Fetch raw Composio tool schemas for the selected toolkits. |
| `src/extract.ts` | Extract tool signatures, consumers, producers, and normalized routing keys. |
| `src/candidates.ts` | Generate candidate dependency edges from producer/consumer matches. |
| `src/classify.ts` | Classify candidate edges into routing-relevant edge types. |
| `src/render.ts` | Render `graph.json` into the interactive `graph.html` atlas. |
| `graph.json` | Final graph data used by the renderer. |
| `graph.html` | Self-contained interactive visualization. |
| `FINDINGS.md` | Design notes, analysis, and routing rationale. |

## Running Locally

```bash
bun install
bun src/render.ts
open graph.html
```

To regenerate the full graph from live Composio schemas, create a local `.env` with the required API keys and run:

```bash
bun run pipeline
```

The repository is configured to ignore `.env`, `node_modules`, `.DS_Store`, and logs.

## Data Source

The current atlas is built from Composio `googlesuper` and `github` tools. The modeling approach is general: the important layer is the typed agent-routing dependency model, not any single provider.
