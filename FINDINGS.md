# Findings

## 1. Core insight

A useful tool dependency graph should model agent-routing prerequisites, not just matching schema fields. In this project, Composio tools provide the source schemas, but the routing model is provider-agnostic.

The important question is not “which tools both mention `id`?” It is: **what does an agent need to know before it can safely call this tool?**

That framing led to six edge types:

- `ID_CHAIN`
- `RESOLUTION_LOOKUP`
- `AUTH_PREREQ`
- `RESOURCE_CONTEXT`
- `SEARCH_THEN_ACT`
- `USER_INPUT_REQUIRED`

Together, these describe whether a downstream tool needs a concrete resource ID, a lookup step, account context, surrounding resource context, a prior search, or user/model-authored input.

## 2. What surprised me

Most tool parameters should **not** become graph edges.

Fields like `body`, `subject`, `query`, `description`, `name`, and generic `id` often look connectable, but they are usually user/model-authored inputs or resource-specific identifiers. Connecting them would make the graph denser but less useful.

Many tools are therefore intentionally isolated. They are preserved in `graph.json` and hidden by default in the UI so the default visualization emphasizes high-confidence routing structure instead of noisy schema overlap.

## 3. What I would build next

This could become a preflight planner for tool-calling agents.

Before an agent calls a tool, the graph could answer:

- which required inputs are already known
- which can be produced by earlier tools
- which require user clarification
- which actions need higher confidence because they mutate external state

## What I built

I built a pipeline that fetches raw Composio tools for:

- `googlesuper`
- `github`

Then I extract each tool’s produced and consumed fields, normalize those fields into context-aware resource keys, generate candidate dependency edges, classify those edges into dependency types, and render the result as an interactive graph.

Current output:

- 1308 tools analyzed
- 706 high-confidence dependency edges
- 366 ID chain edges
- 34 resolution lookup edges
- 54 user-input-required edges

## Why simple schema matching is not enough

A naive dependency graph would connect every field named `id`, `name`, `email`, or `url`. That creates a visually dense graph, but it is not useful for agent execution.

The main failure mode is false dependency inflation. For example:

- a Gmail `message_id` is not the same as a Google Drive `file_id`
- a GitHub `issue_number` is not the same as a pull request ID
- a calendar `event_id` is not interchangeable with a contact ID
- a generic `id` field usually only becomes meaningful after knowing the surrounding resource type

So I normalized fields into typed resource keys like:

- `gmail_thread_id`
- `gmail_message_id`
- `email_address`
- `google_drive_file_id`
- `spreadsheet_id`
- `calendar_event_id`
- `github_repo`
- `github_owner`
- `github_issue`
- `github_pull_request`
- `github_branch`
- `github_commit_sha`
- `contact_id`

This makes the graph more useful because an edge means “this output can plausibly satisfy this future tool input,” not merely “these fields share a string name.”

## Edge taxonomy

I classified dependency edges into routing-relevant types:

### 1. ID_CHAIN

A prior tool returns a concrete resource identifier that a later tool needs.

Example pattern:

- list/search/get tool returns `gmail_thread_id`
- reply/update/delete tool consumes `gmail_thread_id`

This is the cleanest dependency type because the output can directly unlock the next action.

### 2. RESOLUTION_LOOKUP

A tool resolves an ambiguous human input into an executable identifier.

Example pattern:

- user provides a person’s name
- contacts/search tool resolves it to an email address
- Gmail tool consumes the email address

This is important because agents often receive natural language inputs, not API-ready IDs.

### 3. AUTH_PREREQ

Some actions require account, user, or authentication context before execution.

This edge type models cases where the agent must know which connected account, profile, or authenticated context it is operating under before executing the downstream action.

### 4. RESOURCE_CONTEXT

Some tools require surrounding resource context, not just a single ID.

Example pattern:

- GitHub issue operations often need owner + repo + issue number
- GitHub branch or commit operations often need owner + repo + branch/SHA

This captures that an agent may need to gather a bundle of context before taking action.

### 5. SEARCH_THEN_ACT

Some execution flows naturally require search/list/discover before mutation.

Example pattern:

- search files
- select a file
- update/share/delete the file

This is one of the most common agent workflows: discover candidate resources, then act on the selected resource.

### 6. USER_INPUT_REQUIRED

