# Afa Protocol — Authenticated Dashboard Design

> Replaces the static workbench. Render serves only `index.html` (login bootstrap, ~150 lines) and `bundle.authority` (JWT-gated). Everything else — the dashboard UI, the graph viewer, the API docs — lives inside the sealed bundle and runs RAM-only after WebCrypto verification.
>
> This is a fresh design, not a port of the QNN dark-factory dashboard. It borrows interaction patterns (collapsible, hover/pin, time scrubber, structural query) but the visual language, node taxonomy, and endpoint contract are designed from the audit-trail problem upward.

---

## 1. Service shape

One Render web_service. Replaces the current static_site.

```
afaprotocol (Render web_service, Docker)
├── /                              public  → login bootstrap HTML
├── /v1/auth/request-otp           public  → POST {email}, sends code via Resend
├── /v1/auth/verify-otp            public  → POST {email, code} → {jwt}
├── /v1/health                     public  → liveness
├── /bundle.authority              JWT     → sealed dashboard payload
├── /static/bundle.pub             public  → 32-byte Ed25519 verifier key
├── /v1/me                         JWT     → current user payload
├── /v1/dashboard/usage            JWT     → time-windowed event aggregates
├── /v1/dashboard/graph            JWT     → DAG slice with cursor pagination
├── /v1/events                     JWT     → POST appends a remote-pushed event
├── /v1/events/{id}                JWT     → GET single event with full ancestry
├── /v1/events/search              JWT     → POST structural query
├── /v1/events/stream              JWT     → SSE/WS for live tail
└── /v1/bundles/{user_id}.authority JWT    → per-user sealed export of their chain
```

The backend Dockerfile builds a FastAPI image. `requirements.txt` includes `fastapi uvicorn psycopg2-binary resend pyjwt cryptography pynacl`. The Dockerfile copies the API source plus the sealed bundle artifact built at image-build time by the Node bundler.

---

## 2. Auth flow

| Step | Endpoint | Body | Result |
|------|----------|------|--------|
| 1 | `POST /v1/auth/request-otp` | `{email}` | 6-digit code generated, hashed, stored in `otp_pending` (10-min TTL). Resend SDK sends a Swiss-palette HTML email with the code. Returns `204`. |
| 2 | `POST /v1/auth/verify-otp` | `{email, code}` | If matching pending OTP and not expired: provision user if new, issue HS256 JWT (8h TTL), set `afa_jwt` httpOnly secure cookie. Return `{user, expires_at}`. |
| 3 | Subsequent requests | any JWT-gated route | Middleware reads cookie, validates signature + expiry, attaches `request.state.user`. 401 on failure. |
| 4 | Bundle fetch | `GET /bundle.authority` with cookie | Stream the sealed bundle bytes only after JWT validation. The bytes are never publicly cacheable. |
| 5 | Sign-out | `POST /v1/auth/signout` | Clear cookie. Optional: blacklist JWT in Redis until expiry. |

Cookie attributes: `HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=28800`.

---

## 3. Database schema (Postgres)

```sql
CREATE TABLE users (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email        TEXT UNIQUE NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login   TIMESTAMPTZ,
  display_name TEXT
);

CREATE TABLE otp_pending (
  email        TEXT PRIMARY KEY,
  code_hash    TEXT NOT NULL,        -- bcrypt or argon2 over the 6-digit code
  expires_at   TIMESTAMPTZ NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE events (
  user_id        UUID NOT NULL REFERENCES users(id),
  event_id       TEXT NOT NULL,            -- evt_<ulid>
  sequence       BIGINT NOT NULL,
  event_type     TEXT NOT NULL,
  tool           TEXT,
  decision       TEXT,
  prev_hash      TEXT,
  payload_hash   TEXT,
  signature      TEXT,                     -- ed25519:<b64>
  signature_key  TEXT,                     -- fingerprint
  raw            JSONB NOT NULL,           -- full event JSON (no payload bytes)
  ts             TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, event_id)
);
CREATE INDEX events_user_seq    ON events (user_id, sequence DESC);
CREATE INDEX events_user_ts     ON events (user_id, ts DESC);
CREATE INDEX events_user_type   ON events (user_id, event_type);
CREATE INDEX events_user_tool   ON events (user_id, tool) WHERE tool IS NOT NULL;
CREATE INDEX events_user_parent ON events (user_id, (raw->>'parent_id'));
```

