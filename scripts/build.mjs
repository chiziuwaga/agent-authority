// build.mjs
// Full RAM-only deploy. dist/ contains EXACTLY:
//   index.html         — bootstrap (gate + WebCrypto verifier + RAM injector)
//   bundle.authority   — sealed payload (workbench HTML/CSS/JS + governance sections)
//   static/bundle.pub  — Ed25519 verifier key
// No other files. Render-visible attack surface = bootstrap source + one binary.

import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceDir = path.join(root, "src");
const dashboardSrcDir = path.join(root, "dashboard", "src");
const dashboardBuildScript = path.join(root, "dashboard", "build.mjs");
const distDir = path.join(root, "dist");
const checkOnly = process.argv.includes("--check");

async function dashboardSourcesPresent() {
  try {
    const required = ["index.html", "styles.css", "app.js"];
    for (const name of required) {
      const info = await stat(path.join(dashboardSrcDir, name));
      if (!info.isFile()) return false;
    }
    return true;
  } catch { return false; }
}

// SHA-256 of "afa-2026" — default preview gate access code. Override at
// build time with AFA_GATE_HASH=<hex> (or AFA_GATE_PASSWORD=<plain>; we hash it).
const DEFAULT_GATE_HASH = "63eb6a3413ad3b704a9fc0ed2656156cd0d38d868fed551e84ecf3f5e45db1bb";

function resolveGateHash() {
  if (process.env.AFA_GATE_HASH) {
    const h = process.env.AFA_GATE_HASH.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(h)) throw new Error("AFA_GATE_HASH must be 64 lowercase hex chars (sha256)");
    return h;
  }
  if (process.env.AFA_GATE_PASSWORD) {
    return createHash("sha256").update(process.env.AFA_GATE_PASSWORD, "utf-8").digest("hex");
  }
  return DEFAULT_GATE_HASH;
}

async function assertSource() {
  // The bootstrap is always required (it gates the bundle on the public route).
  const bootstrap = path.join(sourceDir, "_bootstrap.html");
  const bootstrapInfo = await stat(bootstrap);
  if (!bootstrapInfo.isFile()) throw new Error(`Missing bootstrap: ${bootstrap}`);

  // Either the dashboard sources OR the legacy workbench sources must exist.
  if (await dashboardSourcesPresent()) return;
  const legacy = [
    path.join(sourceDir, "index.html"),
    path.join(sourceDir, "api-docs.html"),
    path.join(sourceDir, "static", "style.css"),
    path.join(sourceDir, "static", "app.js"),
  ];
  for (const filePath of legacy) {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error(`Missing required source file: ${filePath} (and dashboard/src/ is also incomplete)`);
  }
}

async function writeBootstrap() {
  const tpl = await readFile(path.join(sourceDir, "_bootstrap.html"), "utf-8");
  const gateHash = resolveGateHash();
  const html = tpl.replace(/__GATE_HASH__/g, gateHash);
  await writeFile(path.join(distDir, "index.html"), html, "utf-8");
}

await assertSource();

if (checkOnly) {
  console.log("agent-authority-public source OK");
} else {
  await rm(distDir, { recursive: true, force: true });
  await mkdir(distDir, { recursive: true });
  await mkdir(path.join(distDir, "static"), { recursive: true });

  // 1a. If dashboard sources exist, concatenate them first into
  //     dashboard/build/{dashboard.html,dashboard.css,dashboard.js}.
  //     build-authority.mjs picks them up automatically.
  if (await dashboardSourcesPresent()) {
    await import(pathToFileURL(dashboardBuildScript).href);
  }

  // 1b. Build the sealed bundle (writes dist/bundle.authority + dist/static/bundle.pub).
  await import(pathToFileURL(path.join(root, "scripts", "build-authority.mjs")).href);

  // 2. Render the bootstrap with the gate hash baked in.
  await writeBootstrap();

  console.log(`agent-authority-public RAM-only deploy built at ${distDir}`);
}
