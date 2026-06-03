const events = [
  { id: "evt_root", parent: null, seq: 1, type: "identity", title: "Human Root", actor: "human:operator", target: "tree:authority", state: "valid", scope: "root", hash: "sha256:a01b...9f" },
  { id: "evt_delegate", parent: "evt_root", seq: 2, type: "delegation", title: "OpenClaw Grant", actor: "human:operator", target: "agent:openclaw", state: "valid", scope: "repo:read, tool:call", hash: "sha256:b32c...11" },
  { id: "evt_policy", parent: "evt_delegate", seq: 3, type: "policy", title: "Policy Context", actor: "agent:openclaw", target: "policy:default", state: "valid", scope: "advisory", hash: "sha256:c43d...22" },
  { id: "evt_agent_a", parent: "evt_policy", seq: 4, type: "delegation", title: "Review Fork", actor: "agent:openclaw", target: "agent:reviewer", state: "valid", scope: "repo:read", hash: "sha256:aa4e...33" },
  { id: "evt_agent_b", parent: "evt_policy", seq: 5, type: "delegation", title: "Build Fork", actor: "agent:openclaw", target: "agent:builder", state: "valid", scope: "repo:write:gated", hash: "sha256:bb5f...44" },
  { id: "evt_tool_call", parent: "evt_agent_a", seq: 6, type: "tool_call", title: "Tool Call", actor: "agent:reviewer", target: "tool:search", state: "valid", scope: "repo:read", hash: "sha256:d54e...55" },
  { id: "evt_tool_result", parent: "evt_tool_call", seq: 7, type: "tool_result", title: "Tool Result", actor: "tool:search", target: "agent:reviewer", state: "valid", scope: "result:digest", hash: "sha256:e65f...66" },
  { id: "evt_write", parent: "evt_agent_b", seq: 8, type: "tool_call", title: "Write Draft", actor: "agent:builder", target: "tool:edit", state: "gate", scope: "repo:write:pending", hash: "sha256:ab81...77" },
  { id: "evt_gate", parent: "evt_tool_result", seq: 9, type: "human_gate", title: "Merge Gate", actor: "human:operator", target: "branches:review+build", state: "gate", scope: "merge:approve", hash: "sha256:f76a...88" },
  { id: "evt_scanner", parent: "evt_gate", seq: 10, type: "scanner", title: "Scanner Gate", actor: "tool:scanner", target: "artifact:package", state: "scanner", scope: "public-release", hash: "sha256:bc92...99" },
  { id: "evt_bundle", parent: "evt_scanner", seq: 11, type: "bundle", title: "Bundle Verify", actor: "tool:bundle", target: "file:team.authority", state: "valid", scope: "install:preview", hash: "sha256:cda3...10" },
  { id: "evt_revoke", parent: "evt_agent_b", seq: 12, type: "revocation", title: "Blocked Sibling", actor: "human:operator", target: "agent:stale-worker", state: "blocked", scope: "revoke:subtree", hash: "sha256:deb4...11" }
];

const config = window.AGENT_AUTHORITY_CONFIG || { apiUrl: "https://afaprotocol.onrender.com" };

const agents = [
  { name: "Authority Engine", files: "api/authority", role: "delegations, policy decisions, proof anchors" },
  { name: "Authority Ledger", files: "packages/ledger", role: "append-only events, Merkle bubble-up, checkpoints" },
  { name: "OpenClaw Adapter", files: "packages/openclaw", role: "skill merge, inbound grants, wrapped tool calls" },
  { name: "Authority Scanner", files: "packages/scanner", role: "public-release findings, hook gates, replacements" },
  { name: "Authority Container", files: "packages/container", role: ".authority parsing, seal verification, rollback" },
  { name: "Authority CLI", files: "packages/cli", role: "aa command tree and local-first workflow" }
];

