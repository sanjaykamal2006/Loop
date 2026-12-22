import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Chat-only realtime guard (2026-12-22): the Supabase socket must
// exist only while an open chat room is mounted. The free plan's
// 200-connection wall counts every socket, so a stray `.channel(`
// in directory/home/chat-list/ride-details/drivers/notifications
// code silently reintroduces one socket per online student. This
// test fails the build if that happens.

const SRC = join(process.cwd(), "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry) ? [full] : [];
  });
}

describe("chat-only realtime", () => {
  it("the only .channel( call in src is the chat room", () => {
    const offenders = sourceFiles(SRC)
      .filter((file) => /\.channel\(/.test(readFileSync(file, "utf8")))
      .map((file) => relative(SRC, file));
    expect(offenders).toEqual(["components/chat/useChatRoom.ts"]);
  });

  it("supabase client disconnects when the last channel is removed", () => {
    const client = readFileSync(join(SRC, "lib/supabase.ts"), "utf8");
    expect(client).toContain("disconnectOnEmptyChannelsAfterMs: 0");
  });
});
