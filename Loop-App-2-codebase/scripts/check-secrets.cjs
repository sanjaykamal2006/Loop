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
const SCANNABLE = /\.(ts|tsx|js|mjs|cjs|json|yml|yaml|sql|sh|env|md|example|txt)$/;
// Also scan extensionless env templates and dotenv files by basename.
const SCANNABLE_BASENAME = /^(\.env(\..*)?|.*\.env\.example)$/;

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
    re: /\b(SUPABASE_SERVICE_ROLE_KEY|ADMIN_STATS_SECRET|CLEANUP_CRON_SECRET|CRON_SECRET|EXTERNAL_EMAIL_WHITELIST|VAPID_PRIVATE_KEY|DATABASE_URL|PASSWORD|SECRET_TOKEN)\s*=\s*(["']?)(.+?)\2\s*$/,
    hint: "hard-coded secret assignment",
    allowed: (line, match) => {
      const value = match && match[3] ? match[3].trim() : "";
      if (PLACEHOLDER_VALUES.has(value.toLowerCase())) return true;
      if (value.startsWith("process.env.") || value === `\${process.env.`) return true;
      if (value.startsWith("<") && value.endsWith(">")) return true; // <placeholder>
      if (/^your-/.test(value.toLowerCase())) return true;
      // Documented connection-string templates, e.g.
      // postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres
      if (value.includes("<password>") || value.includes("[YOUR-PASSWORD]")) return true;
      // Obvious test fixtures: test-*/dummy-*/fake-*/mock-* values and
      // example-domain whitelist examples in docs/.env.example comments.
      const unquoted = value.replace(/^["']|["'];?$/g, "");
      if (/^(test|dummy|fake|mock|example)[-_]/i.test(unquoted)) return true;
      if (/@(example\.(com|org)|campus\.edu)\b/.test(unquoted)) return true;
      // Non-literal right-hand sides (identifier/member expressions such
      // as `process.env.X = origKey;`) cannot hard-code a secret. Unquoted
      // env-style values (KEY=some-value) are literals and still checked.
      if (/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*;?$/.test(value)) return true;
      return false;
    },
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
