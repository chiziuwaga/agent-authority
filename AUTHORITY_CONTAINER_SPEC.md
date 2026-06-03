# .authority Container Format Specification

## Overview

The `.authority` container is a sealed binary format for distributing public-safe
Agent Authority Protocol bundles to the browser workbench, OpenClaw skill loaders,
and MCP-aware hosts. It packages a manifest, scope bitfield, policy, scanner rules,
OpenClaw skill, MCP tool list, and Ed25519 signatures into a single tamper-evident
file.

The format is deliberately public: it is shipped over plain HTTPS, fetched by an
ordinary browser, parsed entirely in RAM, and verified offline against a public
verifier key. There is no private implementation lineage in either the file or
the verifier — only structural authority data (manifests, scopes, policies,
scanner rules, skills, tool lists, and signatures).

## Binary Layout

```
+-----------------------------------------+
| Header (40 bytes)                       |
|   Magic:       "AAU\x01"   (4 bytes)    |
|   Version:     uint16       (2 bytes)   |
|   Section count: uint16     (2 bytes)   |
|   HMAC-SHA256: bytes        (32 bytes)  |
+-----------------------------------------+
| Section Table (10 bytes x section_count)|
|   Section type:  uint16     (2 bytes)   |
|   Offset:        uint32     (4 bytes)   |
|   Size:          uint32     (4 bytes)   |
+-----------------------------------------+
| Section Data (variable length)          |
|   Sections concatenated at offsets      |
+-----------------------------------------+
```

Byte order is little-endian throughout. UTF-8 is used for all JSON sections.

## Magic and Version

| Field | Value | Notes |
|-------|-------|-------|
| Magic | `AAU\x01` (0x41 0x41 0x55 0x01) | "Agent Authority Unit" v1 |
| Version | 0x0001 | Initial release |

A reader MUST reject files that do not start with the exact magic bytes or
that declare an unsupported version.

## Section Types

| Type   | Name             | Description                                                |
|--------|------------------|------------------------------------------------------------|
| 0x0001 | MANIFEST         | JSON: bundle name, version, issued_at, section index       |
| 0x0002 | SCOPE            | uint32 LE bitfield: which authority surfaces are in scope  |
| 0x0003 | POLICY           | JSON: policy rules (tool scope, expiry, gate requirements) |
| 0x0004 | SCANNER_RULES    | JSON: rule list for the public-release scanner profile     |
| 0x0005 | OPENCLAW_SKILL   | UTF-8: OpenClaw skill manifest (Markdown or JSON)          |
| 0x0006 | MCP_TOOLS        | JSON array: registered `aa_*` MCP tool names + descriptors |
| 0x0007 | SIGNATURES       | JSON: Ed25519 signatures over each section, by section type|
| 0x0008 | UI_HTML          | UTF-8: primary HTML document (the workbench markup)        |
| 0x0009 | UI_CSS           | UTF-8: concatenated stylesheet for the workbench           |
| 0x000A | UI_JS            | UTF-8: primary JavaScript module (workbench application)   |
| 0x000B | UI_ASSETS        | JSON manifest of additional assets carried in UI_ASSETS_BLOB |
| 0x000C | UI_ASSETS_BLOB   | Concatenated raw bytes of every entry in UI_ASSETS         |

A bundle MUST contain at least MANIFEST (0x0001) and SIGNATURES (0x0007).
All other sections are optional. A bundle that wants to drive a browser
workbench MUST additionally include UI_HTML (0x0008), UI_CSS (0x0009), and
UI_JS (0x000A); UI_ASSETS / UI_ASSETS_BLOB are only required when the
bundle carries auxiliary documents (for example, a separate API reference
HTML, fonts, or SVG icons).

### Section 0x0001 — MANIFEST

Public-safe JSON. Minimum fields:

```json
{
  "schema": "authority.manifest.v1",
  "name": "agent-authority-public",
  "version": "1.0",
  "issued_at": "2026-04-29T00:00:00Z",
  "section_index": [
    { "type": 1, "name": "MANIFEST" },
    { "type": 2, "name": "SCOPE" },
    { "type": 7, "name": "SIGNATURES" }
  ]
}
```

The MANIFEST MUST NOT contain credentials, customer ids, internal lineage,
or any private derivation material.

### Section 0x0002 — SCOPE

A 32-bit unsigned integer (little-endian, 4 bytes) encoding which public
authority surfaces this bundle covers. Bits are reserved as follows:

| Bit | Surface              | Description                                |
|-----|----------------------|--------------------------------------------|
| 0   | tree_inspect         | Read-only authority-tree inspection        |
| 1   | scanner              | Public-release scanner profile             |
| 2   | openclaw_skill       | OpenClaw skill is present and signed       |
| 3   | mcp_tools            | MCP `aa_*` tool list is present and signed |
| 4   | policy               | Policy section is present and signed       |
| 5   | bundle_verify        | Bundle verification is enabled             |
| 6   | local_verifier       | Bundle is consumable by the local CLI verifier |
| 7   | offline              | Bundle can verify without network          |
| 8-31| reserved             | Reserved for future expansion              |

### Section 0x0003 — POLICY

Public-safe JSON. Describes scopes, expiry, and approval gate requirements.
Example:

