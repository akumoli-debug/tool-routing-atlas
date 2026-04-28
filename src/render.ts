import { readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";

interface GraphNode {
  id: string;
  label: string;
  toolkit: string;
  type: string;
  description: string;
  inputs: Record<string, unknown>;
  outputs: Record<string, unknown>;
}

interface GraphEdge {
  source: string;
  target: string;
  via_field: string;
  edge_type: string;
  confidence: number;
  reasoning: string;
}

interface GraphStats {
  tool_count: number;
  edge_count: number;
  by_edge_type: Record<string, number>;
}

interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: GraphStats;
}

const GRAPH_PATH = join(import.meta.dir, "..", "graph.json");

if (!existsSync(GRAPH_PATH)) {
  console.error(
    "❌  graph.json not found. Run the pipeline first:\n" +
      "   bun src/fetch.ts\n" +
      "   bun src/extract.ts\n" +
      "   bun src/candidates.ts\n" +
      "   bun src/classify.ts"
  );
  process.exit(1);
}

const graph: Graph = JSON.parse(readFileSync(GRAPH_PATH, "utf-8"));
const stats = graph.stats ?? {
  tool_count: graph.nodes.length,
  edge_count: graph.edges.length,
  by_edge_type: graph.edges.reduce<Record<string, number>>((acc, e) => {
    acc[e.edge_type] = (acc[e.edge_type] ?? 0) + 1;
    return acc;
  }, {}),
};

// Compute connected node count at build time for the placeholder text
const connectedAtBuild = new Set<string>();
for (const e of graph.edges) {
  connectedAtBuild.add(e.source);
  connectedAtBuild.add(e.target);
}
const connectedCount = connectedAtBuild.size;
const isolatedCount = graph.nodes.length - connectedCount;

const graphDataJson = JSON.stringify({ nodes: graph.nodes, edges: graph.edges });
const statsJson = JSON.stringify(stats);

