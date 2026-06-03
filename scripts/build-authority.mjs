// build-authority.mjs
// Builds the full .authority bundle for the public RAM-only deploy.
// Render serves only `dist/index.html` (bootstrap) and `dist/bundle.authority`.
// All workbench HTML/CSS/JS is packed into the bundle and injected RAM-only
// after WebCrypto verification. Mirrors the .ekt secure-container hybrid model.
// No runtime npm dependencies — Node's built-in node:crypto + node:fs only.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHmac, generateKeyPairSync, sign as edSign } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const srcDir = path.join(root, "src");
const dashboardSrcDir = path.join(root, "dashboard", "src");
const dashboardBuildDir = path.join(root, "dashboard", "build");
const distDir = path.join(root, "dist");
const distStaticDir = path.join(distDir, "static");
const bundlePath = path.join(distDir, "bundle.authority");
const verifierKeyPath = path.join(distStaticDir, "bundle.pub");

// Dashboard source is preferred when present (the new auth-gated viewer).
// Falls back to the workbench src/ tree for back-compat with the static
// preview deploy until the auth-gated service is live.
async function pathExists(p) {
  try { await readFile(p); return true; } catch { return false; }
}

// Section type constants (mirror AUTHORITY_CONTAINER_SPEC.md).
const SECTION_MANIFEST = 0x0001;
const SECTION_SCOPE = 0x0002;
const SECTION_POLICY = 0x0003;
const SECTION_SCANNER_RULES = 0x0004;
const SECTION_OPENCLAW_SKILL = 0x0005;
const SECTION_MCP_TOOLS = 0x0006;
const SECTION_SIGNATURES = 0x0007;
const SECTION_UI_HTML = 0x0008;
const SECTION_UI_CSS = 0x0009;
const SECTION_UI_JS = 0x000A;
const SECTION_UI_ASSETS = 0x000B;
const SECTION_UI_ASSETS_BLOB = 0x000C;

const MAGIC = Buffer.from([0x41, 0x41, 0x55, 0x01]); // "AAU\x01"
const VERSION = 0x0001;
const HEADER_SIZE = 40;
const SECTION_ENTRY_SIZE = 10;

const TEN_AA_TOOLS = [
  { name: "aa_delegate_create", summary: "Create a scoped delegation envelope" },
  { name: "aa_delegate_verify", summary: "Verify a delegation envelope signature" },
  { name: "aa_handoff_sign", summary: "Sign an inter-agent handoff context" },
  { name: "aa_handoff_verify", summary: "Verify an inter-agent handoff signature" },
  { name: "aa_tree_tail", summary: "Read recent authority events" },
  { name: "aa_tree_verify", summary: "Verify the authority tree integrity" },
  { name: "aa_policy_test", summary: "Evaluate a policy decision" },
  { name: "aa_bundle_verify", summary: "Verify a sealed authority bundle" },
  { name: "aa_scanner_run", summary: "Run the public-release scanner profile" },
  { name: "aa_license_status", summary: "Inspect local license status" }
];

function jsonBytes(payload) {
  return Buffer.from(JSON.stringify(payload, null, 2), "utf-8");
}

function buildContainer({ sections, verifierKeyPubRaw }) {
  const sectionCount = sections.length;
  const tableSize = sectionCount * SECTION_ENTRY_SIZE;
  const dataOffsetStart = HEADER_SIZE + tableSize;

  const tableBuf = Buffer.alloc(tableSize);
  const dataParts = [];
  let cursor = dataOffsetStart;

  sections.forEach((section, idx) => {
    const entryOffset = idx * SECTION_ENTRY_SIZE;
    tableBuf.writeUInt16LE(section.type, entryOffset);
    tableBuf.writeUInt32LE(cursor, entryOffset + 2);
    tableBuf.writeUInt32LE(section.data.length, entryOffset + 6);
    dataParts.push(section.data);
    cursor += section.data.length;
  });

  const dataBuf = Buffer.concat(dataParts);

  const sealKey = createHmac("sha256", Buffer.from("agent-authority-bundle-seal-v1", "utf-8"))
    .update(verifierKeyPubRaw)
    .digest();

  const seal = createHmac("sha256", sealKey)
    .update(tableBuf)
    .update(dataBuf)
    .digest();

  const header = Buffer.alloc(HEADER_SIZE);
  MAGIC.copy(header, 0);
  header.writeUInt16LE(VERSION, 4);
  header.writeUInt16LE(sectionCount, 6);
  seal.copy(header, 8);

  return Buffer.concat([header, tableBuf, dataBuf]);
}