```json
{
  "schema": "authority.policy.v1",
  "default_action": "allow",
  "tool_scope": ["aa_tree_tail", "aa_tree_verify", "aa_bundle_verify"],
  "human_gates": ["public_release"],
  "dedup": {
    "enabled": true,
    "decision_on_hit": "deny",
    "default_intent": "cached_ok",
    "cache_scope": "session",
    "dedup_window": { "events": 364, "seconds": 21600 },
    "cacheable_tools": ["aa_tree_tail", "aa_tree_verify", "aa_bundle_verify"],
    "fresh_tools": ["aa_delegate_create", "aa_handoff_sign", "aa_scanner_run"]
  }
}
```

Cache-hit event exports MAY include public-safe fields such as `intent`,
`cache_window`, `cache_scope`, `dedup_status`, `dedup_action`,
`cached_from_event_id`, `cached_from_sequence`, and `result_source`.
They MUST NOT include raw tool payloads, private derivation material, or
credential-bearing results.

### Section 0x0004 — SCANNER_RULES

Public-safe JSON. Lists rule ids for the public-release scanner profile.
Example:

```json
{
  "schema": "authority.scanner_rules.v1",
  "profile": "public-release",
  "rules": ["no_private_keys", "no_credential_urls", "no_aws_access_key_id"]
}
```

### Section 0x0005 — OPENCLAW_SKILL

UTF-8 OpenClaw skill manifest. Either a Markdown skill body or a small JSON
manifest describing the generated governance skill.

### Section 0x0006 — MCP_TOOLS

JSON array of registered `aa_*` MCP tools. Each entry is a public name and
short descriptor — never a binding implementation. Example:

```json
{
  "schema": "authority.mcp_tools.v1",
  "tools": [
    { "name": "aa_tree_tail", "summary": "Read recent authority events" },
    { "name": "aa_tree_verify", "summary": "Verify the authority tree" }
  ]
}
```

### Section 0x0007 — SIGNATURES

JSON object mapping section type (decimal string) to an Ed25519 signature
over that section's raw payload bytes. Example:

```json
{
  "schema": "authority.signatures.v1",
  "alg": "ed25519",
  "verifier_key_id": "sha256:...",
  "signatures": {
    "1": "base64-ed25519-signature",
    "2": "base64-ed25519-signature",
    "3": "base64-ed25519-signature"
  }
}
```

The verifier key is distributed alongside the bundle (for the public deploy,
as `dist/static/sample-bundle.pub`, a 32-byte raw Ed25519 public key).

## HMAC Seal

The 32-byte HMAC-SHA256 in the header covers the section table plus all
section data. The seal is built from a generic, public derivation:

```
seal_key = HMAC-SHA256(b"agent-authority-bundle-seal-v1", verifier_key_pub)
payload  = section_table_bytes || section_data_bytes
seal     = HMAC-SHA256(seal_key, payload)
```

The seal is **structural**, not authenticated against a private master
secret. Tamper-evidence at the byte level is provided by the seal, while
authenticity of authorship is provided by the Ed25519 signatures on each
section. A reader MUST verify both.

A receiver:
1. Reads the 32-byte HMAC from bytes 8..40 of the header.
2. Recomputes `seal_key` from the public verifier key (loaded out-of-band).
3. Hashes `section_table_bytes || section_data_bytes` with that key.
4. Compares with constant-time equality. Mismatch -> reject.

## Browser RAM-only Loader Contract

The browser loader fetches the `.authority` file as an `ArrayBuffer` and
parses it entirely in RAM. It MUST follow these rules:

1. **No persistence.** The loader MUST NOT write payload bytes to
   `localStorage`, `sessionStorage`, `IndexedDB`, the Cache API, the file
   system, cookies, or any other backing store. Only volatile JS variables
   are allowed.
2. **No object URLs over payload bytes.** The loader MUST NOT call
   `URL.createObjectURL` on a Blob constructed from any section bytes.
   If an object URL is briefly required for a non-payload purpose
   (for example, an icon), it MUST be revoked with `URL.revokeObjectURL`
   on `unload`.
3. **WebCrypto verification, in order.**
   - Fetch -> `ArrayBuffer`.
   - Parse header (magic, version, section_count, hmac).
   - Parse section table.
   - Recompute HMAC with `crypto.subtle.importKey('raw', seal_key, ...)` +
     `crypto.subtle.sign('HMAC', ...)` and constant-time compare.
   - For each section listed in SIGNATURES, verify Ed25519 with
     `crypto.subtle.verify('Ed25519', publicKey, sig, payload)`.
4. **Frozen exposure.** After verification, the loader exposes a frozen
   object on `window.AfaBundle` with two methods:
   - `getSection(type: number) -> Uint8Array | null`
   - `verifySignatures() -> Promise<{ok: boolean, sections: Record<string, boolean>}>`
   Section bytes MUST be returned as `Uint8Array` views; the loader MUST
   NOT hand out the underlying `ArrayBuffer`.
5. **No second fetch.** The bundle is fetched once. Subsequent calls
   resolve from in-memory state.

## Versioning

| Version | Date       | Changes                          |
|---------|------------|----------------------------------|
| 0x0001  | 2026-04-29 | Initial release                  |

## Constraints

- Max container size: 16 MB (browser-friendly upper bound).
- Max sections: 16 (uint16 allows more, but the public surface stays small).
- Section data alignment: none required; offsets are absolute.
- Byte order: little-endian throughout.
- String encoding: UTF-8 for all JSON and Markdown sections.
- No section MUST contain private keys, customer credentials, customer
  identifiers, internal derivation lineage, sealed-container internals,
  or private implementation references.
