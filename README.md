# Agent Authority Protocol — RAM-only deploy + auth-gated dashboard

> A local-first authority layer for agent systems. Every delegation, tool call, generated skill, human approval, bundle install, policy decision, and revocation gets a signed parent, a declared scope, a payload digest, and a position in an inspectable, hash-chained, Ed25519-signed authority tree.

This repository hosts the workbench, served at **[afaprotocol.onrender.com](https://afaprotocol.onrender.com)** while the custom domain verifier finishes:

1. **Login bootstrap (public, ~150 lines of HTML)** — the only thing public on the Render service. Verifies a sealed `bundle.authority` in-browser via WebCrypto, then injects the dashboard from RAM. Payload bytes never touch `localStorage`, `IndexedDB`, service-worker cache, or disk.
2. **Auth-gated dashboard (inside `bundle.authority`)** — force-directed graph viewer for the authority tree, with collapsible super-nodes, time scrubber + replay, structural query DSL, per-event signature verification, and Hamiltonian conservation diagnostics that mirror the QNN dark-factory pattern.

The protocol itself is delivered by the local **`aa`** CLI (free, offline, no phone-home), an **MCP** server that exposes the same authority operations to other agent hosts, and an **OpenClaw** skill bundle. The hosted REST surface is operated by an auth-gated FastAPI backend service — used for per-user dashboard data, sync, and compliance exports.

> **Token-economics honesty note:** the `dedup_events` field in `aa tree --summary` is the *count of events that could in principle be deduped* (tool_call + tool_result + delegation + agent_closure), **not** the count of avoided calls. Realised dedup savings are close to zero today because callers don't yet enforce `--dedup` before tool calls. The wins that *are* realised live in the auto-injected ledger tail at `SubagentStart`/`UserPromptSubmit` and the `PreCompact` cross-session bridge — together ≈ 13–28k tokens per long session. Closing the enforcement gap is a v2 milestone, not a v1 invariant; see "Enforcement vs audit" below.

---

## What's in this bundle

| Path | Purpose |
| --- | --- |
| `src/_bootstrap.html` | RAM-only login bootstrap: WebCrypto seal/signature verifier, gate, dashboard RAM-injection |
| `dashboard/src/index.html` | Dashboard shell — topbar, sidebar (workspace + Hamiltonian stats), graph viewport, scrubber, inspector |
| `dashboard/src/styles.css` | Swiss/brutalist palette + 5 effective responsive bands covering 15 desktop/tablet device targets + mobile-gate overlay |
| `dashboard/src/crypto.js` | WebCrypto-only bundle parser, HMAC-SHA256 seal verifier, per-section Ed25519 verifier |
| `dashboard/src/api.js` | Endpoint client with TTL cache + 200ms debounce + SSE live-tail; one row per UI capability |
| `dashboard/src/graph.js` | Force-directed Verlet layout + 3 folding strategies (pair, sub-agent subtree, time-window) + 10 shape renderers per event type |
| `dashboard/src/inspector.js` | Pin / multi-pin / shift-compare; in-browser per-event Ed25519 verify; trust-key UX |
| `dashboard/src/filters.js` | Pill toggles for kind/decision/signed; URL state round-trip |
| `dashboard/src/scrubber.js` | Time-window scrubber + replay animation at 1× / 4× / 16× / 64× |
| `dashboard/src/search.js` | Phrase mode + structural DSL: `/kind:tool_call tool:Bash decision:deny last:24h` |
| `dashboard/src/viewport.js` | Responsive band detection + mobile-gate overlay (15 target devices documented) |
| `dashboard/src/app.js` | Top-level orchestration; one UI capability → exactly one API endpoint |
| `dashboard/build.mjs` | Concatenates the dashboard ESM modules into a single classic-script bundle for embedding into UI_JS |
| `dashboard/tests-unit/` | `node --test` unit tests for `graph.js`, `search.js`, `crypto.js`, `viewport.js` (34 tests) |
| `dashboard/tests-e2e/` | Playwright e2e tests covering boot, graph render, filters, search, inspector pin, scrubber, signout (11 tests) |
| `scripts/build-authority.mjs` | Bundle builder: 12 sections (MANIFEST/SCOPE/POLICY/SCANNER_RULES/OPENCLAW_SKILL/MCP_TOOLS/SIGNATURES/UI_HTML/UI_CSS/UI_JS/UI_ASSETS/UI_ASSETS_BLOB), HMAC-SHA256 seal, per-section Ed25519 |
| `scripts/build.mjs` | Wipes `dist/`, builds dashboard → builds bundle → renders bootstrap with baked-in gate hash |
| `scripts/scan-public.mjs` | Pre/post-build gate: blocks protected directories and binary extensions, scans for credentials, redacts findings |
| `package.json` | `npm run scan` / `npm run build` (`prebuild` and `postbuild` auto-run the scanner) |

This bundle ships HTML, CSS, JS, JSON, YAML, MD, SVG, and a small set of allowed metadata files (`README`, `LICENSE`, `NOTICE`, `.gitignore`). Anything else fails the build — see "Public-deploy gate" below.

---

## What is *not* in this bundle

By policy, a public deploy must never carry:

- **Compiled binaries**: `.so`, `.dll`, `.dylib`, `.pyd`, `.wasm`
- **Sealed containers**: `.authority`, archives (`.zip`, `.tgz`, `.tar`, `.gz`, `.7z`, `.rar`)
- **Internal directories**: any folder named `_confidential`, `_super_confidential`, `commercial`, `er_full`, or `results`
- **Credentials**: PEM private keys, bearer tokens, AWS access key IDs, credential URLs (`scheme://user:pass@host`)
- **Long base64 lines** that look like inline binary blobs (excluding `data:` URIs)

The scanner enforces this on every `npm run build` and on every Render deploy.

---

## Quickstart — local-first, no API needed

The local `aa` CLI is the primary entry point. The hosted REST API is optional.

```bash
# Initialise an authority tree in the current directory
aa init

# Inspect the local merkle tree
aa tree show
aa tree verify

# Run the public-bundle scanner against any directory
aa scanner run --profile agent-authority-public

# Build a sealed container
aa bundle build ./my-bundle/ --out my-bundle.authority

# Verify any .authority offline (no network, no API key)
aa bundle verify my-bundle.authority

# Expose the same operations to other agent hosts via MCP
aa mcp serve
```

The free tier covers all of the above forever. Hosted sync, organisation policy packs, compliance exports, sealed-container build orchestration, and SLA support are paid.

---

## MCP integration

The `aa mcp serve` command starts a Model Context Protocol server (stdio transport) that exposes the authority operations as MCP tools. A consumer (Claude Desktop, OpenClaw, Cursor, Continue, custom agent) can register these tools and call them like any other MCP tool.

Representative tool calls:

```json
{
  "tool": "aa_handoff_sign",
  "arguments": {
    "sender": "agent:reviewer",
    "receiver": "agent:builder",
    "payload_hash": "sha256:..."
  }
}
```

Every MCP tool call records itself as an authority event, so the hosting agent can replay the same tree the human would see in the workbench.

---

## OpenClaw integration

OpenClaw is the first-class execution target. The OpenClaw skill bundle wraps the `aa` CLI surface so a generated tool / sub-skill / forked workflow inherits authority metadata before it can act. Pulling the skill into an OpenClaw workspace gives every action a signed parent, declared capabilities, declared input/output classes, allowed file/network scope, allowed call budget, expiry, revocation path, parent action, and audit subtree — without further configuration.

---

## Public REST API

When a workflow needs cross-host federation or a compliance export, the hosted REST surface at `afaprotocol.onrender.com` accepts the same authority operations the local CLI performs. See **[api-docs.html](src/api-docs.html)** for the full reference, including:

- `POST /v1/events` — append an ordered event
- `GET /v1/events?parent_id=...` — list children
- `GET /v1/tree` — render an organisation's authority graph
- `POST /v1/scope/verify` — pre-execution scope gate
- `POST /v1/handoff/sign` / `/v1/handoff/accept` — cross-agent delegation
- `POST /v1/bundles/verify` — server-side bundle inspection
- `POST /v1/auth/token` — exchange an API key for a 30-minute JWT

Authentication is two layers — Bearer JWT plus HMAC-SHA256 over a canonical request string with timestamp + nonce. Every event response carries an Ed25519 signature and a chain hash so any caller can rebuild the tree client-side.

---

## Build, scan, deploy

```bash
# install nothing — there are no runtime dependencies
node scripts/scan-public.mjs        # scan only
node scripts/build.mjs              # build only
npm run build                       # scan -> build -> scan (prebuild + postbuild)
```

Render deploys from `chiziuwaga/afaprotocol` `main` and runs the same chain (`scan && build && scan`) so a leaked binary or credential cannot reach production.

---

## Repository layout (what this README covers)

```text
.
├── README.md                       this file
├── package.json                    scripts: build, scan, prebuild, postbuild
├── scripts/
│   ├── build.mjs                   src/ -> dist/ + runtime config injection
│   ├── scan-public.mjs             defense-in-depth scanner
│   └── create-render-service.ps1   one-shot Render service bootstrap
└── src/
    ├── index.html                  authority workbench
    ├── api-docs.html               public REST API reference
    └── static/
        ├── app.js                  workbench interactions
        └── style.css               Swiss/brutalist palette
```

---

## Public-deploy gate

The scanner (`scripts/scan-public.mjs`) is the canonical release gate. It walks the tree under this directory once before the build and once after, and exits non-zero on any finding. Layers, in order:

1. **Blocked directories** — top-level dir names that must never appear in a public deploy (`.authority`, `_confidential`, `_super_confidential`, `commercial`, `er_full`, `results`).
2. **Blocked extensions** — binary / container artifacts (`.authority`, `.ekt`, `.so`, `.dll`, `.dylib`, `.pyd`, `.wasm`, `.zip`, `.tgz`, `.tar`, `.gz`, `.7z`, `.rar`).
3. **Allowed extensions / filenames** — only `.html`, `.css`, `.js`, `.mjs`, `.json`, `.yaml`, `.yml`, `.md`, `.map`, `.txt`, `.svg`, plus `README`, `LICENSE`, `NOTICE`, `.gitignore` get content-scanned. Anything else gets implicitly ignored.
4. **Line patterns** — PEM private-key markers, bearer tokens (≥20 chars, with negative lookahead for `<`/`{`/`example`/`redacted`), AWS access-key IDs (`AKIA…` / `ASIA…`), and credential URLs (`scheme://user:pass@host`).
5. **Suspicious base64 lines** — long lines (120–20000 chars) that look like raw base64 and are not `data:` URIs or `https://` URLs.

Findings are redacted before being printed so the scan output itself does not leak the secret it caught.

---

## Dashboard architecture

The auth-gated dashboard is a single SVG-driven force-directed graph that lives **inside** `bundle.authority`. It boots only after the browser successfully verifies the HMAC seal and every per-section Ed25519 signature.

```text
                                                                          
            ┌────────────────────────────────────────────────┐            
            │ AGENT AUTHORITY PROTOCOL · casey@... · sign out│ ← topbar (44px)
            ├──────────┬────────────────────────────┬────────┤            
            │ TREE     │                            │ INSPEC │            
            │ USAGE    │   FORCE-DIRECTED GRAPH     │ TOR    │ ← inspector (300px, drawer on portrait tablet)
            │ BUNDLES  │                            │        │            
            │ HAM. T,V │                            │        │            
            ├──────────┴────────────────────────────┴────────┤            
            │  TIME  ◀────●──────────▶  7d  [▶]              │ ← scrubber (40px)
            ├────────────────────────────────────────────────┤            
            │  FILTERS  [tool_call] [delegation] [scanner]…  │ ← pills (44px)
            ├────────────────────────────────────────────────┤            
            │  status: bundle:ok signatures:ok endpoint:…    │ ← status bar (24px)
            └────────────────────────────────────────────────┘            
```

### Visual node taxonomy

Each event type renders with a distinct shape; outline is colored by decision; outline dashes when unsigned. **10 shapes × 3 decision colors × 2 signed states = 60 distinct visual states.**

| Event type | Shape | Notes |
|---|---|---|
| `tool_call` | ● circle | size scales with importance |
| `tool_result` | ▣ rounded square | folds into pair with its `tool_call` |
| `delegation` | ◆ diamond, accent fill | sub-agent fork start |
| `agent_closure` | ◆ smaller diamond | sub-agent fork end |
| `prompt_envelope` | ⊙ ring | user prompt entered the loop |
| `human_gate` | ▭ rectangle, yellow | explicit approval point |
| `scanner_run` | ⬡ hexagon | green pass, red fail |
| `bundle_verify` | ⬢ filled hexagon | `.authority` seal verified |
| `chain_repair` | ◇ open diamond, dashed | self-heal sidecar |
| `checkpoint` | ◌ small ring | session pause / Stop hook |

### Three folding strategies — always-on
- **Pair fold** — `tool_call` followed by its `tool_result` collapses to one super-node
- **Sub-agent subtree fold** — `delegation` + descendants collapse into a single super-node labeled with role + event count
- **Time-window fold** — runs of ≥5 contiguous same-tool `tool_call`s collapse into `Read × 200`

### Endpoint contract — one capability, one endpoint
Every UI action maps to exactly one row of the table — no endpoint fires on hover, no duplicate fetches per user gesture.

| UI action | Backend endpoint | Caching |
|---|---|---|
| Page load → fetch bundle | `GET /bundle.authority` (JWT) | none, re-fetched per session |
| Initial DAG render | `GET /v1/dashboard/graph?range=7d&types=…&depth=10` | client cache 30 s |
| Click a node | `GET /v1/events/{id}` | client cache 5 min |
| Filter pill toggle | `GET /v1/dashboard/graph?…` (debounced 200 ms) | 30 s |
| Search query | `POST /v1/events/search` | 5 min on identical query |
| Live tail | `GET /v1/events/stream` (SSE) | streaming, no cache |
| Verify signature button | (in-browser WebCrypto, **no network**) | — |
| Sign out | `POST /v1/auth/signout` | invalidates JWT |

### Responsive — 15 device targets, 5 effective bands

| Band | Threshold | Targets covered |
|---|---|---|
| `xxl` | ≥ 2560 px | 4K UHD (3840×2160), QHD (2560×1440), Ultrawide (2560×1080) |
| `xl` | ≥ 1920 px | FHD (1920×1080), WUXGA (1920×1200) |
| `lg` | ≥ 1536 px | MacBook Pro 16" (1536×960) |
| `md` | ≥ 1280 px | MacBook Pro 14" (1440×900), 13" laptop (1280×800), iPad Pro 12.9" landscape (1366×1024) |
| `sm` | ≥ 1024 px | iPad Pro 11" landscape (1194×834), iPad 10.9" landscape, iPad 9.7" landscape, iPad Pro 12.9" portrait |
| `portrait-tablet` | ≥ 768 px | iPad Pro 11" portrait (834×1194), iPad portrait (768×1024) — inspector becomes 36 px drawer |
| `mobile` | < 768 px | **gated** — full-page overlay asks the user to switch to tablet/desktop |

Mobile users never call the API; the overlay returns before any fetch fires.

### Hamiltonian — energy & conservation diagnostics on the live tree

Mirrors the QNN dark-factory's QKDF-merkle pattern. Computed by [`scripts/agent_authority_hook.py --hamiltonian`](../../scripts/agent_authority_hook.py) and surfaced in the sidebar.

```text
H = T + V        T = recent burst rate × Shannon entropy of payload hashes
                 V = unmatched delegations × open tool-call count

CRT cadence:     observe every 4 events, correct every 28 (= 4·7),
                 project every 364 (= 4·7·13).

Conservation:    H should be conserved across every paired
                 SubagentStart → SubagentStop boundary. Drift is
                 the L¹ delta over a window of 364 events.
```

A clean tree shows **conservation_violations = 0 and bounded drift**; an injected leak (an unclosed delegation, a stuck gate, a runaway sub-agent) shows up as drift growing without bound.

---

## Enforcement vs audit

The protocol's `dedup_events` count is **opportunity**, not realised savings. Current AFA builds enforce dedup at the control-plane boundary instead of relying on voluntary `--dedup` checks. A cache hit is a signed, inspectable pre-execution decision attached to the same authority event model.

| | Audit ledger | Enforcement layer |
|---|---|---|
| AFA's role | hash-chained observation | active control plane |
| `policy.json` schema | default decision + deny/ask gates | + `dedup.enabled`, `dedup_window`, `cache_scope`, `default_intent`, `decision_on_hit` |
| Event fields | sequence, prev_hash, payload_hash, signature, parent_event_id, merkle_root | + `intent`, `cache_window`, `dedup_status`, `dedup_action`, `cached_from_event_id` |
| Enabling layer | linear hash chain | parent-scoped merkle bubble-up (added 2026-04-30) |

The shift is additive: the ledger remains audit-first, but policy can now deny or ask on duplicate cacheable tool calls. Mutating operations and terminal commands default to `intent=fresh`; read/search/list operations default to `intent=cached_ok`. A caller can request a fresh read with `intent=fresh` when stale data would be unsafe.

```json
{
  "schema": "authority.policy.v1",
  "default_decision": "allow",
  "dedup": {
    "enabled": true,
    "decision_on_hit": "deny",
    "default_intent": "cached_ok",
    "cache_scope": "session",
    "dedup_window": { "events": 364, "seconds": 21600 },
    "cacheable_tools": ["read_file", "grep_search", "file_search", "aa_tree_verify"],
    "fresh_tools": ["run_in_terminal", "apply_patch", "aa_delegate_create"]
  }
}
```

Public event exports may include `intent`, `cache_window`, `cache_scope`, `dedup_status`, `dedup_action`, `cached_from_event_id`, `cached_from_sequence`, and `result_source`. They must not include raw tool payloads or private derivation material.

---

## Tests

| Suite | Count | Runtime |
|---|---|---|
| `dashboard/tests-unit/*.test.mjs` (graph, search, crypto, viewport) | 34 | ~150 ms |
| `dashboard/tests-e2e/dashboard.spec.mjs` (Playwright, mocked backend) | 11 | ~20 s |
| `tests/test_hamiltonian.py` | 16 | ~2 s |
| `tests/test_chain_self_heal.py` | 9 | ~0.5 s |
| `tests/test_afaprotocol_*.py` (auth_flow, events, bundle_gating) | 20 | ~2 s |
| `tests/test_agent_authority_hook.py`, `tests/test_mcp_server.py` | hook + direct `aa_*` dedup enforcement | ~3 s |

```bash
# JS unit
cd commercial/agent-authority-public && node --test dashboard/tests-unit/*.mjs

# Playwright e2e (mocked backend)
cd commercial/agent-authority-public/dashboard && npx playwright test

# Python (Hamiltonian + auth + events + bundle gating + chain self-heal)
.venv/Scripts/python.exe -m pytest tests/test_hamiltonian.py tests/test_chain_self_heal.py tests/test_afaprotocol_*.py
```

---

## Status

This bundle is the public surface of the protocol. The local `aa` CLI, MCP server, OpenClaw skill, and the auth-gated FastAPI service ship from sibling repositories. The dashboard, the scanner, and this README are stable and ready for review.

---

## Reporting issues

Bugs in the public workbench, the scanner, or the published API reference: open an issue on this repository.

Security disclosures: use the security contact in your onboarding kit with subject prefix `[security]`. We acknowledge within one business day.
