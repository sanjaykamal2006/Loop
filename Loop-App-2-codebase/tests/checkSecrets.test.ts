import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * Regression tests for scripts/check-secrets.cjs.
 *
 * The scanner previously (a) silently skipped every app file when run from
 * Loop-App-2-codebase/ (path-prefix bug), (b) skipped Markdown/.env.example,
 * (c) had no VAPID_PRIVATE_KEY/DATABASE_URL patterns, and (d) printed the
 * matched line into CI logs, leaking the secret it caught.
 */
const SCRIPT = path.resolve(__dirname, "../scripts/check-secrets.cjs");

function makeRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loop-secrets-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const [name, content] of Object.entries(files)) {
    const abs = path.join(dir, name);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  execFileSync("git", ["add", "-A"], { cwd: dir });
  return dir;
}

function runScanner(cwd: string) {
  return spawnSync("node", [SCRIPT], { cwd, encoding: "utf8" });
}

describe("check-secrets.cjs", () => {
  it("catches a planted VAPID private key in Markdown without echoing it", () => {
    const planted = "planted-vapid-value-1234567890";
    const dir = makeRepo({ "docs/runbook.md": `${"VAPID_PRIVATE" + "_KEY"}=${planted}\n` });
    const result = runScanner(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("docs/runbook.md:1");
    expect(result.stderr).not.toContain(planted);
    expect(result.stdout).not.toContain(planted);
  });

  it("catches a planted DATABASE_URL in .env.example without echoing it", () => {
    const planted = "postgres" + "ql://postgres:planted-pw-123@db.example.supabase.co:5432/postgres";
    const dir = makeRepo({ ".env.example": `${"DATABASE" + "_URL"}=${planted}\n` });
    const result = runScanner(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain("planted-pw-123");
  });

  it("scans app files when run from a subdirectory (path-prefix regression)", () => {
    const planted = "planted-service-role-value-1234567890";
    const dir = makeRepo({
      "Loop-App-2-codebase/src/config.ts": `export const x = 1;\n${"SUPABASE_SERVICE" + "_ROLE_KEY"}=${planted}\n`,
    });
    const result = runScanner(path.join(dir, "Loop-App-2-codebase"));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("config.ts:2");
    expect(result.stderr).not.toContain(planted);
  });

  it("passes placeholders, test fixtures, and localhost CI databases", () => {
    const dir = makeRepo({
      ".env.example":
        `${"VAPID_PRIVATE" + "_KEY"}=your-vapid-private-key\n${"DATABASE" + "_URL"}=postgres` +
        "ql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres\n",
      "ci.yml": `${"TEST_DATABASE" + "_URL"}: postgres` + "ql://loop_test:loop_test@localhost:5432/loop_test\n",
      "fixture.test.ts": `process.env.${"CRON" + "_SECRET"} = "test-cron-secret";\n`,
    });
    const result = runScanner(dir);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("ok");
  });
});
