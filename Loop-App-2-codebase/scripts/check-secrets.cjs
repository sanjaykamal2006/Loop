/**
 * check-secrets.cjs — lightweight secret scanner committed to CI.
 *
 * Scans every TRACKED file (including Markdown docs and .env.example) for
 * common hard-coded credentials:
 *   1. Postgres/Supabase connection strings with a literal password
 *   2. Assigned secrets (SERVICE_ROLE/ADMIN/CRON/VAPID/DATABASE_URL/etc)
 *      whose value is not an obvious placeholder
 *   3. Service-role JWT-shaped tokens in source files
 *   4. The historical incident: personal email addresses lifted into code
 *
 * Findings report file:line and pattern id ONLY — the matched line is never
 * printed, because echoing it into CI logs would leak the very secret the
 * scanner caught.
 *
 * Local:  npm run check:secrets
 * CI:     runs right after checkout, before any build/test
 * Exit 1 on finding (never edits files; fix in source and rotate).
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const PLACEHOLDER_VALUES = new Set([
  "",
  "your-supabase-service-role-key",
  "your-cleanup-cron-secret-token",
  "your-cron-secret-token",
  "your-admin-stats-secret-token",
  "your-vapid-private-key",
  "your-vapid-public-key",
  "test-anon-key",
]);

// File extensions scanned. Markdown and .env.example ARE scanned: docs are
// where real values get pasted during runbook edits, and .env.example is
// one careless paste away from holding a live key. Placeholder values in
// documented examples are allowlisted below.
// Scan every tracked file except known binaries (extensionless files and
// docs included — a pasted secret does not care about the extension).
// Binary content is also skipped at read time via a NUL check.
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|svg|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|mp4|mov|mp3|wav|keystore|jks|p12|pfx|bin|exe|dll|so|dylib)$/i;
const SCANNABLE = { test: (file) => !BINARY_EXT.test(file) };
const SCANNABLE_BASENAME = { test: () => true };

const PATTERNS = [
  {
    id: "postgres-url-password",
    re: /(postgres(?:ql)?:\/\/[^\s"'`]*:)\/?[^@\s"'`<>]+@/i,
    hint: "connection string containing a literal password",
    // Skip documented placeholders like <password>@ / <project-ref>.
    allowed: (line) =>
      line.includes("<password>") ||
      line.includes("<project-ref>") ||
      line.includes("[YOUR-PASSWORD]") ||
      line.includes("your-") ||
      // CI service-container databases on localhost (throwaway credentials
      // for an ephemeral test DB, e.g. .github/workflows/ci.yml).
      /postgres(?:ql)?:\/\/[^@\s"'`]+@(localhost|127\.0\.0\.1)[:/]/.test(line),
  },
  {
    id: "assigned-secret",
    // Env-style (KEY=value), code (KEY = "value") and YAML/JSON
    // (KEY: value) assignments to secret-shaped names. The name list is
    // generic (*_SECRET, *_PRIVATE_KEY, *PASSWORD*, …) so a new secret
    // (REMINDERS_CRON_SECRET, ADMIN_REPORTS_SECRET, …) is covered the
    // day it is invented, not after someone updates this file.
    re: /\b([A-Z][A-Z0-9_]*(?:SECRET|PRIVATE_KEY|SERVICE_ROLE_KEY|PASSWORD|API_KEY|ACCESS_TOKEN)[A-Z0-9_]*)\s*[:=]\s*(?:"([^"\n]{4,})"|'([^'\n]{4,})'|([^\s"'`,;\]}]{4,}))/,
    hint: "hard-coded secret assignment",
    allowed: (line, match) => {
      const quoted = match[2] !== undefined || match[3] !== undefined;
      const value = (match[2] ?? match[3] ?? match[4] ?? "").trim();
      if (PLACEHOLDER_VALUES.has(value.toLowerCase())) return true;
      if (value.startsWith("<") && value.endsWith(">")) return true;
      if (/^your[-_]/i.test(value)) return true;
      if (value.includes("<password>") || value.includes("[YOUR-PASSWORD]")) return true;
      // Obvious test fixtures / example values.
      if (/^(test|dummy|fake|mock|example|placeholder|changeme|redacted)[-_]/i.test(value)) return true;
      if (/(^|[-_])test([-_]|$)/i.test(value)) return true;
      if (/@(example\.(com|org)|campus\.edu)\b/.test(value)) return true;
      // CI / docs references, never literals: ${{ secrets.X }}, ${VAR},
      // process.env.X, secrets.X.
      if (value.startsWith("${") || value.startsWith("$")) return true;
      if (/^(process\.env|secrets|env|config|settings)\./.test(value)) return true;
      if (quoted) {
        // A quoted literal assigned to a secret name is a hard-coded
        // secret unless it is a placeholder/fixture above — including
        // identifier-shaped values like "abcDEF1234567890…" (C1: the old
        // scanner waved those through as "expressions").
        return false;
      }
      // Unquoted: an identifier/member expression in code
      // (`process.env.X = origKey;`, `KEY = someVar`) cannot hard-code
      // a secret. But a generated secret is also identifier-shaped
      // (hex/base64url cron secret, VAPID key, sb_secret_…), so only
      // short or plain-word identifiers count as expressions; anything
      // long, digit-bearing or underscored is treated as a literal.
      if (/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(value)) {
        if (value.includes(".")) return true;
        if (value.length <= 15) return true;
        if (/^[a-z][a-zA-Z]*$/.test(value)) return true;
        return false;
      }
      return false;
    },
  },
  {
    id: "supabase-secret-key",
    re: /\bsb_secret_[A-Za-z0-9_-]{10,}/,
    hint: "Supabase secret key (sb_secret_…) in source",
    allowed: null,
  },
  {
    id: "private-key-block",
    re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/,
    hint: "private key block in source",
    allowed: null,
  },
  {
    id: "github-token",
    re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/,
    hint: "GitHub token in source",
    allowed: null,
  },
  {
    id: "aws-access-key",
    re: /\bAKIA[0-9A-Z]{16}\b/,
    hint: "AWS access key id in source",
    allowed: null,
  },
  {
    id: "jwt-shaped-token",
    re: /ey[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
    hint: "JWT-shaped token in source (likely a Supabase service/anon key)",
    allowed: null,
  },
  {
    id: "personal-email",
    re: /[A-Za-z0-9._%+-]*sanjay[A-Za-z0-9._%+-]*@(?!vitapstudent\.ac\.in|vitap\.ac\.in)[a-z0-9.]+\.[a-z]{2,}/i,
    hint: "personal email (outside whitelist domains) in committed source",
    // Historical applied migrations hard-code the founder allowlist entry.
    // They are already applied in production; editing them would not
    // un-apply anything. New occurrences anywhere else still fail.
    allowed: (line, match, file) =>
      file.endsWith("20260927_dynamic_external_whitelist_table.sql") ||
      file.endsWith("20260927_enforce_auth_email_domain_trigger.sql"),
  },
];

function gitRoot() {
  try {
    return execSync("git rev-parse --show-toplevel", { encoding: "utf8" }).trim();
  } catch {
    return process.cwd();
  }
}

function main() {
  const root = gitRoot();

  // git ls-files paths are repo-root relative. Do NOT prefix them with the
  // cwd-relative path: when run from Loop-App-2-codebase/ (as CI does via
  // npm), prefixing produced duplicated nonexistent paths and every app
  // file was silently skipped — the scanner was a no-op in CI.
  const tracked = execSync("git ls-files -z", { encoding: "utf8", cwd: root })
    .split("\0")
    .filter(Boolean);

  let findings = 0;
  let scanned = 0;
  for (const file of tracked) {
    if (!SCANNABLE.test(file) && !SCANNABLE_BASENAME.test(path.basename(file))) continue;
    const abs = path.join(root, file);
    let content;
    try {
      content = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    if (content.includes("\0")) continue; // binary
    scanned++;
    const lines = content.split(/\r?\n/);
    lines.forEach((line, i) => {
      for (const p of PATTERNS) {
        const m = line.match(p.re);
        if (!m) continue;
        if (p.allowed && p.allowed(line, m, file)) continue;
        // Never print the matched line: it may contain the secret itself.
        console.error(`::error::[check-secrets] ${file}:${i + 1} ${p.id}: ${p.hint}`);
        findings++;
      }
    });
  }

  if (findings > 0) {
    console.error(`\ncheck-secrets: ${findings} finding(s) in ${scanned} scanned files. Remove the secret from source and rotate it.`);
    process.exit(1);
  }
  console.log(`check-secrets: ok (no hard-coded secrets found in ${scanned} tracked files)`);
}

main();