Some required fields cannot safely be inferred from another tool.

Example pattern:

- email body
- commit message
- calendar event title
- freeform search query
- natural language instruction

Instead of pretending every required input has an upstream tool dependency, I explicitly mark these as requiring user or model-provided input.

## Important design decision: isolated tools

The graph intentionally leaves many tools disconnected. I only connect tools when there is a high-confidence agent-routing dependency, instead of forcing every schema field into a noisy edge.

This means disconnected nodes are not necessarily failures. Many tools either:

- take user-authored freeform input,
- operate independently,
- require context that is not safely inferable from another tool,
- or expose fields too generic to connect with confidence.

For readability, the visualization hides isolated tools by default while preserving them in the underlying graph data. This keeps the default view focused on meaningful dependency structure without deleting any tools from the analysis.

## False positives I intentionally rejected

A major part of the work was deciding what **not** to connect:

- generic `id` fields across unrelated tools
- freeform content fields like `body`, `subject`, `message`, `query`, and `description`
- same-name fields across different resource contexts
- mutation tools without resolved context

A dense graph would look more complete, but would be less useful for agent execution.

## Top routing hubs

The most important nodes are not necessarily business tools; they are routing hubs that explain what an agent needs before execution.

| Hub | Routing role |
|---|---|
| `USER_INPUT` | Represents required freeform values that cannot safely come from another tool: message bodies, comments, titles, search queries, commit messages, and other user/model-authored fields. |
| `AUTH` | Represents authenticated connected-account context for important mutation tools. It prevents the graph from implying that sensitive actions can run without account context. |
| `CONTACT_RESOLUTION` | Represents the step of turning human references like "Sarah" or "Alex" into executable contact identifiers, especially `email_address`. |
| `REPO_CONTEXT` / GitHub repo context | GitHub operations commonly require owner + repo + issue/PR/branch/commit context. The graph models this as `RESOURCE_CONTEXT` rather than pretending a single field is enough. |
| Gmail thread/message IDs | `gmail_thread_id` and `gmail_message_id` are central to reply, forward, label, and message-management flows. They are concrete IDs that agents must resolve before acting. |
| Drive file IDs | `google_drive_file_id` is the executable handle for sharing, editing, downloading, or deleting Drive resources. Natural-language file names must be resolved into this ID first. |
| GitHub repo context | `github_owner`, `github_repo`, `github_issue`, `github_pull_request`, `github_branch`, and `github_commit_sha` form the context bundle needed for most GitHub mutations. |

These hubs make the graph useful as an agent preflight layer: they identify missing context before the agent calls a downstream tool.

## Why this is useful for an agent

This graph can support an agent router in three concrete ways:

1. Preflight planning
   Before executing a tool, the agent can inspect missing required inputs and identify prerequisite tools that may produce them.

2. Safer action execution
   The graph avoids connecting generic fields like `id` across unrelated domains, reducing the chance of passing the wrong resource identifier into a destructive action.

3. Better user clarification
   If no upstream tool can provide a required field, the graph can tell the agent to ask the user directly instead of hallucinating a value.

## Example agent-routing flows

### Gmail reply flow

User intent: “Reply to the latest email from Sarah.”

Likely route:

1. Search/list Gmail messages or threads
2. Resolve the relevant `gmail_thread_id`
3. Use that ID to call the thread reply tool
4. Ask for or generate the reply body if not provided

This is modeled as an ID chain plus user-input-required dependency.

### Contact resolution flow

User intent: “Email Alex about tomorrow’s meeting.”

Likely route:

1. Search contacts for “Alex”
2. Resolve Alex into an `email_address`
3. Use Gmail send tool with that email address
4. Ask for/generate the email body

This is modeled as a resolution lookup dependency.

### GitHub issue flow

User intent: “Comment on the bug we opened in the repo.”

Likely route:

1. Identify owner/repo context
2. Search/list issues
3. Resolve `github_issue`
4. Call comment/update action with issue context

This is modeled as resource context plus search-then-act dependency.

## Trace evidence

These traces test whether the graph can explain real agent execution plans, not just matching schema fields.