const hooks = [
  { name: "UserPromptSubmit", event: "prompt_envelope", detail: "hash prompt, record sequence, keep raw text out" },
  { name: "PreToolUse", event: "tool_call", detail: "check scope before tool execution" },
  { name: "PostToolUse", event: "tool_result", detail: "pair result digest with call event" },
  { name: "SubagentStart", event: "delegation", detail: "create child authority branch" },
  { name: "SubagentStop", event: "agent_closure", detail: "close or return the branch" },
  { name: "Stop", event: "checkpoint", detail: "write final root hash" }
];

const bundleSections = [
  ["MANIFEST", "bundle id, version, signer, hashes"],
  ["POLICY", "tool scope, network scope, approval gates"],
  ["OPENCLAW_SKILL", "generated governance skill"],
  ["MCP_CONFIG", "registered authority tools"],
  ["CRL", "revoked bundle and key ids"],
  ["AUDIT_CHECKPOINT", "tree root import/export"],
  ["SCANNER_PROFILE", "public release scan settings"],
  ["SBOM", "package inventory"]
];

let selectedId = "evt_root";
let activeFilter = "all";

function byId(id) {
  return events.find((event) => event.id === id);
}

function childrenOf(parentId) {
  return events.filter((event) => event.parent === parentId);
}

function visibleEvents() {
  if (activeFilter === "all") return events;
  return events.filter((event) => event.type === activeFilter || event.id === "evt_root" || event.parent === "evt_root");
}

function renderMetrics() {
  document.getElementById("metricAuthority").textContent = events.filter((event) => event.state === "valid").length;
  document.getElementById("metricToolPairs").textContent = events.filter((event) => event.type === "tool_result").length;
  document.getElementById("metricGates").textContent = events.filter((event) => event.type === "human_gate").length;
  document.getElementById("metricRootHash").textContent = events[events.length - 1].hash.replace("sha256:", "sha:");
}

function renderConfig() {
  const apiBaseLabel = document.getElementById("apiBaseLabel");
  if (apiBaseLabel) apiBaseLabel.textContent = config.apiUrl;
}

function layoutTree() {
  const levels = new Map();
  const roots = events.filter((event) => !event.parent);
  const queue = roots.map((event) => ({ event, depth: 0 }));

  while (queue.length) {
    const item = queue.shift();
    if (!levels.has(item.depth)) levels.set(item.depth, []);
    levels.get(item.depth).push(item.event);
    for (const child of childrenOf(item.event.id)) queue.push({ event: child, depth: item.depth + 1 });
  }

  const positioned = new Map();
  for (const [depth, levelEvents] of levels.entries()) {
    const gap = 900 / (levelEvents.length + 1);
    levelEvents.forEach((event, index) => {
      positioned.set(event.id, { x: 40 + gap * (index + 1), y: 56 + depth * 74 });
    });
  }
  return positioned;
}

function renderTree() {
  const svg = document.getElementById("authorityTree");
  const positions = layoutTree();
  const visible = new Set(visibleEvents().map((event) => event.id));
  svg.innerHTML = "";

  for (const event of events) {
    if (!event.parent || !visible.has(event.id) || !visible.has(event.parent)) continue;
    const from = positions.get(event.parent);
    const to = positions.get(event.id);
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("class", "tree-link");
    path.setAttribute("d", `M ${from.x} ${from.y + 18} L ${to.x} ${to.y - 18}`);
    svg.appendChild(path);
  }

  for (const event of events) {
    if (!visible.has(event.id)) continue;
    const point = positions.get(event.id);
    const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
    group.setAttribute("class", `tree-node node-state-${event.state} ${event.id === selectedId ? "active" : ""}`);
    group.setAttribute("transform", `translate(${point.x - 78} ${point.y - 24})`);
    group.setAttribute("tabindex", "0");
    group.addEventListener("click", () => selectEvent(event.id));

    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.setAttribute("width", "156");
    rect.setAttribute("height", "48");
    group.appendChild(rect);

    const title = document.createElementNS("http://www.w3.org/2000/svg", "text");
    title.setAttribute("x", "10");
    title.setAttribute("y", "19");
    title.textContent = event.title;
    group.appendChild(title);

    const meta = document.createElementNS("http://www.w3.org/2000/svg", "text");
    meta.setAttribute("x", "10");
    meta.setAttribute("y", "36");
    meta.setAttribute("fill", "#a1a1a1");
    meta.textContent = `${event.seq} / ${event.type}`;
    group.appendChild(meta);

    svg.appendChild(group);
  }
}