Per-user scoping is non-negotiable — one user never sees another's events. The Postgres connection is a managed instance shared with the rest of the backend stack (DATABASE_URL env var).

---

## 4. Login bootstrap (the only thing public)

**~150 lines of self-contained HTML.** Inline CSS, inline JS, no external deps except Google Fonts.

Layout:

```
                                                                          
            ┌────────────────────────────────────────────────┐            
            │                                                │            
            │  AGENT AUTHORITY PROTOCOL                      │            
            │  ──────────────────────                        │            
            │                                                │            
            │  Sign in to view your authority tree.          │            
            │                                                │            
            │  [ email                                  ]    │            
            │                                                │            
            │  [ Send code                            ]      │            
            │                                                │            
            │  ─────────────────────────                     │            
            │                                                │            
            │  Bundle is sealed with HMAC-SHA256 +           │            
            │  per-section Ed25519. Verified by your         │            
            │  browser via WebCrypto. Payload bytes          │            
            │  never touch localStorage, IndexedDB,          │            
            │  service-worker cache, or disk.                │            
            │                                                │            
            └────────────────────────────────────────────────┘            
                                                                          
```

After "Send code" → form swaps to:

```
            ┌────────────────────────────────────────────────┐
            │  AGENT AUTHORITY PROTOCOL                      │
            │  ──────────────────────                        │
            │                                                │
            │  We sent a code to                             │
            │  casey@example.com  [edit]                     │
            │                                                │
            │  [ 6-digit code                          ]     │
            │                                                │
            │  [ Sign in                              ]      │
            │                                                │
            │  Code expires in 10 minutes.                   │
            │                                                │
            └────────────────────────────────────────────────┘
```

After valid code → JS fetches `bundle.authority` with cookie, parses, verifies HMAC + per-section Ed25519, then injects the dashboard from RAM. Same RAM-only pipeline as the current `_bootstrap.html` — but the bundle contains the dashboard, not the workbench.

---

## 5. Dashboard — designed, not ported

Dashboard runs **inside** `bundle.authority`, in RAM. Layout uses CSS Grid:

```
┌──────────────────────────────────────────────────────────────────────────┐
│ AGENT AUTHORITY PROTOCOL · casey@example.com · sign out          ████   │ <- topbar (40px)
├────────┬─────────────────────────────────────────────────┬───────────────┤
│        │                                                 │               │
│  TREE  │                                                 │  INSPECTOR    │
│ USAGE  │              FORCE-DIRECTED GRAPH               │               │
│ BUNDLES│                                                 │  evt_01H...   │
│ AUDIT  │                                                 │  ─────────    │
│ DOCS   │                                                 │  type:        │
│ SETTINGS                                                 │   tool_call   │
│        │                                                 │  tool:        │
│        │                                                 │   Bash        │
│        │                                                 │  decision:    │
│        │                                                 │   allow       │
│        │                                                 │  scope:       │
│        │                                                 │   fs.read:src │
│        │                                                 │  signature:   │
│        │                                                 │   ed25519 ✓   │
│        │                                                 │  prev_hash:   │
│        │                                                 │   sha256:..   │
│        │                                                 │  parent:      │
│        │                                                 │   evt_01H... ↗│
│        │                                                 │  children: 4  │
│        │                                                 │   - evt_x ↗   │
│        │                                                 │   - evt_y ↗   │
│        │                                                 │   ...         │
│        │                                                 │               │
├────────┴─────────────────────────────────────────────────┴───────────────┤
│  TIME  ◀─────────────●──────────────────▶ 7d  [▶]                       │ <- time scrubber (32px)
├──────────────────────────────────────────────────────────────────────────┤
│  FILTERS  [tool_call] [delegation] [scanner] [human_gate] [chain_repair]│ <- filter pills (32px)
└──────────────────────────────────────────────────────────────────────────┘
```

### 5.1 Visual node taxonomy