| User task | Agent route | Dependency types |
|---|---|---|
| Reply to the latest email from Sarah | Search Gmail -> resolve `gmail_thread_id` -> reply to thread -> provide body | `SEARCH_THEN_ACT`, `ID_CHAIN`, `USER_INPUT_REQUIRED` |
| Email Alex the meeting notes | Search contacts -> resolve `email_address` -> send Gmail message -> provide body | `RESOLUTION_LOOKUP`, `ID_CHAIN`, `USER_INPUT_REQUIRED` |
| Share a Drive file | Search Drive -> resolve `google_drive_file_id` -> resolve recipient email -> share file | `SEARCH_THEN_ACT`, `ID_CHAIN`, `RESOLUTION_LOOKUP` |
| Comment on a GitHub issue | Resolve repo context -> list/search issues -> resolve issue -> comment | `RESOURCE_CONTEXT`, `SEARCH_THEN_ACT`, `ID_CHAIN` |
| Review a pull request | Resolve repo context -> list PRs -> resolve PR -> create review/comment | `RESOURCE_CONTEXT`, `SEARCH_THEN_ACT`, `ID_CHAIN` |

The UI trace panel uses these workflows to highlight real matching graph edges when present. If an exact edge is not present, it is labeled as partially validated rather than inventing a connection.

## Confidence scoring

Edges are intentionally conservative. Candidate edges are scored before classification using signals such as:

- matching normalized resource key, for example `github_issue` or `email_address`
- same toolkit, which increases likelihood that schemas refer to the same resource family
- read/list/search/get source tools feeding create/update/delete/send/comment/share target tools
- required target inputs, which are more likely to be meaningful prerequisites
- penalties for generic fields like `id`, `name`, `title`, `body`, `content`, and `query`

Then each surviving edge is assigned a routing type and confidence. High-confidence edges generally represent either concrete resource identifiers (`ID_CHAIN`), human-to-resource resolution (`RESOLUTION_LOOKUP`), required account context (`AUTH_PREREQ`), surrounding resource scope (`RESOURCE_CONTEXT`), discovery-before-action (`SEARCH_THEN_ACT`), or required user/model text (`USER_INPUT_REQUIRED`).

The result is not a full execution planner. It is a precise preflight graph: it tells an agent which prerequisites are safe to infer from tools, which values must come from the user/model, and which tempting schema matches should be ignored.

## Why this matters for large tool surfaces

Composio exposes a large tool surface, which makes it a useful test bed for this problem. The hard part for an agent is not just choosing a tool; it is knowing what must be fetched, resolved, or clarified before calling that tool safely.

This dependency graph frames tool schemas as an agent preflight and planning layer. Before execution, an agent can inspect the target tool, see missing prerequisites, follow high-confidence dependency edges to gather context, and avoid unsafe generic matches. That makes tool use more reliable, especially for multi-step tasks like replying to email, sharing files, and modifying GitHub issues or pull requests.

## Limitations

This graph is intentionally conservative. It favors precision over recall.

Known limitations:

- Some dependencies may be missed when tool descriptions imply a relationship but schemas do not expose a clean field.
- Some fields require deeper semantic interpretation than static schema analysis can provide.
- Ranking candidate prerequisite tools would improve execution quality further.
- Runtime traces could validate which dependency edges are actually used by agents in practice.
- Some user-input-required fields could be filled by an LLM, but I still mark them separately because they are not deterministic tool outputs.

## What I would improve next

With more time, I would add:

1. Confidence scores per edge
   Each edge would have a score based on schema match strength, resource specificity, tool naming, and description similarity.

2. Multi-step route generation
   Instead of only showing direct dependencies, the system would generate executable plans like:
   `search contacts -> resolve email -> send Gmail message`.

3. Runtime validation
   I would compare the static graph against real agent traces to see which edges are actually useful.

4. Ambiguity handling
   If multiple tools can produce the same resource key, the router should rank them by safety and intent fit.

5. Destructive-action safeguards
   Delete/update/send actions should require higher-confidence dependencies than read/list/search actions.

## Summary

The main contribution is a dependency graph that understands tool relationships as agent execution prerequisites.

Rather than overfitting to matching schema names, I built a typed dependency model that distinguishes ID chains, lookup resolution, auth prerequisites, resource context, search-then-act flows, and user-input-required fields. That makes the graph more useful for actual agent routing: it can tell an agent what to fetch, what to ask the user, and what not to connect.