const html = /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Agent Dependency Atlas</title>
<script src="https://cdnjs.cloudflare.com/ajax/libs/cytoscape/3.29.2/cytoscape.min.js"></script>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  :root {
    --bg:       #0d1117;
    --surface:  #161b22;
    --surface2: #21262d;
    --border:   #30363d;
    --text:     #e6edf3;
    --muted:    #8b949e;
    --accent:   #58a6ff;
    --accent2:  #3fb950;

    --c-id-chain:         #f78166;
    --c-resolution:       #d2a8ff;
    --c-auth:             #ffa657;
    --c-resource:         #79c0ff;
    --c-search-act:       #56d364;
    --c-user-input:       #e3b341;

    --panel-w: 340px;
    --header-h: 56px;
  }
  html, body { height: 100%; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); overflow: hidden; }

  /* ── Layout ── */
  #app { display: grid; grid-template-rows: var(--header-h) minmax(0, 1fr); height: 100vh; }
  #header { display: flex; align-items: center; padding: 0 20px; background: var(--surface); border-bottom: 1px solid var(--border); gap: 16px; }
  #header h1 { font-size: 1.05rem; font-weight: 700; letter-spacing: .01em; }
  #header p  { font-size: .78rem; color: var(--muted); }
  #header .logo { width: 32px; height: 32px; border-radius: 8px; background: linear-gradient(135deg,#58a6ff,#d2a8ff); display: flex; align-items: center; justify-content: center; font-size: 16px; flex-shrink: 0; }
  #main { display: flex; flex-direction: column; overflow: hidden; min-height: 0; }

  /* ── Summary bar ── */
  #summary { display: flex; gap: 10px; padding: 10px 16px; background: var(--surface); border-bottom: 1px solid var(--border); flex-wrap: wrap; align-items: stretch; }
  .stat-card { background: var(--surface2); border: 1px solid var(--border); border-radius: 8px; padding: 8px 14px; min-width: 110px; }
  .stat-card .val { font-size: 1.5rem; font-weight: 700; line-height: 1; }
  .stat-card .lbl { font-size: .68rem; color: var(--muted); margin-top: 2px; text-transform: uppercase; letter-spacing: .06em; }
  .stat-card.c-id     { border-color: var(--c-id-chain); }
  .stat-card.c-res    { border-color: var(--c-resolution); }
  .stat-card.c-user   { border-color: var(--c-user-input); }
  .stat-card.c-connected { border-color: var(--accent2); }
  .stat-card.c-isolated  { border-color: var(--border); opacity: .7; }
  /* connected fraction sub-label */
  .stat-card .fraction { font-size: .68rem; color: var(--muted); margin-top: 1px; }
  .graph-note { padding: 8px 16px; background: #0f1620; border-bottom: 1px solid var(--border); color: var(--muted); font-size: .78rem; line-height: 1.4; }

  /* ── Guided routes bar ── */
  #routes { background: var(--surface2); border-bottom: 1px solid var(--border); padding: 8px 16px; display: flex; align-items: center; gap: 10px; overflow-x: auto; flex-shrink: 0; }
  #routes .routes-label { font-size: .7rem; color: var(--muted); text-transform: uppercase; letter-spacing: .06em; white-space: nowrap; }
  .route-pill { background: var(--surface); border: 1px solid var(--border); border-radius: 20px; padding: 4px 12px; font-size: .75rem; white-space: nowrap; cursor: pointer; transition: border-color .15s, background .15s; }
  .route-pill:hover { border-color: var(--accent); background: rgba(88,166,255,.08); }
  .route-pill.active { border-color: var(--accent); background: rgba(88,166,255,.08); }

  /* ── Trace evidence ── */
  #trace-evidence { background: var(--surface); border-bottom: 1px solid var(--border); padding: 6px 16px 7px; flex-shrink: 0; }
  .trace-head { display: flex; align-items: baseline; gap: 10px; margin-bottom: 5px; }
  .trace-head h2 { font-size: .72rem; text-transform: uppercase; letter-spacing: .08em; color: var(--text); white-space: nowrap; }
  .trace-head p { font-size: .7rem; color: var(--muted); line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .trace-grid { display: flex; gap: 7px; overflow-x: auto; padding-bottom: 2px; }
  .trace-card { background: var(--surface2); border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; cursor: pointer; height: 66px; flex: 0 0 285px; transition: border-color .15s, background .15s; }
  .trace-card:hover, .trace-card.active { border-color: var(--accent); background: rgba(88,166,255,.07); }
  .trace-title-row { display: flex; align-items: center; gap: 5px; min-width: 0; margin-bottom: 5px; }
  .trace-title { font-size: .74rem; font-weight: 650; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 78px; }
  .trace-chain { font-size: .69rem; color: var(--muted); line-height: 1.25; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .trace-deps { display: flex; align-items: center; gap: 3px; flex-shrink: 0; }
  .trace-deps span { font-size: .53rem; color: var(--muted); border: 1px solid var(--border); border-radius: 999px; padding: 0 4px; max-width: 62px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .trace-status { width: 9px; height: 9px; border-radius: 999px; flex: 0 0 9px; box-shadow: 0 0 0 2px rgba(255,255,255,.04); }
  .trace-status.validated { background: var(--accent2); }
  .trace-status.partial { background: var(--c-user-input); }

  /* ── Filters ── */
  #filters { display: flex; align-items: center; gap: 10px; padding: 8px 16px; background: var(--surface); border-bottom: 1px solid var(--border); flex-shrink: 0; flex-wrap: wrap; }
  #filters select, #filters input[type=text] { background: var(--surface2); border: 1px solid var(--border); color: var(--text); border-radius: 6px; padding: 5px 10px; font-size: .8rem; outline: none; }
  #filters select:focus, #filters input:focus { border-color: var(--accent); }
  #filters input[type=text] { flex: 1; min-width: 140px; max-width: 260px; }
  #filters label.txt { font-size: .75rem; color: var(--muted); white-space: nowrap; }
  #reset-btn, #fit-connected-btn { background: transparent; border: 1px solid var(--border); color: var(--muted); border-radius: 6px; padding: 5px 12px; font-size: .75rem; cursor: pointer; transition: border-color .15s; }
  #reset-btn:hover, #fit-connected-btn:hover { border-color: var(--accent); color: var(--text); }
  /* isolated toggle */
  .toggle-wrap { display: flex; align-items: center; gap: 6px; margin-left: auto; cursor: pointer; user-select: none; }
  .toggle-wrap input[type=checkbox] { accent-color: var(--accent); width: 14px; height: 14px; cursor: pointer; }
  .toggle-wrap span { font-size: .75rem; color: var(--muted); white-space: nowrap; }
  .toggle-wrap:hover span { color: var(--text); }

  /* ── Graph + panel ── */
  #workspace { display: flex; flex: 1; min-height: 0; }
  #cy-container { flex: 1; min-width: 0; position: relative; }
  #cy { width: 100%; height: 100%; }
  #empty-msg { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; color: var(--muted); font-size: .9rem; pointer-events: none; flex-direction: column; gap: 8px; }

  /* ── Side panel ── */
  #panel { width: var(--panel-w); background: var(--surface); border-left: 1px solid var(--border); display: flex; flex-direction: column; overflow: hidden; }
  #panel-inner { padding: 16px; overflow-y: auto; flex: 1; display: none; }
  #panel-inner.visible { display: block; }
  #panel-placeholder { padding: 24px 16px; color: var(--muted); font-size: .8rem; line-height: 1.6; display: flex; flex-direction: column; gap: 8px; }
  .panel-section { margin-bottom: 16px; }
  .panel-section h3 { font-size: .65rem; color: var(--muted); text-transform: uppercase; letter-spacing: .08em; margin-bottom: 8px; }
  .panel-title { font-size: 1rem; font-weight: 700; margin-bottom: 4px; word-break: break-word; }
  .panel-badge { display: inline-block; padding: 2px 8px; border-radius: 12px; font-size: .7rem; font-weight: 600; margin-bottom: 10px; }
  .panel-desc { font-size: .8rem; color: var(--muted); line-height: 1.5; }
  .edge-list { display: flex; flex-direction: column; gap: 6px; }
  .edge-item { background: var(--surface2); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; font-size: .75rem; line-height: 1.4; }
  .edge-item .et { font-weight: 600; }
  .field-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
  .field-tag { background: var(--surface2); border: 1px solid var(--border); border-radius: 4px; padding: 3px 7px; font-size: .72rem; color: var(--muted); word-break: break-all; }
  .conf-bar-wrap { height: 4px; background: var(--surface2); border-radius: 2px; overflow: hidden; margin-top: 4px; }
  .conf-bar { height: 100%; background: var(--accent2); border-radius: 2px; }
  .kv { display: flex; gap: 6px; font-size: .78rem; margin-bottom: 6px; }
  .kv .k { color: var(--muted); min-width: 80px; }
  .kv .v { color: var(--text); font-weight: 500; word-break: break-word; }

  /* ── Legend ── */
  #legend { padding: 10px 16px; background: var(--surface); border-top: 1px solid var(--border); display: flex; gap: 14px; flex-wrap: wrap; flex-shrink: 0; }
  .legend-item { display: flex; align-items: center; gap: 6px; font-size: .7rem; color: var(--muted); }
  .legend-line { width: 24px; height: 2px; flex-shrink: 0; border-radius: 1px; }

  /* ── Scrollbar ── */
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: var(--border); border-radius: 3px; }
</style>
</head>
<body>
<div id="app">
  <header id="header">
    <div class="logo">⛓</div>
    <div>
      <h1>Agent Dependency Atlas</h1>
      <p>Typed routing prerequisites across Composio Google Super&thinsp;+&thinsp;GitHub tools</p>
    </div>
  </header>

  <div id="main">
    <!-- Summary cards -->
    <div id="summary">
      <div class="stat-card">
        <div class="val" id="s-tools">—</div>
        <div class="lbl">Total Tools</div>
      </div>
      <div class="stat-card">
        <div class="val" id="s-edges">—</div>
        <div class="lbl">Edges</div>
      </div>
      <div class="stat-card c-connected">
        <div class="val" id="s-connected">—</div>
        <div class="lbl">Connected tools shown</div>
      </div>
      <div class="stat-card c-isolated">
        <div class="val" id="s-isolated">—</div>
        <div class="lbl">Isolated tools hidden</div>
      </div>
      <div class="stat-card c-id">
        <div class="val" id="s-id">—</div>
        <div class="lbl">ID Chains</div>
      </div>
      <div class="stat-card c-res">
        <div class="val" id="s-res">—</div>
        <div class="lbl">Resolution Lookups</div>
      </div>
      <div class="stat-card c-user">
        <div class="val" id="s-user">—</div>
        <div class="lbl">User Input Required</div>
      </div>
    </div>

    <div class="graph-note">
      Edges represent high-confidence agent-routing prerequisites, not generic schema matches. Isolated tools are preserved but hidden by default.
    </div>

    <!-- Guided routes -->
    <div id="routes">
      <span class="routes-label">Guided Routes</span>
      <span class="route-pill" data-route="find-contact">Find contact → Send email</span>
      <span class="route-pill" data-route="gmail-thread">List Gmail threads → Reply to thread</span>
      <span class="route-pill" data-route="drive-share">Search Drive file → Share file</span>
      <span class="route-pill" data-route="github-issue">List GitHub issues → Comment / label issue</span>
    </div>

    <section id="trace-evidence">
      <div class="trace-head">
        <h2>Trace Evidence</h2>
        <p>Real tasks validate agent routes; reused edges render thicker.</p>
      </div>
      <div class="trace-grid">
        <div class="trace-card" data-trace="reply-sarah" title="Fetch emails → resolve sender/thread → reply with user message">
          <div class="trace-title-row">
            <div class="trace-title">Reply to the latest email from Sarah</div>
            <div class="trace-deps"><span title="RESOLUTION_LOOKUP">RES</span><span title="ID_CHAIN">ID</span><span title="USER_INPUT_REQUIRED">USER</span></div>
            <span class="trace-status partial" id="trace-status-reply-sarah" title="partially validated / requires runtime trace"></span>
          </div>
          <div class="trace-chain">Fetch emails → resolve sender/thread → reply with user message</div>
        </div>
        <div class="trace-card" data-trace="email-alex" title="Resolve Alex → send email → include note content">
          <div class="trace-title-row">
            <div class="trace-title">Email Alex the meeting notes</div>
            <div class="trace-deps"><span title="RESOLUTION_LOOKUP">RES</span><span title="USER_INPUT_REQUIRED">USER</span></div>
            <span class="trace-status partial" id="trace-status-email-alex" title="partially validated / requires runtime trace"></span>
          </div>
          <div class="trace-chain">Resolve Alex → send email → include note content</div>
        </div>
        <div class="trace-card" data-trace="share-drive" title="Resolve recipient → find Drive permission target → share file">
          <div class="trace-title-row">
            <div class="trace-title">Share a Drive file with someone</div>
            <div class="trace-deps"><span title="RESOLUTION_LOOKUP">RES</span><span title="ID_CHAIN">ID</span><span title="AUTH_PREREQ">AUTH</span></div>
            <span class="trace-status partial" id="trace-status-share-drive" title="partially validated / requires runtime trace"></span>
          </div>
          <div class="trace-chain">Resolve recipient → find Drive permission target → share file</div>
        </div>
        <div class="trace-card" data-trace="comment-issue" title="Find issue → add issue comment → user body">
          <div class="trace-title-row">
            <div class="trace-title">Comment on an open GitHub issue</div>
            <div class="trace-deps"><span title="ID_CHAIN">ID</span><span title="RESOURCE_CONTEXT">CTX</span><span title="USER_INPUT_REQUIRED">USER</span></div>
            <span class="trace-status partial" id="trace-status-comment-issue" title="partially validated / requires runtime trace"></span>
          </div>
          <div class="trace-chain">Find issue → add issue comment → user body</div>
        </div>
        <div class="trace-card" data-trace="label-issue" title="Get issue → carry issue number/context → add labels">
          <div class="trace-title-row">
            <div class="trace-title">Label a GitHub issue</div>
            <div class="trace-deps"><span title="ID_CHAIN">ID</span><span title="RESOURCE_CONTEXT">CTX</span></div>
            <span class="trace-status partial" id="trace-status-label-issue" title="partially validated / requires runtime trace"></span>
          </div>
          <div class="trace-chain">Get issue → carry issue number/context → add labels</div>
        </div>
        <div class="trace-card" data-trace="review-pr" title="Get commit/PR context → create review comment → user body">
          <div class="trace-title-row">
            <div class="trace-title">Review/comment on a pull request</div>
            <div class="trace-deps"><span title="ID_CHAIN">ID</span><span title="SEARCH_THEN_ACT">SEARCH</span><span title="USER_INPUT_REQUIRED">USER</span></div>
            <span class="trace-status partial" id="trace-status-review-pr" title="partially validated / requires runtime trace"></span>
          </div>
          <div class="trace-chain">Get commit/PR context → create review comment → user body</div>
        </div>
      </div>
    </section>

    <!-- Filters -->
    <div id="filters">
      <label class="txt">Edge type</label>
      <select id="filter-edge">
        <option value="">All edge types</option>
        <option value="ID_CHAIN">ID Chain</option>
        <option value="RESOLUTION_LOOKUP">Resolution Lookup</option>
        <option value="AUTH_PREREQ">Auth Prereq</option>
        <option value="RESOURCE_CONTEXT">Resource Context</option>
        <option value="SEARCH_THEN_ACT">Search Then Act</option>
        <option value="USER_INPUT_REQUIRED">User Input Required</option>
      </select>
      <label class="txt">Toolkit</label>
      <select id="filter-toolkit">
        <option value="">All toolkits</option>
      </select>
      <input id="search-box" type="text" placeholder="Search tool name…" />
      <button id="fit-connected-btn">Fit connected graph</button>
      <button id="reset-btn">Reset</button>
      <label class="toggle-wrap" title="Isolated tools have no dependency edges">
        <input type="checkbox" id="show-isolated" />
        <span>Show isolated tools</span>
      </label>
    </div>

    <!-- Workspace -->
    <div id="workspace">
      <div id="cy-container">
        <div id="cy"></div>
        <div id="empty-msg">
          <span>No nodes match your filters.</span>
          <span style="font-size:.78rem">Try removing a filter or enabling "Show isolated tools".</span>
        </div>
      </div>

      <aside id="panel">
        <div id="panel-placeholder">
          <strong style="color:var(--text)">Click a node or edge</strong>
          to explore dependencies, inputs, outputs, and reasoning.
          <hr style="border-color:var(--border);margin:8px 0"/>
          <span>Isolated tools are preserved but hidden by default because the graph only connects high-confidence agent-routing dependencies.</span>
        </div>
        <div id="panel-inner"></div>
      </aside>
    </div>

    <!-- Legend -->
    <footer id="legend">
      <div class="legend-item"><div class="legend-line" style="background:var(--c-id-chain)"></div> ID Chain</div>
      <div class="legend-item"><div class="legend-line" style="background:none;border-top:2px dashed var(--c-resolution)"></div> Resolution Lookup</div>
      <div class="legend-item"><div class="legend-line" style="background:var(--c-auth)"></div> Auth Prereq</div>
      <div class="legend-item"><div class="legend-line" style="background:var(--c-resource)"></div> Resource Context</div>
      <div class="legend-item"><div class="legend-line" style="background:none;border-top:2px dotted var(--c-search-act)"></div> Search Then Act</div>
      <div class="legend-item"><div class="legend-line" style="background:none;border-top:2px dashed var(--c-user-input)"></div> User Input Required</div>
    </footer>
  </div>
</div>

<script>
const GRAPH = ${graphDataJson};
const STATS = ${statsJson};
const TOTAL_TOOLS = ${graph.nodes.length};
const ISOLATED_COUNT = ${isolatedCount};
const CONNECTED_COUNT = ${connectedCount};

// ── Edge type styling ──────────────────────────────────────────────────────
const EDGE_STYLE = {
  ID_CHAIN:            { color: '#f78166', lineStyle: 'solid',  width: 2.5 },
  RESOLUTION_LOOKUP:   { color: '#d2a8ff', lineStyle: 'dashed', width: 2   },
  AUTH_PREREQ:         { color: '#ffa657', lineStyle: 'solid',  width: 2   },
  RESOURCE_CONTEXT:    { color: '#79c0ff', lineStyle: 'solid',  width: 1.5 },
  SEARCH_THEN_ACT:     { color: '#56d364', lineStyle: 'dotted', width: 2   },
  USER_INPUT_REQUIRED: { color: '#e3b341', lineStyle: 'dashed', width: 1.5 },
};

const TOOLKIT_COLORS = {};
const PALETTE = ['#58a6ff','#3fb950','#d2a8ff','#ffa657','#79c0ff','#f78166','#e3b341','#56d364'];
let _ti = 0;
function toolkitColor(tk) {
  if (!TOOLKIT_COLORS[tk]) TOOLKIT_COLORS[tk] = PALETTE[_ti++ % PALETTE.length];
  return TOOLKIT_COLORS[tk];
}

// ── Precompute connected node set ──────────────────────────────────────────
const CONNECTED_IDS = new Set();
GRAPH.edges.forEach(e => { CONNECTED_IDS.add(e.source); CONNECTED_IDS.add(e.target); });

// ── Populate stats ─────────────────────────────────────────────────────────
document.getElementById('s-tools').textContent = STATS.tool_count ?? TOTAL_TOOLS;
document.getElementById('s-edges').textContent = STATS.edge_count ?? GRAPH.edges.length;
document.getElementById('s-isolated').textContent = ISOLATED_COUNT;
const byt = STATS.by_edge_type ?? {};
document.getElementById('s-id').textContent   = byt.ID_CHAIN ?? 0;
document.getElementById('s-res').textContent  = byt.RESOLUTION_LOOKUP ?? 0;
document.getElementById('s-user').textContent = byt.USER_INPUT_REQUIRED ?? 0;

function updateConnectedStat(visibleConnected) {
  document.getElementById('s-connected').textContent = visibleConnected + ' / ' + TOTAL_TOOLS;
}
updateConnectedStat(CONNECTED_COUNT);

// ── Populate toolkit filter ────────────────────────────────────────────────
const toolkits = [...new Set(GRAPH.nodes.map(n => n.toolkit).filter(Boolean))].sort();
const tkSel = document.getElementById('filter-toolkit');
toolkits.forEach(tk => {
  const o = document.createElement('option'); o.value = tk; o.textContent = tk; tkSel.appendChild(o);
});

// ── Trace evidence routing ────────────────────────────────────────────────
const TRACE_EXAMPLES = {
  'reply-sarah': {
    search: 'email',
    nodes: ['GOOGLESUPER_FETCH_EMAILS', 'GOOGLESUPER_REPLY_TO_THREAD'],
    requiresRuntime: true,
    segments: [
      { source: ['GOOGLESUPER_FETCH_EMAILS', 'GOOGLESUPER_LIST_MESSAGES'], target: ['GOOGLESUPER_REPLY_TO_THREAD'], types: ['ID_CHAIN', 'SEARCH_THEN_ACT'] },
      { source: ['USER_INPUT'], target: ['GOOGLESUPER_REPLY_TO_THREAD'], types: ['USER_INPUT_REQUIRED'] },
    ],
  },
  'email-alex': {
    search: 'email',
    nodes: ['CONTACT_RESOLUTION', 'GOOGLESUPER_SEND_EMAIL'],
    requiresRuntime: true,
    segments: [
      { source: ['CONTACT_RESOLUTION'], target: ['GOOGLESUPER_SEND_EMAIL'], types: ['RESOLUTION_LOOKUP'] },
      { source: ['USER_INPUT'], target: ['GOOGLESUPER_SEND_EMAIL'], types: ['USER_INPUT_REQUIRED'] },
    ],
  },
  'share-drive': {
    search: 'drive',
    nodes: ['CONTACT_RESOLUTION', 'GOOGLESUPER_GET_PERMISSION_ID_FOR_EMAIL', 'GOOGLESUPER_ADD_FILE_SHARING_PREFERENCE'],
    requiresRuntime: true,
    segments: [
      { source: ['CONTACT_RESOLUTION'], target: ['GOOGLESUPER_GET_PERMISSION_ID_FOR_EMAIL'], types: ['RESOLUTION_LOOKUP'] },
      { source: ['AUTH'], target: ['GOOGLESUPER_ADD_FILE_SHARING_PREFERENCE'], types: ['AUTH_PREREQ'] },
    ],
  },
  'comment-issue': {
    search: 'issue',
    nodes: ['GITHUB_GET_AN_ISSUE', 'GITHUB_CREATE_AN_ISSUE_COMMENT'],
    requiresRuntime: true,
    segments: [
      { source: ['GITHUB_GET_AN_ISSUE'], target: ['GITHUB_CREATE_AN_ISSUE_COMMENT'], types: ['ID_CHAIN'] },
      { source: ['USER_INPUT'], target: ['GITHUB_CREATE_AN_ISSUE_COMMENT'], types: ['USER_INPUT_REQUIRED'] },
    ],
  },
  'label-issue': {
    search: 'issue',
    nodes: ['GITHUB_GET_AN_ISSUE', 'GITHUB_ADD_LABELS_TO_AN_ISSUE'],
    requiresRuntime: false,
    segments: [
      { source: ['GITHUB_GET_AN_ISSUE'], target: ['GITHUB_ADD_LABELS_TO_AN_ISSUE'], types: ['ID_CHAIN'] },
      { source: ['GITHUB_AUTH_USER_DOCKER_CONFLICT_PACKAGES_LIST'], target: ['GITHUB_ADD_LABELS_TO_AN_ISSUE'], types: ['RESOURCE_CONTEXT'] },
    ],
  },
  'review-pr': {
    search: 'pull',
    nodes: ['GITHUB_GET_A_COMMIT', 'GITHUB_CREATE_A_REVIEW_COMMENT_FOR_A_PULL_REQUEST'],
    requiresRuntime: false,
    segments: [
      { source: ['GITHUB_GET_A_COMMIT'], target: ['GITHUB_CREATE_A_REVIEW_COMMENT_FOR_A_PULL_REQUEST'], types: ['ID_CHAIN'] },
      { source: ['GITHUB_GET_A_COMMIT'], target: ['GITHUB_CREATE_A_REVIEW_COMMENT_FOR_A_PULL_REQUEST'], types: ['SEARCH_THEN_ACT'] },
      { source: ['USER_INPUT'], target: ['GITHUB_CREATE_A_REVIEW_COMMENT_FOR_A_PULL_REQUEST'], types: ['USER_INPUT_REQUIRED'] },
    ],
  },
};

function graphEdgeId(edge) {
  return edge.source + '__' + edge.target + '__' + (edge.via_field ?? '');
}

function findSegmentEdge(segment) {
  return GRAPH.edges.find(e =>
    segment.source.includes(e.source) &&
    segment.target.includes(e.target) &&
    segment.types.includes(e.edge_type)
  );
}

function traceMatch(trace) {
  const edges = [];
  const nodes = new Set(trace.nodes ?? []);
  let matchedSegments = 0;
  for (const segment of trace.segments) {
    const edge = findSegmentEdge(segment);
    if (!edge) continue;
    matchedSegments += 1;
    edges.push(edge);
    nodes.add(edge.source);
    nodes.add(edge.target);
  }
  const validated = !trace.requiresRuntime && matchedSegments === trace.segments.length;
  return { edges, nodes: [...nodes], validated };
}

const TRACE_EDGE_FREQUENCY = new Map();
for (const trace of Object.values(TRACE_EXAMPLES)) {
  for (const edge of traceMatch(trace).edges) {
    const id = graphEdgeId(edge);
    TRACE_EDGE_FREQUENCY.set(id, (TRACE_EDGE_FREQUENCY.get(id) ?? 0) + 1);
  }
}

function traceFrequency(edge) {
  return TRACE_EDGE_FREQUENCY.get(graphEdgeId(edge)) ?? 0;
}

// ── Build Cytoscape elements ───────────────────────────────────────────────
// showIsolated: if false, only include nodes that appear in at least one edge
function buildElements(edgeTypeFilter, toolkitFilter, searchFilter, showIsolated) {
  const search = searchFilter.trim().toLowerCase();

  const filteredEdges = GRAPH.edges.filter(e => {
    if (edgeTypeFilter && e.edge_type !== edgeTypeFilter) return false;
    const src = GRAPH.nodes.find(n => n.id === e.source);
    const tgt = GRAPH.nodes.find(n => n.id === e.target);
    if (toolkitFilter && src?.toolkit !== toolkitFilter && tgt?.toolkit !== toolkitFilter) return false;
    if (search && !src?.label?.toLowerCase().includes(search) && !tgt?.label?.toLowerCase().includes(search)) return false;
    return true;
  });

  // Nodes touched by the filtered edges
  const edgeNodeIds = new Set();
  filteredEdges.forEach(e => { edgeNodeIds.add(e.source); edgeNodeIds.add(e.target); });

  const nodeEls = GRAPH.nodes
    .filter(n => {
      // Always apply text/toolkit filter when set
      if (toolkitFilter && n.toolkit !== toolkitFilter) return false;
      if (search && !n.label?.toLowerCase().includes(search) && !edgeNodeIds.has(n.id)) return false;
      // Isolated gate
      if (!showIsolated && !CONNECTED_IDS.has(n.id)) return false;
      // Edge filter: when an edge filter is active only show nodes touched by those edges
      if (edgeTypeFilter && !edgeNodeIds.has(n.id)) return false;
      return true;
    })
    .map(n => ({
      data: {
        id: n.id, label: n.label ?? n.id,
        toolkit: n.toolkit, type: n.type,
        description: n.description,
        inputs: n.inputs, outputs: n.outputs,
        color: toolkitColor(n.toolkit ?? ''),
        isolated: !CONNECTED_IDS.has(n.id),
      }
    }));

  const nodeSet = new Set(nodeEls.map(n => n.data.id));
  const edgeEls = filteredEdges
    .filter(e => nodeSet.has(e.source) && nodeSet.has(e.target))
    .map(e => {
      const s = EDGE_STYLE[e.edge_type] ?? { color: '#8b949e', lineStyle: 'solid', width: 1.5 };
      const frequency = traceFrequency(e);
      const rankedWidth = s.width + Math.min(frequency, 5) * 1.2;
      return {
        data: {
          id: e.source + '__' + e.target + '__' + (e.via_field ?? ''),
          source: e.source, target: e.target,
          via_field: e.via_field, edge_type: e.edge_type,
          confidence: e.confidence, reasoning: e.reasoning,
          color: s.color, lineStyle: s.lineStyle, width: rankedWidth,
          trace_frequency: frequency,
        }
      };
    });

  return [...nodeEls, ...edgeEls];
}

// ── Layout helper ──────────────────────────────────────────────────────────
function runLayout(cy) {
  cy.layout({
    name: 'cose',
    animate: false,
    nodeRepulsion: 18000,
    idealEdgeLength: 130,
    edgeElasticity: 200,
    gravity: 0.2,
    numIter: 2000,
    fit: true, padding: 40,
    randomize: true,
    componentSpacing: 80,
  }).run();
}

// ── Init Cytoscape ─────────────────────────────────────────────────────────
const cy = cytoscape({
  container: document.getElementById('cy'),
  elements: buildElements('', '', '', false),
  style: [
    {
      selector: 'node',
      style: {
        'background-color': 'data(color)',
        'border-width': 2,
        'border-color': 'data(color)',
        'border-opacity': .55,
        label: 'data(label)',
        'font-size': 9,
        color: '#e6edf3',
        'text-valign': 'bottom',
        'text-margin-y': 4,
        'text-wrap': 'ellipsis',
        'text-max-width': 88,
        width: 26, height: 26,
        'overlay-opacity': 0,
      }
    },
    {
      selector: 'node[?isolated]',
      style: {
        'background-color': '#30363d',
        'border-color': '#444c56',
        'border-opacity': .5,
        color: '#8b949e',
        width: 18, height: 18,
      }
    },
    {
      selector: 'node:selected',
      style: { 'border-width': 3, 'border-color': '#fff', 'border-opacity': 1 }
    },
    {
      selector: 'edge',
      style: {
        width: 'data(width)',
        'line-color': 'data(color)',
        'line-style': 'data(lineStyle)',
        'target-arrow-color': 'data(color)',
        'target-arrow-shape': 'triangle',
        'arrow-scale': .75,
        'curve-style': 'bezier',
        opacity: .72,
        'overlay-opacity': 0,
      }
    },
    {
      selector: 'edge:selected',
      style: { opacity: 1, width: 3.5, 'overlay-opacity': 0 }
    },
    {
      selector: 'node.trace-focus',
      style: { 'border-width': 5, 'border-color': '#ffffff', 'border-opacity': 1, 'z-index': 999 }
    },
    {
      selector: 'edge.trace-focus',
      style: { opacity: 1, width: 5, 'z-index': 999 }
    },
    {
      selector: '.dimmed',
      style: { opacity: .1 }
    }
  ],
});

function fitConnectedGraph(scale = 1) {
  const connectedNodes = cy.nodes().filter(n => !n.data('isolated'));
  const target = connectedNodes.length ? connectedNodes : cy.nodes();
  if (!target.length) return;
  cy.fit(target, 34);
  if (scale !== 1) {
    const nextZoom = Math.min(cy.maxZoom(), cy.zoom() * scale);
    cy.zoom({
      level: nextZoom,
      renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
    });
  }
}

runLayout(cy);
fitConnectedGraph(1.2);

// ── Helpers ────────────────────────────────────────────────────────────────
function edgeBadgeStyle(et) {
  const s = EDGE_STYLE[et] ?? { color: '#8b949e' };
  return \`background:\${s.color}22;border:1px solid \${s.color};color:\${s.color}\`;
}

function fieldList(obj) {
  if (!obj || typeof obj !== 'object') return '';
  const keys = Object.keys(obj);
  if (!keys.length) return '<span style="color:var(--muted);font-size:.75rem">none</span>';
  return \`<div class="field-grid">\${keys.map(k => \`<div class="field-tag">\${k}</div>\`).join('')}</div>\`;
}

function edgeListHTML(edges, dir) {
  if (!edges.length) return '<span style="color:var(--muted);font-size:.75rem">none</span>';
  return edges.map(e => {
    const other = dir === 'out' ? e.data('target') : e.data('source');
    const otherNode = cy.getElementById(other);
    const label = otherNode.data('label') ?? other;
    const et = e.data('edge_type');
    const s = EDGE_STYLE[et] ?? { color: '#8b949e' };
    return \`<div class="edge-item">
      <span class="et" style="color:\${s.color}">\${et}</span>
      <span style="color:var(--muted)"> via </span><code style="font-size:.72rem">\${e.data('via_field') ?? '—'}</code>
      <br/><span style="color:var(--muted)">\${dir==='out'?'→':'←'} </span>\${label}
    </div>\`;
  }).join('');
}

// ── Panel render ───────────────────────────────────────────────────────────
function showNodePanel(node) {
  const d = node.data();
  const inEdges  = node.connectedEdges().filter(e => e.target().id() === node.id());
  const outEdges = node.connectedEdges().filter(e => e.source().id() === node.id());
  document.getElementById('panel-placeholder').style.display = 'none';
  const pi = document.getElementById('panel-inner');
  pi.classList.add('visible');
  pi.innerHTML = \`
    <div class="panel-section">
      <div class="panel-title">\${d.label}</div>
      <span class="panel-badge" style="\${edgeBadgeStyle(d.toolkit ?? '')}">\${d.toolkit ?? ''}</span>
      \${d.isolated ? '<span style="font-size:.7rem;color:var(--muted);display:block;margin-bottom:6px">No dependency edges — isolated tool</span>' : ''}
      <p class="panel-desc">\${d.description ?? '—'}</p>
    </div>
    <div class="panel-section">
      <h3>Inputs</h3>
      \${fieldList(d.inputs)}
    </div>
    <div class="panel-section">
      <h3>Outputs</h3>
      \${fieldList(d.outputs)}
    </div>
    <div class="panel-section">
      <h3>Outgoing edges (\${outEdges.length})</h3>
      <div class="edge-list">\${edgeListHTML([...outEdges], 'out')}</div>
    </div>
    <div class="panel-section">
      <h3>Incoming edges (\${inEdges.length})</h3>
      <div class="edge-list">\${edgeListHTML([...inEdges], 'in')}</div>
    </div>
  \`;
}

function showEdgePanel(edge) {
  const d = edge.data();
  const srcNode = cy.getElementById(d.source);
  const tgtNode = cy.getElementById(d.target);
  const s = EDGE_STYLE[d.edge_type] ?? { color: '#8b949e' };
  const conf = typeof d.confidence === 'number' ? Math.round(d.confidence * 100) : null;
  document.getElementById('panel-placeholder').style.display = 'none';
  const pi = document.getElementById('panel-inner');
  pi.classList.add('visible');
  pi.innerHTML = \`
    <div class="panel-section">
      <span class="panel-badge" style="\${edgeBadgeStyle(d.edge_type)}">\${d.edge_type}</span>
      <div class="kv"><span class="k">From</span><span class="v">\${srcNode.data('label') ?? d.source}</span></div>
      <div class="kv"><span class="k">To</span><span class="v">\${tgtNode.data('label') ?? d.target}</span></div>
      <div class="kv"><span class="k">Via field</span><span class="v"><code>\${d.via_field ?? '—'}</code></span></div>
      <div class="kv"><span class="k">Trace frequency</span><span class="v">\${d.trace_frequency ?? 0} realistic prompt route\${(d.trace_frequency ?? 0) === 1 ? '' : 's'}</span></div>
    </div>
    \${conf !== null ? \`
    <div class="panel-section">
      <h3>Confidence — \${conf}%</h3>
      <div class="conf-bar-wrap"><div class="conf-bar" style="width:\${conf}%;background:\${s.color}"></div></div>
    </div>\` : ''}
    <div class="panel-section">
      <h3>Reasoning</h3>
      <p class="panel-desc">\${d.reasoning ?? '—'}</p>
    </div>
  \`;
}

function clearPanel() {
  document.getElementById('panel-placeholder').style.display = '';
  const pi = document.getElementById('panel-inner');
  pi.classList.remove('visible');
  pi.innerHTML = '';
}

// ── Events ─────────────────────────────────────────────────────────────────
cy.on('tap', 'node', e => showNodePanel(e.target));
cy.on('tap', 'edge', e => showEdgePanel(e.target));
cy.on('tap', function(e) { if (e.target === cy) clearPanel(); });

cy.on('mouseover', 'node', function(e) {
  const node = e.target;
  cy.elements().addClass('dimmed');
  node.removeClass('dimmed');
  node.connectedEdges().removeClass('dimmed');
  node.connectedEdges().connectedNodes().removeClass('dimmed');
});
cy.on('mouseout', 'node', () => cy.elements().removeClass('dimmed'));

cy.on('mouseover', 'edge', function(e) {
  const edge = e.target;
  cy.elements().addClass('dimmed');
  edge.removeClass('dimmed');
  edge.connectedNodes().removeClass('dimmed');
});
cy.on('mouseout', 'edge', () => cy.elements().removeClass('dimmed'));

// ── Filters ────────────────────────────────────────────────────────────────
function applyFilters(relayout) {
  const et  = document.getElementById('filter-edge').value;
  const tk  = document.getElementById('filter-toolkit').value;
  const q   = document.getElementById('search-box').value;
  const iso = document.getElementById('show-isolated').checked;
  const els = buildElements(et, tk, q, iso);
  cy.elements().remove();
  cy.add(els);

  // Update connected stat
  const visibleConnected = cy.nodes().filter(n => !n.data('isolated')).length;
  updateConnectedStat(visibleConnected);
  document.getElementById('s-isolated').textContent = iso ? 0 : ISOLATED_COUNT;

  const empty = cy.nodes().length === 0;
  document.getElementById('empty-msg').style.display = empty ? 'flex' : 'none';
  if (!empty && relayout !== false) {
    runLayout(cy);
  }
  clearPanel();
}

document.getElementById('filter-edge').addEventListener('change', applyFilters);
document.getElementById('filter-toolkit').addEventListener('change', applyFilters);
document.getElementById('search-box').addEventListener('input', applyFilters);
document.getElementById('show-isolated').addEventListener('change', applyFilters);
document.getElementById('fit-connected-btn').addEventListener('click', () => fitConnectedGraph(1.18));
document.getElementById('reset-btn').addEventListener('click', () => {
  document.getElementById('filter-edge').value = '';
  document.getElementById('filter-toolkit').value = '';
  document.getElementById('search-box').value = '';
  document.getElementById('show-isolated').checked = false;
  document.querySelectorAll('.route-pill').forEach(p => p.classList.remove('active'));
  applyFilters();
});

// ── Guided routes ──────────────────────────────────────────────────────────
const ROUTE_QUERIES = {
  'find-contact': { search: 'contact', edge: '', toolkit: '' },
  'gmail-thread': { search: 'gmail',   edge: 'ID_CHAIN',       toolkit: '' },
  'drive-share':  { search: 'drive',   edge: 'SEARCH_THEN_ACT', toolkit: '' },
  'github-issue': { search: 'issue',   edge: '',               toolkit: '' },
};

document.querySelectorAll('.route-pill').forEach(pill => {
  pill.addEventListener('click', () => {
    const r = ROUTE_QUERIES[pill.dataset.route] ?? {};
    document.getElementById('filter-edge').value    = r.edge    ?? '';
    document.getElementById('filter-toolkit').value = r.toolkit ?? '';
    document.getElementById('search-box').value     = r.search  ?? '';
    document.getElementById('show-isolated').checked = false;
    document.querySelectorAll('.route-pill').forEach(p => p.classList.remove('active'));
    pill.classList.add('active');
    applyFilters();
  });
});

function updateTraceStatuses() {
  for (const [id, trace] of Object.entries(TRACE_EXAMPLES)) {
    const match = traceMatch(trace);
    const status = document.getElementById('trace-status-' + id);
    if (!status) continue;
    status.classList.toggle('validated', match.validated);
    status.classList.toggle('partial', !match.validated);
    const statusText = match.validated
      ? 'validated by graph edges'
      : 'partially validated / requires runtime trace';
    status.title = statusText;
    status.setAttribute('aria-label', statusText);
    status.textContent = '';
  }
}

function clearTraceHighlight() {
  cy.elements().removeClass('trace-focus dimmed');
  document.querySelectorAll('.trace-card').forEach(card => card.classList.remove('active'));
}

function focusTrace(id) {
  const trace = TRACE_EXAMPLES[id];
  if (!trace) return;
  const match = traceMatch(trace);

  document.getElementById('filter-edge').value = '';
  document.getElementById('filter-toolkit').value = '';
  document.getElementById('search-box').value = match.validated ? '' : trace.search;
  document.getElementById('show-isolated').checked = !match.validated;
  applyFilters();

  clearTraceHighlight();
  const focusIds = new Set(match.nodes);
  for (const edge of match.edges) {
    focusIds.add(graphEdgeId(edge));
  }

  const focusElements = cy.elements().filter(ele => focusIds.has(ele.id()));
  if (focusElements.length) {
    cy.elements().addClass('dimmed');
    focusElements.removeClass('dimmed').addClass('trace-focus');
    focusElements.connectedNodes().removeClass('dimmed').addClass('trace-focus');
    cy.fit(focusElements.union(focusElements.connectedNodes()), 80);
  }

  document.querySelectorAll('.route-pill').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.trace-card').forEach(card => card.classList.toggle('active', card.dataset.trace === id));
}

document.querySelectorAll('.trace-card').forEach(card => {
  card.addEventListener('click', () => focusTrace(card.dataset.trace));
});
updateTraceStatuses();
</script>
</body>
</html>`;

const OUT_PATH = join(import.meta.dir, "..", "graph.html");
writeFileSync(OUT_PATH, html, "utf-8");
console.log(`✅  graph.html written (${(html.length / 1024).toFixed(1)} KB)`);
console.log(`   ${connectedCount} connected tools, ${isolatedCount} isolated tools hidden by default`);