function selectEvent(id) {
  selectedId = id;
  const event = byId(id);
  document.getElementById("eventTitle").textContent = event.title;
  document.getElementById("eventDetails").innerHTML = [
    ["Event", event.id],
    ["Sequence", event.seq],
    ["Type", event.type],
    ["Actor", event.actor],
    ["Target", event.target],
    ["Scope", event.scope],
    ["State", event.state],
    ["Hash", event.hash],
    ["Parent", event.parent || "root"]
  ].map(([key, value]) => `<dt>${key}</dt><dd>${value}</dd>`).join("");
  renderTree();
}

function renderPromptStack() {
  const labels = [
    ["Human Intent", "Root instruction becomes event envelope"],
    ["OpenClaw Skill", "Generated governance block signs inbound grant"],
    ["Policy Context", "Capability, expiry, and mode are applied"],
    ["Agent Instruction", "Agent receives scoped authority only"],
    ["Tool Grant", "Call digest is checked before execution"],
    ["Tool Result", "Result digest pairs with prior call"],
    ["Scanner/Gate", "Findings and approvals enter the same tree"],
    ["Handoff", "Next agent receives signed context envelope"]
  ];

  document.getElementById("promptStack").innerHTML = labels.map((item, index) => `
    <div class="prompt-step">
      <div class="sequence-box">${index + 1}</div>
      <div><strong>${item[0]}</strong><span>${item[1]}</span></div>
      <div class="hash-box">sha:${String(index + 11).padStart(2, "0")}f4...</div>
    </div>
  `).join("");
}

function renderAgents() {
  document.getElementById("agentGrid").innerHTML = agents.map((agent) => `
    <article class="agent-card">
      <h3>${agent.name}</h3>
      <p>${agent.role}</p>
      <code>${agent.files}</code>
    </article>
  `).join("");

  document.getElementById("hookRail").innerHTML = hooks.map((hook) => `
    <article class="hook-card">
      <h3>${hook.name}</h3>
      <p>${hook.detail}</p>
      <code>${hook.event}</code>
    </article>
  `).join("");
}

function renderToolPairs() {
  const rows = [
    ["call_001", "agent:reviewer", "search", "allow", "success", "d54e/e65f"],
    ["call_002", "agent:builder", "edit", "human-gated", "success", "ab81/af02"],
    ["call_003", "tool:scanner", "scan", "required", "clean", "bc92/cda3"],
    ["call_004", "agent:stale-worker", "write", "revoked", "blocked", "deb4/null"]
  ];
  document.getElementById("toolPairRows").innerHTML = rows.map((row) => `
    <tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>
  `).join("");
}

function renderBundles() {
  document.getElementById("bundleGrid").innerHTML = bundleSections.map(([name, detail]) => `
    <article class="bundle-card">
      <h3>${name}</h3>
      <p>${detail}</p>
      <code>verified</code>
    </article>
  `).join("");
}

function bindControls() {
  document.querySelectorAll(".seg").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".seg").forEach((item) => item.classList.remove("active"));
      button.classList.add("active");
      activeFilter = button.dataset.filter;
      renderTree();
    });
  });

  document.getElementById("replayButton").addEventListener("click", () => {
    const items = document.querySelectorAll(".prompt-step, .hook-card, .agent-card");
    items.forEach((item, index) => {
      setTimeout(() => {
        item.classList.remove("flash");
        void item.offsetWidth;
        item.classList.add("flash");
      }, index * 80);
    });
  });
}

renderMetrics();
renderConfig();
renderPromptStack();
renderAgents();
renderToolPairs();
renderBundles();
bindControls();
selectEvent(selectedId);