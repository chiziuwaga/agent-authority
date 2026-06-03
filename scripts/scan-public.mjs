import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const allowedExtensions = new Set([".html", ".css", ".js", ".mjs", ".json", ".yaml", ".yml", ".md", ".map", ".txt", ".svg"]);
const allowedFilenames = new Set([".gitignore", "README", "LICENSE", "NOTICE"]);
const skippedDirectories = new Set([".git", "node_modules"]);
const skippedFiles = new Set([path.join("scripts", "scan-public.mjs")]);
const blockedDirectories = new Set([".authority", "_confidential", "_super_confidential", "commercial", "er_full", "results"]);
const blockedExtensions = new Set([".authority", ".ekt", ".so", ".dll", ".dylib", ".pyd", ".wasm", ".zip", ".tgz", ".tar", ".gz", ".7z", ".rar"]);
// Allowlisted public-deploy artifacts. The sealed bundle is the ONLY
// blocked-extension file allowed in dist/ — the browser RAM-only loader
// fetches it. Any other .authority / .ekt / .so / etc. file is blocked.
const allowedBlockedArtifacts = new Set([path.join("dist", "bundle.authority")]);

// dist/ exclusivity: full RAM-only deploy ships exactly these three files.
// Render-visible surface is the bootstrap + the sealed payload + verifier key.
const expectedDistFiles = new Set([
  path.join("dist", "index.html"),
  path.join("dist", "bundle.authority"),
  path.join("dist", "static", "bundle.pub")
]);

const linePatterns = [
  {
    id: "private-key-pem",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i
  },
  {
    id: "bearer-token",
    pattern: /\bBearer\s+(?!<|\{|\[|token\b|example\b|redacted\b)[A-Za-z0-9._~+/=-]{20,}\b/i
  },
  {
    id: "aws-access-key-id",
    pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/
  },
  {
    id: "credential-url",
    pattern: /\b(?:https?|postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|amqps?|smtps?|ftp):\/\/[^\s:/?#]+:[^\s@/?#]+@/i
  }
];

function isScannableFile(fileName) {
  return allowedExtensions.has(path.extname(fileName)) || allowedFilenames.has(fileName);
}

function isSuspiciousBase64Line(line) {
  const trimmed = line.trim();
  if (trimmed.length < 120 || trimmed.length > 20000) return false;
  if (trimmed.startsWith("data:")) return false;
  if (/^https?:\/\//i.test(trimmed)) return false;
  if (trimmed.length % 4 !== 0) return false;
  return /^[A-Za-z0-9+/]+={0,2}$/.test(trimmed);
}

function redact(line) {
  return line
    .replace(/(\bBearer\s+)(?!<|\{|\[)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[redacted]")
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "[redacted-aws-key-id]")
    .replace(/\b((?:https?|postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|amqps?|smtps?|ftp):\/\/)[^\s:/?#]+:[^\s@/?#]+@/gi, "$1[redacted]@")
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/gi, "-----BEGIN [redacted] PRIVATE KEY-----");
}

function excerpt(line) {
  const clean = redact(line.trim());
  return clean.length > 140 ? `${clean.slice(0, 140)}...` : clean;
}

const findings = [];

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    const relative = path.relative(root, fullPath);
    if (entry.isDirectory()) {
      if (blockedDirectories.has(entry.name)) {
        findings.push({ file: relative, line: 0, check: "blocked-directory", text: "directory is not allowed in public deploy" });
        continue;
      }
      if (!skippedDirectories.has(entry.name)) {
        files.push(...await walk(fullPath));
      }
      continue;
    }
    if (blockedExtensions.has(path.extname(entry.name))) {
      if (!allowedBlockedArtifacts.has(relative)) {
        findings.push({ file: relative, line: 0, check: "blocked-artifact", text: "binary/container asset is not allowed in public deploy" });
      }
      continue;
    }
    if (isScannableFile(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

for (const file of await walk(root)) {
  const relative = path.relative(root, file);
  if (skippedFiles.has(relative)) {
    continue;
  }
  const text = await readFile(file, "utf8");
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    linePatterns.forEach((check) => {
      if (check.pattern.test(line)) {
        findings.push({ file: relative, line: index + 1, check: check.id, text: excerpt(line) });
      }
    });
    if (isSuspiciousBase64Line(line)) {
      findings.push({ file: relative, line: index + 1, check: "long-base64-line", text: "[redacted-base64-line]" });
    }
  });
}

// dist/ exclusivity check fires only on postbuild (call with --postbuild).
// Prebuild scans src/scripts/etc; dist/ may still contain stale artifacts
// from a previous build that build.mjs is about to overwrite.
const isPostBuild = process.argv.includes("--postbuild");
if (isPostBuild) {
  const { stat: fsStat, readdir: fsReaddir } = await import("node:fs/promises");
  async function walkAll(directory, base) {
    const out = [];
    const entries = await fsReaddir(directory, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(directory, e.name);
      if (e.isDirectory()) {
        out.push(...await walkAll(full, base));
      } else {
        out.push(path.relative(base, full));
      }
    }
    return out;
  }
  try {
    const distAbs = path.join(root, "dist");
    await fsStat(distAbs);
    const distFiles = await walkAll(distAbs, root);
    for (const rel of distFiles) {
      if (!expectedDistFiles.has(rel)) {
        findings.push({ file: rel, line: 0, check: "dist-exclusive", text: "dist/ may only contain index.html, bundle.authority, static/bundle.pub" });
      }
    }
    for (const expected of expectedDistFiles) {
      if (!distFiles.includes(expected)) {
        findings.push({ file: expected, line: 0, check: "dist-exclusive", text: "expected file missing from dist/ after build" });
      }
    }
  } catch (_e) {
    findings.push({ file: "dist", line: 0, check: "dist-exclusive", text: "dist/ does not exist after build — build did not run" });
  }
}

if (findings.length > 0) {
  console.error("Public scan failed:");
  findings.forEach((finding) => {
    console.error(`${finding.file}:${finding.line} ${finding.check} ${finding.text}`);
  });
  process.exit(1);
}

console.log("Public scan clean");