The graph viewer renders each event as a node with shape, color, and size encoding three independent dimensions:

| Event type        | Shape       | Default fill        | When |
|-------------------|-------------|---------------------|------|
| `tool_call`       | ●  circle    | stone-200           | a tool was about to fire |
| `tool_result`     | ▣  rounded square (small) | stone-100 | tool finished — collapsed by default into its tool_call pair |
| `delegation`      | ◆  diamond   | accent (#E8751A)    | a sub-agent fork starts |
| `agent_closure`   | ◆  diamond (smaller) | accent (lighter) | a sub-agent fork ends |
| `prompt_envelope` | ⊙  ring      | stone-300           | a user prompt entered the loop |
| `human_gate`      | ▭  rectangle | yellow-600          | explicit human approval point |
| `scanner_run`     | ⬡  hexagon   | green-600 / red-600 | scanner pass/fail |
| `bundle_verify`   | ⬢  filled hexagon | blue-600       | a sealed bundle was verified |
| `chain_repair`    | ◇  open diamond | red-200 outline  | a self-heal sidecar bridges a break |
| `checkpoint`      | ◌  small ring | stone-200           | session pause point |

**Color overrides by decision** — every node's outline is colored:
- `allow` → stone-300 (default)
- `deny` → red-600
- `ask` → yellow-600

**Size** — proportional to importance (delegations are 2× tool_calls, prompt_envelopes 3× tool_calls, scanner_runs 2.5× tool_calls).

### 5.2 Edges

| Edge type | Style | When |
|-----------|-------|------|
| parent_id link | solid stone-400, 1px | `prev_hash` chain |
| sub-agent fork | solid accent, 2px | `delegation → first child` |
| sub-agent merge | solid accent dashed, 2px | `last child → agent_closure` |
| handoff | dashed blue-600, 1.5px | `aa_handoff_sign` events between sender + receiver |
| chain_repair bridge | dotted red-400, 1px | sidecar from `chain_repair → broken event` |

### 5.3 Collapsible super-nodes — the centerpiece

The graph at scale (1000+ events) is unreadable without folding. Three folding strategies always-on:

**Strategy A: tool_call/tool_result pair fold**
A `tool_call` followed immediately by its `tool_result` (same tool, same trace) renders as a single rounded box `Bash echo hello → 0 (218ms)`. Click to expand into the two underlying events.

**Strategy B: sub-agent subtree fold**
A `delegation` event with all its descendants renders, by default, as a single super-node labeled with the sub-agent role and event count: `delegation: agent:reviewer (47 events)`. The super-node has a fold/unfold caret. Unfolding renders the inner DAG inside a soft gray container, indented one level. Recursive — sub-agent forks within can fold independently.

**Strategy C: time-window fold**
A run of contiguous events of the same type (e.g. 200 sequential `Read` tool_calls during a code review) collapses into a single super-node `Read × 200 (during 2:14pm – 2:16pm)`. The super-node lists the unique paths read on hover; unfolds to show the individual events.

Folding state is maintained in the URL query (`?fold=auto|all|none&pinned=evt_x,evt_y`) so the user's view is restorable.

### 5.4 Inspector pane — hover preview, click to pin

Right rail (~280px wide, collapsible). Always shows the most recently hovered or pinned event.

**Hover behavior:** moving the mouse over a node fades a small preview into the inspector — event type, tool, decision, signature status, timestamp. No commit.

**Click behavior:** pins the node. Inspector now shows full detail (see 5.5). The pinned node's outline thickens. Clicking another node moves the pin. Clicking the empty graph clears the pin.

**Multi-select:** shift-click pins additional nodes (up to 5). Inspector becomes a tabbed view. Useful for comparing parent vs child or sender vs receiver.

### 5.5 Inspector detail — fields shown when a node is pinned

```
event_id         evt_01HK7T...  [copy]
sequence         1247
event_type       tool_call
hook             PreToolUse
tool             Bash
decision         allow
decision_reason  policy allowed
scope            fs.read:src/**
expires_at       2026-04-30T13:00:00Z
ts               2026-04-30T12:14:33.218Z
                 (2 minutes ago)

prev_hash        sha256:8a3c...           [copy]
payload_hash     sha256:f102...           [copy] [verify]
chain_hash       sha256:5b9d...           [copy]

signature        ed25519:DDnZF...        [verify ✓]
signature_key    sha256:253c...           [trust this key]

parent           evt_01HK7T... (delegation)  ↗ [open]
children (4)
  - evt_01HK7T... (tool_result)            ↗
  - evt_01HK7T... (delegation)             ↗
  - evt_01HK7T... (scanner_run)            ↗
  - evt_01HK7T... (chain_repair sidecar)   ↗

raw payload
  { ... full event JSON, monospace, color-coded ... }
```

Every `↗` is a clickable node-link; clicking jumps the graph to center on that event. `[copy]` writes to clipboard. `[verify]` re-runs WebCrypto signature check on the current event, in-browser. `[trust this key]` marks the signing key fingerprint as trusted in localStorage (one of the few things the dashboard does persist — it's metadata about keys, not payload).

### 5.6 Filter pills

Top of the graph. Each pill toggles visibility:

```
[ tool_call ] [ delegation ] [ scanner ] [ human_gate ] [ bundle_verify ] [ chain_repair ]
[ allow ] [ deny ] [ ask ]
[ signed ] [ unsigned ]
[ tool: Bash | Read | Write | Edit | Agent | Glob | Grep | (other) ]
```

Multi-select within a category. The query is reflected in the URL:

```
/dashboard?types=tool_call,delegation&decision=deny&tool=Bash
```

### 5.7 Search / structural query

Single input above the filter pills. Two modes:

**Phrase mode:** `Bash echo` — fuzzy match against `tool` + truncated payload-hash hex.

**Structural mode** (prefix the query with `/`): a small DSL.

```
/kind:tool_call tool:Bash decision:deny last:24h
/kind:delegation agent:agent:reviewer
/kind:chain_repair after:2026-04-29
/parent:evt_01HK7T
```

Translates client-side to a `POST /v1/events/search` payload. Backend executes against the Postgres indexes. Results highlight in the graph (matching nodes pulse, others dim 60%).

### 5.8 Time scrubber

Bottom rail. Default range: last 24 hours, but the user can drag the start/end handles.

**Replay mode** (▶ button): animates events appearing in chronological order at variable speed (1×, 4×, 16×, 64×). The graph rebuilds itself in real-time. Useful for narrating an incident to a teammate.

### 5.9 Live tail

If the user pushes events from their local aa CLI to the hosted backend, the dashboard reflects them in real-time via SSE on `/v1/events/stream`. New nodes fade in with a 200ms accent-colored halo. The graph auto-scrolls if the user is "near the head" of the chain (< 50 events back); otherwise it shows a "12 new events ↑" pill they can click to jump to the head.

---

## 6. Endpoint contract — every UI capability has a backing endpoint

This is the table the dashboard's frontend code depends on. Every action a user takes maps to exactly one row.

| UI action | Backend endpoint | Caching |
|-----------|-----------------|---------|
| Page load → fetch bundle | `GET /bundle.authority` (JWT) | none — re-fetched per session |
| Initial DAG render | `GET /v1/dashboard/graph?range=7d&types=...&depth=10` | client cache 30s |
| Hover a node | (already in client cache) | — |
| Click a node | `GET /v1/events/{id}` if not in cache | client cache 5min |
| Filter pill toggle | `GET /v1/dashboard/graph?...new filters` | client cache 30s |
| Time scrubber drag | `GET /v1/dashboard/graph?range=...` | client cache 30s, debounced 200ms |
| Search query | `POST /v1/events/search {query}` | client cache 5min on identical query |
| Replay mode | (uses already-fetched data) | — |
| Live tail | `GET /v1/events/stream` (SSE) | streaming, no cache |
| Verify signature button | (in-browser WebCrypto, no network) | — |
| Trust key button | localStorage (`afa_trusted_keys`) | — |
| Sign out | `POST /v1/auth/signout` | invalidates JWT |
| Copy to clipboard | `navigator.clipboard.writeText` | — |

**No endpoint is fired on hover.** That keeps the dashboard responsive at scale. All frequently-needed data is fetched in the initial DAG slice and cached client-side.

---

## 7. Dark factory feature parity — what we adopt vs invent

The QNN dark factory has a mature graph layer at `autoresearch/dashboard/`. We're not porting code (license + design quality). We **are** adopting its conceptual primitives where they match our problem.

| Dark factory primitive | Adopted? | Translation |
|------------------------|----------|-------------|
| Append-only signed event log | ✓ identical | `.authority/session-events.jsonl` |
| Multi-branch DAG layout | ✓ identical | sub-agent forks |
| QKDF handoff signatures | partial | available via `aa handoff sign --qkdf`; default still Ed25519 |
| Ensemble reviewer nodes | not yet | future event_type `ensemble_review` when needed |
| Curriculum tagging | not yet | future event_type `curriculum_tag` |
| Swarm health per window | ✓ | `GET /v1/dashboard/usage?range=...` returns it |
| In-flight events | ✓ | unfinished delegation ↔ closure pairs are flagged in inspector |
| Force-directed layout | ✓ | d3-force or a custom 200-line force solver, BSD-licensed |
| Cypher-style query | replaced | our prefix-`/` DSL is simpler and fits our event model |

What's **not** in the dark factory but is in our dashboard:

- **WebCrypto in-browser signature verification** (the dark factory verifies server-side; we verify in the browser so the user can trust their own RAM).
- **Bundle export per user** (`GET /v1/bundles/{user_id}.authority` packages the user's chain into a sealed RAM-only-loadable artifact for offline review).
- **Trust-key UX** (the user explicitly marks signing keys as trusted; an event signed by an untrusted key shows a yellow warning).
- **Time scrubber with replay** (dark factory has a static log view; ours animates).

---

## 8. Bundle.authority — what's inside the new bundle

Same container format, new sections inside.

| Section | Type | Content |
|---------|------|---------|
| MANIFEST | 0x0001 | dashboard version, issued_at, deploy_mode |
| SCOPE | 0x0002 | bitfield (which dashboard features are unlocked for this user) |
| POLICY | 0x0003 | client-side policy hints |
| SCANNER_RULES | 0x0004 | (unused for dashboard, kept for parity) |
| OPENCLAW_SKILL | 0x0005 | (unused) |
| MCP_TOOLS | 0x0006 | the 10 `aa_*` MCP tools metadata |
| SIGNATURES | 0x0007 | per-section Ed25519 |
| UI_HTML | 0x0008 | dashboard `index.html` (now the dashboard, not the workbench) |
| UI_CSS | 0x0009 | dashboard styles |
| UI_JS | 0x000A | dashboard interaction code |
| UI_ASSETS | 0x000B | manifest mapping logical name → offset/length |
| UI_ASSETS_BLOB | 0x000C | concat of fonts/icons/images |

The bundle is built per-deploy (one bundle for everyone), but the user's data is fetched per-request from the per-user-scoped Postgres tables. Bundle delivery is JWT-gated; no public download.

---

## 9. Migration plan — Render REST API mutations

NOTHING below executes without explicit "go" from you. Here's the exact sequence.

```
# 0. Pre-flight: confirm new code is on afaprotocol main HEAD
git -C "$AFAPROTOCOL_REPO" log --oneline -1   # path placeholder; set $AFAPROTOCOL_REPO to your local clone

# 1. Delete the static service (frees the slug "afaprotocol")
DELETE https://api.render.com/v1/services/srv-d7p9kdbrjlhs73et5qfg
# (custom domains attached to it are also released)

# 2. Wait ~30s for Render to release the slug

# 3. Create the new web_service
POST https://api.render.com/v1/services
Body:
{
  "ownerId": "<owner-id-from-account>",
  "type": "web_service",
  "name": "afaprotocol",
  "repo": "https://github.com/chiziuwaga/afaprotocol",
  "branch": "main",
  "autoDeploy": "yes",
  "serviceDetails": {
    "env": "docker",
    "dockerfilePath": "Dockerfile",
    "dockerContext": ".",
    "envSpecificDetails": {
      "dockerCommand": "uvicorn afaprotocol_app.main:app --host 0.0.0.0 --port 10000"
    },
    "plan": "starter",
    "region": "oregon",
    "healthCheckPath": "/v1/health",
    "envVars": [
      { "key": "DATABASE_URL", "value": "<from RDS>" },
      { "key": "JWT_SECRET", "generateValue": true },
      { "key": "RESEND_API_KEY", "value": "<from secrets>" },
      { "key": "RESEND_FROM_EMAIL", "value": "noreply@ektorus.com" }
    ]
  }
}
# Response gives <new-srv-id>

# 4. Re-attach custom domains
POST https://api.render.com/v1/services/<new-srv-id>/custom-domains
{ "name": "afa.ektorus.com" }

# 5. First deploy auto-runs from main
GET https://api.render.com/v1/services/<new-srv-id>/deploys?limit=1
# Wait until status=live

# 6. Smoke test
curl https://afaprotocol.onrender.com/v1/health
curl https://afaprotocol.onrender.com/        # serves the login bootstrap
curl -i https://afaprotocol.onrender.com/bundle.authority   # 401 without JWT
```

**Total downtime estimate:** 3–5 minutes between step 1 (delete static) and step 5 (new service goes live). The static URL `https://afaprotocol.onrender.com` returns 404 during the gap.

**Rollback:** Render keeps deleted services in a 30-day archive. Worst case: if step 3+ fails, restore the static service via Render dashboard within 30 days. The git commits to afaprotocol main are non-destructive.

---

## 10. Build order — what gets written, in what sequence

If you approve, the next turns produce, in order:

**Turn N+1 — Backend skeleton**
- `Dockerfile` (Python 3.12-slim, FastAPI, uvicorn)
- `requirements.txt`
- `afaprotocol_app/main.py` (FastAPI app entrypoint)
- `afaprotocol_app/auth.py` (Resend OTP flow + JWT)
- `afaprotocol_app/db.py` (Postgres connection pool, schema migration)
- `afaprotocol_app/routes/auth.py`, `dashboard.py`, `events.py`, `bundle.py`, `health.py`
- `afaprotocol_app/middleware.py` (JWT cookie validation)
- `tests/test_auth_flow.py`, `test_events.py`, `test_bundle_gating.py`

**Turn N+2 — Login bootstrap**
- `afaprotocol_app/static/login.html` (~150 lines, Swiss/brutalist, inline CSS+JS)

**Turn N+3 — Dashboard frontend (lives inside bundle.authority)**
- `dashboard/src/index.html` (the dashboard shell)
- `dashboard/src/styles.css` (Swiss/brutalist + graph-specific)
- `dashboard/src/app.js` (top-level orchestration)
- `dashboard/src/graph.js` (force-directed + collapsible folding)
- `dashboard/src/inspector.js` (right pane)
- `dashboard/src/filters.js` (pill controls)
- `dashboard/src/scrubber.js` (time scrubber + replay)
- `dashboard/src/search.js` (DSL parser + result highlighting)
- `dashboard/src/api.js` (endpoint client with caching)
- `dashboard/src/crypto.js` (WebCrypto verify helpers)
- `dashboard/build.mjs` (packs into UI_HTML/UI_CSS/UI_JS sections of bundle.authority)

**Turn N+4 — Render swap**
- Execute the migration plan above
- Smoke test
- Verify

**Estimated complexity:** N+1 ~600 lines Python; N+2 ~150 lines HTML; N+3 ~2000 lines JS+CSS; N+4 ~10 API calls. Reasonable scope across 3-4 turns.

---

## 11. What this design doesn't do (intentionally)

- **No social login** — email + OTP only. Avoids OAuth complexity until you ask for it.
- **No multi-tenancy / orgs** — single user per account. Add when needed.
- **No billing UI** — the dashboard shows usage but doesn't sell. Billing is the EK-TORUS Product 01 surface.
- **No real-time collaboration** — two users can't share a cursor. The chain is per-user.
- **No editing of events** — the chain is append-only. Mutations (revoke, escalate) are themselves new events.
- **No file upload** — the dashboard reads the chain that the local aa CLI pushed. It doesn't accept arbitrary file uploads.

These are intentional cuts. We can add any of them as a future event type or endpoint without restructuring.