async function readUtf8(filePath) {
  return Buffer.from(await readFile(filePath, "utf-8"), "utf-8");
}

async function buildBundle() {
  await mkdir(distDir, { recursive: true });
  await mkdir(distStaticDir, { recursive: true });

  // Generate an EPHEMERAL Ed25519 keypair for the public bundle. Fresh per
  // build; nothing in dist/ is tied to private signing material.
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spkiDer = publicKey.export({ format: "der", type: "spki" });
  const verifierKeyPubRaw = spkiDer.subarray(spkiDer.length - 32);

  const issuedAt = new Date().toISOString();

  // -- UI sections: prefer dashboard/build/ output when present ------------
  const dashboardJsPath = path.join(dashboardBuildDir, "dashboard.js");
  const useDashboard = await pathExists(dashboardJsPath);
  let uiHtml, uiCss, uiJs;
  let bundleVariant = "workbench";
  if (useDashboard) {
    uiHtml = await readUtf8(path.join(dashboardBuildDir, "dashboard.html"));
    uiCss  = await readUtf8(path.join(dashboardBuildDir, "dashboard.css"));
    uiJs   = await readUtf8(dashboardJsPath);
    bundleVariant = "dashboard";
  } else {
    uiHtml = await readUtf8(path.join(srcDir, "index.html"));
    uiCss  = await readUtf8(path.join(srcDir, "static", "style.css"));
    uiJs   = await readUtf8(path.join(srcDir, "static", "app.js"));
  }

  // Auxiliary docs go into UI_ASSETS_BLOB. The dashboard variant has no
  // separate api-docs HTML — the dashboard /docs route covers it. Only the
  // workbench variant ships the legacy api-docs.html.
  let assetsBlob = Buffer.alloc(0);
  let uiAssetsManifest = {
    schema: "authority.ui_assets.v1",
    documents: {}
  };
  if (!useDashboard) {
    const apiDocs = await readUtf8(path.join(srcDir, "api-docs.html"));
    assetsBlob = Buffer.concat([apiDocs]);
    uiAssetsManifest = {
      schema: "authority.ui_assets.v1",
      documents: {
        "api-docs.html": { mime: "text/html", offset: 0, length: apiDocs.length }
      }
    };
  }

  // -- Governance sections ------------------------------------------------
  const manifest = {
    schema: "authority.manifest.v1",
    name: "agent-authority-public",
    version: "1.0",
    issued_at: issuedAt,
    deploy_mode: "ram-only",
    variant: bundleVariant,
    section_index: [
      { type: SECTION_MANIFEST, name: "MANIFEST" },
      { type: SECTION_SCOPE, name: "SCOPE" },
      { type: SECTION_POLICY, name: "POLICY" },
      { type: SECTION_SCANNER_RULES, name: "SCANNER_RULES" },
      { type: SECTION_OPENCLAW_SKILL, name: "OPENCLAW_SKILL" },
      { type: SECTION_MCP_TOOLS, name: "MCP_TOOLS" },
      { type: SECTION_UI_HTML, name: "UI_HTML" },
      { type: SECTION_UI_CSS, name: "UI_CSS" },
      { type: SECTION_UI_JS, name: "UI_JS" },
      { type: SECTION_UI_ASSETS, name: "UI_ASSETS" },
      { type: SECTION_UI_ASSETS_BLOB, name: "UI_ASSETS_BLOB" },
      { type: SECTION_SIGNATURES, name: "SIGNATURES" }
    ]
  };

  const scopeBitfield = Buffer.alloc(4);
  scopeBitfield.writeUInt32LE(0x000001ff, 0);

  const policy = {
    schema: "authority.policy.v1",
    default_action: "allow",
    tool_scope: TEN_AA_TOOLS.map((t) => t.name),
    human_gates: ["public_release"],
    dedup: {
      enabled: true,
      decision_on_hit: "deny",
      default_intent: "cached_ok",
      cache_scope: "session",
      dedup_window: { events: 364, seconds: 21600 },
      cacheable_tools: [
        "aa_bundle_verify",
        "aa_delegate_verify",
        "aa_handoff_verify",
        "aa_license_status",
        "aa_policy_test",
        "aa_tree_tail",
        "aa_tree_verify"
      ],
      fresh_tools: ["aa_delegate_create", "aa_handoff_sign", "aa_scanner_run"]
    }
  };

  const scannerRules = {
    schema: "authority.scanner_rules.v1",
    profile: "public-release",
    rules: []
  };

  const openclawSkill = {
    schema: "authority.openclaw_skill.v1",
    name: "agent-authority-public-skill",
    body: "# Agent Authority Public Skill\n\nLocal-first governance skill stub.\n"
  };

  const mcpTools = {
    schema: "authority.mcp_tools.v1",
    tools: TEN_AA_TOOLS
  };

  const manifestBytes = jsonBytes(manifest);
  const policyBytes = jsonBytes(policy);
  const scannerBytes = jsonBytes(scannerRules);
  const openclawBytes = jsonBytes(openclawSkill);
  const mcpToolsBytes = jsonBytes(mcpTools);
  const uiAssetsBytes = jsonBytes(uiAssetsManifest);

  // -- Per-section Ed25519 signatures ------------------------------------
  function signSection(payload) {
    return edSign(null, payload, privateKey).toString("base64");
  }

  const verifierKeyId = "sha256:" + createHmac("sha256", "")
    .update(verifierKeyPubRaw)
    .digest("hex")
    .slice(0, 32);

  const signatures = {
    schema: "authority.signatures.v1",
    alg: "ed25519",
    verifier_key_id: verifierKeyId,
    signatures: {
      [String(SECTION_MANIFEST)]: signSection(manifestBytes),
      [String(SECTION_SCOPE)]: signSection(scopeBitfield),
      [String(SECTION_POLICY)]: signSection(policyBytes),
      [String(SECTION_SCANNER_RULES)]: signSection(scannerBytes),
      [String(SECTION_OPENCLAW_SKILL)]: signSection(openclawBytes),
      [String(SECTION_MCP_TOOLS)]: signSection(mcpToolsBytes),
      [String(SECTION_UI_HTML)]: signSection(uiHtml),
      [String(SECTION_UI_CSS)]: signSection(uiCss),
      [String(SECTION_UI_JS)]: signSection(uiJs),
      [String(SECTION_UI_ASSETS)]: signSection(uiAssetsBytes),
      [String(SECTION_UI_ASSETS_BLOB)]: signSection(assetsBlob)
    }
  };
  const signaturesBytes = jsonBytes(signatures);

  const sections = [
    { type: SECTION_MANIFEST, data: manifestBytes },
    { type: SECTION_SCOPE, data: scopeBitfield },
    { type: SECTION_POLICY, data: policyBytes },
    { type: SECTION_SCANNER_RULES, data: scannerBytes },
    { type: SECTION_OPENCLAW_SKILL, data: openclawBytes },
    { type: SECTION_MCP_TOOLS, data: mcpToolsBytes },
    { type: SECTION_UI_HTML, data: uiHtml },
    { type: SECTION_UI_CSS, data: uiCss },
    { type: SECTION_UI_JS, data: uiJs },
    { type: SECTION_UI_ASSETS, data: uiAssetsBytes },
    { type: SECTION_UI_ASSETS_BLOB, data: assetsBlob },
    { type: SECTION_SIGNATURES, data: signaturesBytes }
  ];

  const container = buildContainer({ sections, verifierKeyPubRaw });

  await writeFile(bundlePath, container);
  await writeFile(verifierKeyPath, verifierKeyPubRaw);

  return {
    bundlePath,
    verifierKeyPath,
    bytes: container.length,
    sectionCount: sections.length,
    uiHtmlBytes: uiHtml.length,
    uiCssBytes: uiCss.length,
    uiJsBytes: uiJs.length,
    assetsBytes: assetsBlob.length
  };
}

const result = await buildBundle();
console.log(
  `agent-authority-public bundle: ${result.bytes} bytes, ` +
    `${result.sectionCount} sections at ${result.bundlePath}\n` +
    `  UI_HTML: ${result.uiHtmlBytes} bytes, UI_CSS: ${result.uiCssBytes} bytes, ` +
    `UI_JS: ${result.uiJsBytes} bytes, UI_ASSETS_BLOB: ${result.assetsBytes} bytes`
);
