import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Live-database schema / RLS contract tests.
 *
 * These assertions encode the security and schema invariants that must hold
 * after every migration or RLS change.
 * In local dev without a test database, these are skipped unless you provide
 * TEST_DATABASE_URL. In CI, a PostgreSQL 17 service container applies all
 * migrations and runs this suite against TEST_DATABASE_URL.
 *
 * PostgreSQL 17+ compatible (pinned to postgres:17 in CI to match the
 * production Supabase PostgreSQL version).
 *
 * Run against a test/branch database, or read-only against production:
 *   PowerShell:  $env:TEST_DATABASE_URL="postgresql://..."; npm run test:db
 *   bash:        TEST_DATABASE_URL="postgresql://..." npm run test:db
 *
 * Deliberately NOT named DATABASE_URL so a stray production connection string
 * in the shell can never cause this suite to touch the wrong database.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

const EXPECTED_PUBLIC_TABLES = [
  "account_tombstones",
  "allowed_external_emails",
  "chat_read_state",
  "departure_reminder_log",
  "emergency_contacts",
  "expected_fares",
  "loop_bans",
  "loop_members",
  "loop_participants",
  "loops",
  "messages",
  "profile_contacts",
  "profiles",
  "push_subscriptions",
  "rate_limits",
  "ride_participation",
  "ride_waitlist",
  "route_alert_notifications",
  "route_alerts",
  "shared_driver_reports",
  "shared_driver_votes",
  "shared_trusted_drivers",
  "trust_events",
  "trust_warnings",
  "trusted_vehicles",
  "user_blocks",
  "user_notifications",
  "user_reports",
  "user_sanctions",
];

const EXPECTED_COLUMNS: Record<string, { name: string; type: string; nullable: string }[]> = {
  account_tombstones: [
    { name: "banned_loop_ids", type: "ARRAY", nullable: "NO" },
    { name: "blocked_by", type: "jsonb", nullable: "NO" },
    { name: "caps", type: "jsonb", nullable: "NO" },
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "email_hash", type: "text", nullable: "NO" },
    { name: "expires_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "reports_about", type: "jsonb", nullable: "NO" },
    { name: "shared_driver_report_ids", type: "ARRAY", nullable: "NO" },
    { name: "shared_driver_votes", type: "jsonb", nullable: "NO" },
    { name: "trust_state", type: "jsonb", nullable: "NO" },
  ],
  allowed_external_emails: [
    { name: "created_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "description", type: "text", nullable: "YES" },
    { name: "email", type: "text", nullable: "NO" },
  ],
  chat_read_state: [
    { name: "last_read_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "loop_id", type: "uuid", nullable: "NO" },
    { name: "user_id", type: "uuid", nullable: "NO" },
  ],
  departure_reminder_log: [
    { name: "kind", type: "text", nullable: "NO" },
    { name: "loop_id", type: "uuid", nullable: "NO" },
    { name: "sent_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "user_id", type: "uuid", nullable: "NO" },
  ],
  emergency_contacts: [
    { name: "created_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "name", type: "text", nullable: "NO" },
    { name: "phone", type: "text", nullable: "NO" },
    { name: "relation", type: "text", nullable: "YES" },
    { name: "updated_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "user_id", type: "uuid", nullable: "NO" },
  ],
  expected_fares: [
    { name: "created_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "expected_fare", type: "numeric", nullable: "NO" },
    { name: "from_location", type: "text", nullable: "NO" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "to_location", type: "text", nullable: "NO" },
    { name: "user_id", type: "uuid", nullable: "NO" },
    { name: "vehicle_type", type: "text", nullable: "YES" },
  ],
  loop_bans: [
    { name: "banned_by", type: "uuid", nullable: "YES" },
    { name: "created_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "loop_id", type: "uuid", nullable: "NO" },
    { name: "user_id", type: "uuid", nullable: "NO" },
  ],
  loop_members: [
    { name: "joined_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "phone_shared", type: "boolean", nullable: "NO" },
    { name: "phone_shared_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "loop_id", type: "uuid", nullable: "NO" },
    { name: "user_id", type: "uuid", nullable: "NO" },
  ],
  loop_participants: [
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "joined_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "loop_id", type: "uuid", nullable: "YES" },
    { name: "user_id", type: "uuid", nullable: "YES" },
  ],
  loops: [
    { name: "category", type: "text", nullable: "YES" },
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "creator_id", type: "uuid", nullable: "YES" },
    { name: "departure_set_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "departure_time", type: "timestamp with time zone", nullable: "NO" },
    { name: "destination", type: "text", nullable: "NO" },
    { name: "expires_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "gender_preference", type: "text", nullable: "NO" },
    { name: "host_edited_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "is_driver_offering", type: "boolean", nullable: "YES" },
    { name: "is_female_only", type: "boolean", nullable: "YES" },
    { name: "min_departure_time", type: "timestamp with time zone", nullable: "YES" },
    { name: "participants_limit", type: "integer", nullable: "NO" },
    { name: "phone_reset_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "purpose", type: "text", nullable: "YES" },
    { name: "start_point", type: "text", nullable: "YES" },
    { name: "start_time_type", type: "text", nullable: "YES" },
    { name: "status", type: "text", nullable: "NO" },
    { name: "status_changed_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "total_fare", type: "integer", nullable: "YES" },
    { name: "vehicle_type", type: "text", nullable: "YES" },
  ],
  messages: [
    { name: "content", type: "text", nullable: "NO" },
    { name: "created_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "edited_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "kind", type: "text", nullable: "NO" },
    { name: "loop_id", type: "uuid", nullable: "YES" },
    { name: "payload", type: "jsonb", nullable: "YES" },
    { name: "reactions", type: "jsonb", nullable: "YES" },
    { name: "user_id", type: "uuid", nullable: "YES" },
  ],
  profile_contacts: [
    { name: "phone_number", type: "text", nullable: "NO" },
    { name: "updated_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "user_id", type: "uuid", nullable: "NO" },
  ],
  profiles: [
    { name: "avatar_url", type: "text", nullable: "YES" },
    { name: "bio", type: "text", nullable: "YES" },
    { name: "display_name", type: "text", nullable: "YES" },
    { name: "gender", type: "text", nullable: "YES" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "is_student_verified", type: "boolean", nullable: "YES" },
    { name: "phone_number", type: "text", nullable: "YES" },
    { name: "reg_no", type: "text", nullable: "YES" },
    { name: "theme", type: "text", nullable: "YES" },
    { name: "updated_at", type: "timestamp with time zone", nullable: "NO" },
  ],
  push_subscriptions: [
    { name: "auth", type: "text", nullable: "NO" },
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "endpoint", type: "text", nullable: "NO" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "p256dh", type: "text", nullable: "NO" },
    { name: "updated_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "user_id", type: "uuid", nullable: "NO" },
  ],
  rate_limits: [
    { name: "count", type: "integer", nullable: "NO" },
    { name: "key", type: "text", nullable: "NO" },
    { name: "reset_at", type: "timestamp with time zone", nullable: "NO" },
  ],
  route_alert_notifications: [
    { name: "alert_id", type: "uuid", nullable: "NO" },
    { name: "loop_id", type: "uuid", nullable: "NO" },
    { name: "sent_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "user_id", type: "uuid", nullable: "NO" },
  ],
  route_alerts: [
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "from_location", type: "text", nullable: "NO" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "to_location", type: "text", nullable: "NO" },
    { name: "travel_date", type: "date", nullable: "NO" },
    { name: "user_id", type: "uuid", nullable: "NO" },
  ],
  shared_driver_reports: [
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "driver_id", type: "uuid", nullable: "YES" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "reason", type: "text", nullable: "YES" },
    { name: "reporter_id", type: "uuid", nullable: "YES" },
    { name: "resolution", type: "text", nullable: "YES" },
    { name: "resolved_at", type: "timestamp with time zone", nullable: "YES" },
  ],
  shared_driver_votes: [
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "driver_id", type: "uuid", nullable: "NO" },
    { name: "updated_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "vote", type: "smallint", nullable: "NO" },
    { name: "voter_id", type: "uuid", nullable: "NO" },
  ],
  shared_trusted_drivers: [
    { name: "added_by", type: "uuid", nullable: "YES" },
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "driver_name", type: "text", nullable: "NO" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "is_hidden", type: "boolean", nullable: "NO" },
    { name: "phone_normalized", type: "text", nullable: "YES" },
    { name: "phone_number", type: "text", nullable: "NO" },
    { name: "vehicle_type", type: "text", nullable: "NO" },
  ],
  user_blocks: [
    { name: "blocked_id", type: "uuid", nullable: "NO" },
    { name: "blocker_id", type: "uuid", nullable: "NO" },
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
  ],
  user_reports: [
    { name: "category", type: "text", nullable: "NO" },
    { name: "cluster_event_id", type: "uuid", nullable: "YES" },
    { name: "counted_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "loop_id", type: "uuid", nullable: "YES" },
    { name: "note", type: "text", nullable: "YES" },
    { name: "reported_id", type: "uuid", nullable: "NO" },
    { name: "reporter_id", type: "uuid", nullable: "YES" },
    { name: "resolution", type: "text", nullable: "YES" },
    { name: "resolved_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "withdrawn_at", type: "timestamp with time zone", nullable: "YES" },
  ],
  ride_participation: [
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "departure_time", type: "timestamp with time zone", nullable: "NO" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "joined_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "left_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "loop_id", type: "uuid", nullable: "YES" },
    { name: "role", type: "text", nullable: "NO" },
    { name: "user_id", type: "uuid", nullable: "NO" },
  ],
  ride_waitlist: [
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "loop_id", type: "uuid", nullable: "NO" },
    { name: "offer_expires_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "offered_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "resolved_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "status", type: "text", nullable: "NO" },
    { name: "user_id", type: "uuid", nullable: "NO" },
  ],
  trust_events: [
    { name: "actor_id", type: "uuid", nullable: "YES" },
    { name: "consumed_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "consumed_by_warning_id", type: "uuid", nullable: "YES" },
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "dedupe_key", type: "text", nullable: "NO" },
    { name: "expires_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "kind", type: "text", nullable: "NO" },
    { name: "loop_id", type: "uuid", nullable: "YES" },
    { name: "points", type: "integer", nullable: "NO" },
    { name: "retracted_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "subject_id", type: "uuid", nullable: "NO" },
  ],
  trust_warnings: [
    { name: "acknowledged_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "points_at_warning", type: "integer", nullable: "NO" },
    { name: "source_kinds", type: "ARRAY", nullable: "NO" },
    { name: "subject_id", type: "uuid", nullable: "NO" },
  ],
  user_notifications: [
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "dedupe_key", type: "text", nullable: "YES" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "kind", type: "text", nullable: "NO" },
    { name: "loop_id", type: "uuid", nullable: "YES" },
    { name: "payload", type: "jsonb", nullable: "NO" },
    { name: "push_attempts", type: "integer", nullable: "NO" },
    { name: "push_status", type: "text", nullable: "NO" },
    { name: "read_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "user_id", type: "uuid", nullable: "NO" },
  ],
  user_sanctions: [
    { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
    { name: "expires_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "kind", type: "text", nullable: "NO" },
    { name: "lifted_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "reason", type: "text", nullable: "YES" },
    { name: "user_id", type: "uuid", nullable: "NO" },
  ],
  trusted_vehicles: [
    { name: "created_at", type: "timestamp with time zone", nullable: "YES" },
    { name: "driver_name", type: "text", nullable: "NO" },
    { name: "expected_fare", type: "numeric", nullable: "YES" },
    { name: "from_location", type: "text", nullable: "YES" },
    { name: "id", type: "uuid", nullable: "NO" },
    { name: "phone_number", type: "text", nullable: "NO" },
    { name: "to_location", type: "text", nullable: "YES" },
    { name: "user_id", type: "uuid", nullable: "NO" },
    { name: "vehicle_type", type: "text", nullable: "NO" },
  ],
};

const EXPECTED_FOREIGN_KEYS = [
  { table: "chat_read_state", column: "loop_id", refSchema: "public", refTable: "loops", refColumn: "id", deleteRule: "CASCADE" },
  { table: "chat_read_state", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "departure_reminder_log", column: "loop_id", refSchema: "public", refTable: "loops", refColumn: "id", deleteRule: "CASCADE" },
  { table: "departure_reminder_log", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "emergency_contacts", column: "user_id", refSchema: "auth", refTable: "users", refColumn: "id", deleteRule: "CASCADE" },
  { table: "expected_fares", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "loop_bans", column: "banned_by", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "SET NULL" },
  { table: "loop_bans", column: "loop_id", refSchema: "public", refTable: "loops", refColumn: "id", deleteRule: "CASCADE" },
  { table: "loop_bans", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "loop_members", column: "loop_id", refSchema: "public", refTable: "loops", refColumn: "id", deleteRule: "CASCADE" },
  { table: "loop_members", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "loop_participants", column: "loop_id", refSchema: "public", refTable: "loops", refColumn: "id", deleteRule: "CASCADE" },
  { table: "loop_participants", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "loops", column: "creator_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "SET NULL" },
  { table: "messages", column: "loop_id", refSchema: "public", refTable: "loops", refColumn: "id", deleteRule: "CASCADE" },
  { table: "messages", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "SET NULL" },
  { table: "profile_contacts", column: "user_id", refSchema: "auth", refTable: "users", refColumn: "id", deleteRule: "CASCADE" },
  { table: "profiles", column: "id", refSchema: "auth", refTable: "users", refColumn: "id", deleteRule: "CASCADE" },
  { table: "push_subscriptions", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "route_alert_notifications", column: "alert_id", refSchema: "public", refTable: "route_alerts", refColumn: "id", deleteRule: "CASCADE" },
  { table: "route_alert_notifications", column: "loop_id", refSchema: "public", refTable: "loops", refColumn: "id", deleteRule: "CASCADE" },
  { table: "route_alert_notifications", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "route_alerts", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "shared_driver_reports", column: "driver_id", refSchema: "public", refTable: "shared_trusted_drivers", refColumn: "id", deleteRule: "SET NULL" },
  { table: "shared_driver_reports", column: "reporter_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "SET NULL" },
  { table: "shared_driver_votes", column: "driver_id", refSchema: "public", refTable: "shared_trusted_drivers", refColumn: "id", deleteRule: "CASCADE" },
  { table: "shared_driver_votes", column: "voter_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "shared_trusted_drivers", column: "added_by", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "SET NULL" },
  { table: "trusted_vehicles", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "user_blocks", column: "blocked_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "user_blocks", column: "blocker_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "user_reports", column: "loop_id", refSchema: "public", refTable: "loops", refColumn: "id", deleteRule: "SET NULL" },
  { table: "user_reports", column: "reported_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "user_reports", column: "reporter_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "SET NULL" },
  { table: "ride_participation", column: "loop_id", refSchema: "public", refTable: "loops", refColumn: "id", deleteRule: "SET NULL" },
  { table: "ride_participation", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "ride_waitlist", column: "loop_id", refSchema: "public", refTable: "loops", refColumn: "id", deleteRule: "CASCADE" },
  { table: "ride_waitlist", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "trust_events", column: "actor_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "SET NULL" },
  { table: "trust_events", column: "consumed_by_warning_id", refSchema: "public", refTable: "trust_warnings", refColumn: "id", deleteRule: "SET NULL" },
  { table: "trust_events", column: "loop_id", refSchema: "public", refTable: "loops", refColumn: "id", deleteRule: "SET NULL" },
  { table: "trust_events", column: "subject_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "trust_warnings", column: "subject_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "user_notifications", column: "loop_id", refSchema: "public", refTable: "loops", refColumn: "id", deleteRule: "SET NULL" },
  { table: "user_notifications", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "user_sanctions", column: "user_id", refSchema: "public", refTable: "profiles", refColumn: "id", deleteRule: "CASCADE" },
  { table: "user_reports", column: "cluster_event_id", refSchema: "public", refTable: "trust_events", refColumn: "id", deleteRule: "SET NULL" },
];


describe.skipIf(!hasDb)("database schema contract", () => {
  let sql: ReturnType<typeof postgres>;

  // Remote databases (Supabase pooler) can be slow on the first connection,
  // so allow generous time per query set.
  const DB_TIMEOUT_MS = 30_000;

  beforeAll(() => {
    const isLocal = /localhost|127\.0\.0\.1/.test(TEST_DATABASE_URL as string);
    sql = postgres(TEST_DATABASE_URL as string, {
      max: 1,
      // Supabase's transaction-mode pooler does not support prepared statements.
      prepare: false,
      ssl: isLocal ? false : "require",
      connect_timeout: 20,
    });
  });

  afterAll(async () => {
    await sql?.end({ timeout: 5 });
  });

  it("exposes exactly the expected public tables", async () => {
    const rows = await sql<{ tablename: string }[]>`
      select tablename from pg_tables where schemaname = 'public' order by tablename
    `;
    expect(rows.map((r) => r.tablename)).toEqual(EXPECTED_PUBLIC_TABLES);
  }, DB_TIMEOUT_MS);

  it("matches production schema columns, data types, and nullability across all tables", async () => {
    const rows = await sql<{ table_name: string; column_name: string; data_type: string; is_nullable: string }[]>`
      select table_name, column_name, data_type, is_nullable
      from information_schema.columns
      where table_schema = 'public'
      order by table_name, column_name
    `;

    const actualMap = new Map<string, { type: string; nullable: string }>();
    for (const r of rows) {
      actualMap.set(`${r.table_name}.${r.column_name}`, { type: r.data_type, nullable: r.is_nullable });
    }

    // Verify every expected column matches exactly
    for (const [table, cols] of Object.entries(EXPECTED_COLUMNS)) {
      for (const expected of cols) {
        const actual = actualMap.get(`${table}.${expected.name}`);
        expect(actual, `Missing column ${table}.${expected.name}`).toBeDefined();
        expect(actual?.type, `Type mismatch on ${table}.${expected.name}`).toBe(expected.type);
        expect(actual?.nullable, `Nullability mismatch on ${table}.${expected.name}`).toBe(expected.nullable);
      }
    }

    // Verify total column count matches production
    const totalExpectedColumns = Object.values(EXPECTED_COLUMNS).reduce((sum, c) => sum + c.length, 0);
    expect(rows.length).toBe(totalExpectedColumns);
  }, DB_TIMEOUT_MS);

  it("matches primary key constraints across all public tables", async () => {
    const pks = await sql<{ table_name: string; column_name: string }[]>`
      select tc.table_name, kcu.column_name
      from information_schema.table_constraints tc
      join information_schema.key_column_usage kcu
        on tc.constraint_name = kcu.constraint_name and tc.table_schema = kcu.table_schema
      where tc.table_schema = 'public' and tc.constraint_type = 'PRIMARY KEY'
      order by tc.table_name, kcu.column_name
    `;

    const pkTables = [...new Set(pks.map((p) => p.table_name))].sort();
    expect(pkTables).toEqual(EXPECTED_PUBLIC_TABLES);
  }, DB_TIMEOUT_MS);

  it("enforces referential constraints matching production foreign keys", async () => {
    const fks = await sql<{
      table_name: string;
      column_name: string;
      foreign_table_schema: string;
      foreign_table_name: string;
      foreign_column_name: string;
      delete_rule: string;
    }[]>`
      select
        rel.relname as table_name,
        att.attname as column_name,
        f_nsp.nspname as foreign_table_schema,
        f_rel.relname as foreign_table_name,
        f_att.attname as foreign_column_name,
        case con.confdeltype
          when 'a' then 'NO ACTION'
          when 'r' then 'RESTRICT'
          when 'c' then 'CASCADE'
          when 'n' then 'SET NULL'
          when 'd' then 'SET DEFAULT'
        end as delete_rule
      from pg_constraint con
      join pg_class rel on rel.oid = con.conrelid
      join pg_namespace nsp on nsp.oid = rel.relnamespace
      join pg_attribute att on att.attrelid = con.conrelid and att.attnum = any(con.conkey)
      join pg_class f_rel on f_rel.oid = con.confrelid
      join pg_namespace f_nsp on f_nsp.oid = f_rel.relnamespace
      join pg_attribute f_att on f_att.attrelid = con.confrelid and f_att.attnum = any(con.confkey)
      where con.contype = 'f' and nsp.nspname = 'public'
      order by rel.relname, att.attname, con.conname
    `;

    // 1. Assert exact total foreign key count matches production (all FKs across all schemas)
    expect(fks.length, `Expected exactly ${EXPECTED_FOREIGN_KEYS.length} foreign keys, received ${fks.length}`).toBe(EXPECTED_FOREIGN_KEYS.length);

    // 2. Assert every expected foreign key matches full 6-tuple: table, column, refSchema, refTable, refColumn, deleteRule
    for (const expFk of EXPECTED_FOREIGN_KEYS) {
      const match = fks.find(
        (f) =>
          f.table_name === expFk.table &&
          f.column_name === expFk.column &&
          f.foreign_table_schema === expFk.refSchema &&
          f.foreign_table_name === expFk.refTable &&
          f.foreign_column_name === expFk.refColumn &&
          f.delete_rule === expFk.deleteRule,
      );
      expect(
        match,
        `Missing or mismatched FK: ${expFk.table}.${expFk.column} -> ${expFk.refSchema}.${expFk.refTable}.${expFk.refColumn} [${expFk.deleteRule}]`,
      ).toBeDefined();
    }
  }, DB_TIMEOUT_MS);


  it("enables row level security on every public table", async () => {
    const rows = await sql<{ relname: string; relrowsecurity: boolean }[]>`
      select c.relname, c.relrowsecurity
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
    `;
    expect(rows.length).toBe(EXPECTED_PUBLIC_TABLES.length);
    const withoutRls = rows.filter((r) => !r.relrowsecurity).map((r) => r.relname);
    expect(withoutRls).toEqual([]);
  }, DB_TIMEOUT_MS);

  it("defines at least one RLS policy for every client-visible public table", async () => {
    const rows = await sql<{ tablename: string; policy_count: number }[]>`
      select c.relname as tablename, count(p.polname)::int as policy_count
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      left join pg_policy p on p.polrelid = c.oid
      where n.nspname = 'public' and c.relkind = 'r'
      group by c.relname
    `;
    expect(EXPECTED_PUBLIC_TABLES.length).toBe(29);
    expect(rows.length).toBe(29);
    // 62 public policies after 20261133-20261137 (56 + 6 select-own trust/waitlist
    // + 5 trust; 20261136/20261137 add no public tables or policies; the
    // dedupe logs and tombstones have none).
    expect(rows.reduce((sum, r) => sum + r.policy_count, 0)).toBe(62);
    // rate_limits, account_tombstones and the reminder/alert dedupe
    // logs are service-role-only: RLS is enabled, but the intentional
    // absence of policies denies every client role.
    const serviceOnly = [
      "rate_limits",
      "account_tombstones",
      "departure_reminder_log",
      "route_alert_notifications",
    ];
    const withoutPolicies = rows
      .filter((r) => !serviceOnly.includes(r.tablename) && r.policy_count === 0)
      .map((r) => r.tablename);
    expect(withoutPolicies).toEqual([]);
    for (const table of serviceOnly) {
      expect(rows.find((r) => r.tablename === table)?.policy_count).toBe(0);
    }
  }, DB_TIMEOUT_MS);

  it("enforces the shared rate limiter atomically and hides it from clients", async () => {
    const key = `contract:${Date.now()}`;
    const first = await sql<{ allowed: boolean; count: number; remaining: number; reset_in_seconds: number }[]>`
      select * from public.check_rate_limit(${key}, 2, 60000)
    `;
    const second = await sql<{ allowed: boolean; count: number; remaining: number }[]>`
      select * from public.check_rate_limit(${key}, 2, 60000)
    `;
    const third = await sql<{ allowed: boolean; count: number; remaining: number }[]>`
      select * from public.check_rate_limit(${key}, 2, 60000)
    `;

    expect(first[0]).toMatchObject({ allowed: true, count: 1, remaining: 1 });
    expect(second[0]).toMatchObject({ allowed: true, count: 2, remaining: 0 });
    expect(third[0]).toMatchObject({ allowed: false, count: 3, remaining: 0 });
    expect(first[0].reset_in_seconds).toBeGreaterThan(0);

    const privileges = await sql<{ anon_table: boolean; anon_fn: boolean; service_fn: boolean }[]>`
      select
        has_table_privilege('anon', 'public.rate_limits', 'SELECT') as anon_table,
        has_function_privilege('anon', 'public.check_rate_limit(text, integer, integer)', 'EXECUTE') as anon_fn,
        has_function_privilege('service_role', 'public.check_rate_limit(text, integer, integer)', 'EXECUTE') as service_fn
    `;
    expect(privileges[0]).toEqual({ anon_table: false, anon_fn: false, service_fn: true });
  }, DB_TIMEOUT_MS);

  it("uses only the initplan-optimised (select auth.uid()) form in policies", async () => {
    const rows = await sql<{ tablename: string; policyname: string; qual: string | null }[]>`
      select tablename, policyname, qual from pg_policies where schemaname = 'public'
    `;
    expect(rows.length).toBeGreaterThan(0);
    const bare = rows
      .filter((r) => r.qual && /auth\.uid\(\)/i.test(r.qual))
      .filter((r) => !/select\s+auth\.uid\(\)/i.test(r.qual as string))
      .map((r) => `${r.tablename}.${r.policyname}`);
    expect(bare).toEqual([]);
  }, DB_TIMEOUT_MS);

  it("keeps messages.user_id nullable with ON DELETE SET NULL", async () => {
    const [nullable] = await sql<{ is_nullable: string }[]>`
      select is_nullable from information_schema.columns
      where table_schema = 'public' and table_name = 'messages' and column_name = 'user_id'
    `;
    expect(nullable?.is_nullable).toBe("YES");

    const rules = await sql<{ delete_rule: string }[]>`
      select
        case con.confdeltype
          when 'a' then 'NO ACTION'
          when 'r' then 'RESTRICT'
          when 'c' then 'CASCADE'
          when 'n' then 'SET NULL'
          when 'd' then 'SET DEFAULT'
        end as delete_rule
      from pg_constraint con
      join pg_class rel on rel.oid = con.conrelid
      join pg_namespace nsp on nsp.oid = rel.relnamespace
      join pg_attribute att on att.attrelid = con.conrelid and att.attnum = any(con.conkey)
      where con.contype = 'f' and nsp.nspname = 'public'
        and rel.relname = 'messages'
        and att.attname = 'user_id'
    `;
    expect(rules.map((r) => r.delete_rule)).toEqual(["SET NULL"]);

  }, DB_TIMEOUT_MS);

  it("behaviorally enforces RLS: user A cannot read or mutate user B private emergency contacts", async () => {
    const userA = "11111111-1111-1111-1111-111111111111";
    const userB = "22222222-2222-2222-2222-222222222222";

    await sql.begin(async (tx) => {
      // Seed dummy users in auth.users
      await tx`
        INSERT INTO auth.users (id, email)
        VALUES (${userA}, 'usera@vitapstudent.ac.in'), (${userB}, 'userb@vitapstudent.ac.in')
        ON CONFLICT (id) DO NOTHING
      `;

      // Set auth context to User B
      await tx`SELECT set_config('request.jwt.claim.sub', ${userB}, true)`;
      await tx`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`;
      await tx`SET LOCAL ROLE authenticated`;

      const [inserted] = await tx<{ id: string }[]>`
        INSERT INTO public.emergency_contacts (user_id, name, phone, relation)
        VALUES (${userB}, 'User B Contact', '9999988888', 'Parent')
        RETURNING id
      `;
      expect(inserted?.id).toBeDefined();

      // Switch context to User A
      await tx`SELECT set_config('request.jwt.claim.sub', ${userA}, true)`;

      // User A cannot SELECT User B's emergency contact
      const visible = await tx`
        SELECT * FROM public.emergency_contacts WHERE id = ${inserted.id}
      `;
      expect(visible.length).toBe(0);

      // User A cannot UPDATE User B's emergency contact
      const updated = await tx`
        UPDATE public.emergency_contacts SET name = 'Attacker' WHERE id = ${inserted.id} RETURNING id
      `;
      expect(updated.length).toBe(0);

      // User A cannot DELETE User B's emergency contact
      const deleted = await tx`
        DELETE FROM public.emergency_contacts WHERE id = ${inserted.id} RETURNING id
      `;
      expect(deleted.length).toBe(0);

      // Always abort transaction so DB state remains untouched
      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  it("behaviorally enforces account deletion and message anonymisation (user_id -> NULL)", async () => {
    const testUserId = "33333333-3333-3333-3333-333333333333";
    const testLoopId = "44444444-4444-4444-4444-444444444444";
    const testMsgId = "55555555-5555-5555-5555-555555555555";
    const attackerId = "66666666-6666-6666-6666-666666666666";

    await sql.begin(async (tx) => {
      // 1. Seed user in auth.users and public.profiles
      await tx`
        INSERT INTO auth.users (id, email)
        VALUES (${testUserId}, 'del_test@vitapstudent.ac.in')
        ON CONFLICT (id) DO NOTHING
      `;
      await tx`
        INSERT INTO public.profiles (id, display_name, phone_number, gender)
        VALUES (${testUserId}, 'Delete Test User', '+919999900000', 'other')
        ON CONFLICT (id) DO NOTHING
      `;

      // 2. Create loop created by this user
      await tx`
        INSERT INTO public.loops (id, creator_id, destination, participants_limit, status, gender_preference, expires_at)
        VALUES (${testLoopId}, ${testUserId}, 'Vijayawada Station', 4, 'open', 'any', now() + interval '2 hours')
        ON CONFLICT (id) DO NOTHING
      `;


      // 3. Create message sent by this user in that loop
      await tx`
        INSERT INTO public.messages (id, loop_id, user_id, content)
        VALUES (${testMsgId}, ${testLoopId}, ${testUserId}, 'Hello from delete test!')
        ON CONFLICT (id) DO NOTHING
      `;

      // 4. Delete the profile - simulates account deletion trigger / ON DELETE SET NULL
      await tx`DELETE FROM public.profiles WHERE id = ${testUserId}`;

      // 5. Assert loop survived with creator_id = NULL
      const [loop] = await tx<{ creator_id: string | null }[]>`
        SELECT creator_id FROM public.loops WHERE id = ${testLoopId}
      `;
      expect(loop).toBeDefined();
      expect(loop.creator_id).toBeNull();

      // 6. Assert message survived with user_id = NULL and the body scrubbed by
      //    trg_scrub_user_message_content (true-erasure privacy guarantee).
      const [msg] = await tx<{ user_id: string | null; content: string }[]>`
        SELECT user_id, content FROM public.messages WHERE id = ${testMsgId}
      `;
      expect(msg).toBeDefined();
      expect(msg.content).toBe("[Message removed: account deleted]");
      expect(msg.user_id).toBeNull();

      // 7. Verify the trigger STILL prevents transferring to another active user
      await tx`
        INSERT INTO auth.users (id, email)
        VALUES (${attackerId}, 'attacker@vitapstudent.ac.in')
        ON CONFLICT (id) DO NOTHING
      `;
      await tx`
        INSERT INTO public.profiles (id, display_name, phone_number, gender)
        VALUES (${attackerId}, 'Attacker', '+919999911111', 'other')
        ON CONFLICT (id) DO NOTHING
      `;

      let updateThrew = false;
      try {
        await tx`UPDATE public.messages SET user_id = ${attackerId} WHERE id = ${testMsgId}`;
      } catch (err: unknown) {
        updateThrew = true;
        expect((err as Error).message).toMatch(/Cannot alter message sender/i);
      }
      expect(updateThrew, "Expected spoofing message user_id to raise exception").toBe(true);

      // Always abort transaction so DB state remains untouched
      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  it("matches production CHECK constraints across public tables", async () => {
    const checks = await sql<{ conname: string; table_name: string }[]>`
      select con.conname, rel.relname as table_name
      from pg_constraint con
      join pg_class rel on rel.oid = con.conrelid
      join pg_namespace nsp on nsp.oid = rel.relnamespace
      where con.contype = 'c' and nsp.nspname = 'public'
      order by rel.relname, con.conname
    `;

    const expectedChecks = [
      { conname: "check_account_tombstones_email_hash", table_name: "account_tombstones" },
      { conname: "check_account_tombstones_driver_votes", table_name: "account_tombstones" },
      { conname: "check_account_tombstones_blocked_by", table_name: "account_tombstones" },
      { conname: "check_account_tombstones_reports_about", table_name: "account_tombstones" },
      { conname: "check_email_clean", table_name: "allowed_external_emails" },
      { conname: "check_expected_fares_fare_range", table_name: "expected_fares" },
      { conname: "check_expected_fares_locations_len", table_name: "expected_fares" },
      { conname: "check_expected_fares_vehicle_type", table_name: "expected_fares" },
      { conname: "check_loops_expires_bounded", table_name: "loops" },
      { conname: "check_loops_status_valid", table_name: "loops" },
      { conname: "check_emergency_contact_name_len", table_name: "emergency_contacts" },
      { conname: "check_emergency_contact_phone_len", table_name: "emergency_contacts" },
      { conname: "messages_content_length", table_name: "messages" },
      { conname: "messages_kind_check", table_name: "messages" },
      { conname: "messages_payload_object_check", table_name: "messages" },
      { conname: "check_profiles_bio_len", table_name: "profiles" },
      { conname: "check_profiles_display_name_len", table_name: "profiles" },
      { conname: "check_profiles_gender_valid", table_name: "profiles" },
      { conname: "check_profiles_avatar_url_own_storage", table_name: "profiles" },
      { conname: "check_profiles_display_name_nonempty", table_name: "profiles" },
      { conname: "check_push_endpoint_allowlist", table_name: "push_subscriptions" },
      { conname: "rate_limits_count_check", table_name: "rate_limits" },
      { conname: "check_driver_name_len", table_name: "trusted_vehicles" },
      { conname: "check_phone_number_len", table_name: "trusted_vehicles" },
      { conname: "trusted_vehicles_vehicle_type_check", table_name: "trusted_vehicles" },
      { conname: "check_emergency_contact_relation_len", table_name: "emergency_contacts" },
      { conname: "check_loops_category_len", table_name: "loops" },
      { conname: "check_loops_departure_within_62d", table_name: "loops" },
      { conname: "check_loops_destination_len", table_name: "loops" },
      { conname: "check_loops_expires_within_62d", table_name: "loops" },
      { conname: "check_loops_gender_preference_len", table_name: "loops" },
      { conname: "check_loops_purpose_len", table_name: "loops" },
      { conname: "check_loops_start_point_len", table_name: "loops" },
      { conname: "check_loops_start_time_type_len", table_name: "loops" },
      { conname: "check_loops_vehicle_type_len", table_name: "loops" },
      { conname: "check_messages_reactions_size", table_name: "messages" },
      { conname: "check_profile_contacts_phone_format", table_name: "profile_contacts" },
      { conname: "check_profile_contacts_indian_mobile", table_name: "profile_contacts" },
      { conname: "check_profiles_reg_no_len", table_name: "profiles" },
      { conname: "check_profiles_theme_valid", table_name: "profiles" },
      { conname: "check_push_subscription_keys_len", table_name: "push_subscriptions" },
      { conname: "check_trusted_vehicles_expected_fare_range", table_name: "trusted_vehicles" },
      { conname: "check_trusted_vehicles_locations_len", table_name: "trusted_vehicles" },
      { conname: "check_shared_driver_reports_reason_len", table_name: "shared_driver_reports" },
      { conname: "check_shared_driver_votes_vote", table_name: "shared_driver_votes" },
      { conname: "check_shared_drivers_name_len", table_name: "shared_trusted_drivers" },
      { conname: "check_shared_drivers_phone_format", table_name: "shared_trusted_drivers" },
      { conname: "check_shared_drivers_vehicle_type", table_name: "shared_trusted_drivers" },
      { conname: "check_loops_broadcast_no_pii", table_name: "loops" },
      { conname: "check_expected_fares_broadcast_no_pii", table_name: "expected_fares" },
      { conname: "check_route_alerts_from_len", table_name: "route_alerts" },
      { conname: "check_route_alerts_to_len", table_name: "route_alerts" },
      { conname: "check_route_alerts_route_differs", table_name: "route_alerts" },
      { conname: "check_departure_reminder_log_kind", table_name: "departure_reminder_log" },
      { conname: "check_user_reports_category", table_name: "user_reports" },
      { conname: "check_user_reports_note_len", table_name: "user_reports" },
      { conname: "check_user_reports_not_self", table_name: "user_reports" },
      { conname: "check_user_blocks_not_self", table_name: "user_blocks" },
      { conname: "check_user_reports_resolution", table_name: "user_reports" },
      { conname: "check_shared_driver_reports_resolution", table_name: "shared_driver_reports" },
      { conname: "check_account_tombstones_trust_state", table_name: "account_tombstones" },
      { conname: "check_profiles_name_bio_no_pii", table_name: "profiles" },
      { conname: "ride_participation_role_check", table_name: "ride_participation" },
      { conname: "ride_waitlist_status_check", table_name: "ride_waitlist" },
      { conname: "trust_events_kind_check", table_name: "trust_events" },
      { conname: "trust_events_points_check", table_name: "trust_events" },
      { conname: "trust_warnings_points_at_warning_check", table_name: "trust_warnings" },
      { conname: "user_notifications_kind_check", table_name: "user_notifications" },
      { conname: "user_notifications_push_status_check", table_name: "user_notifications" },
      { conname: "user_sanctions_kind_check", table_name: "user_sanctions" },
    ];

    expect(checks.length).toBe(expectedChecks.length);
    for (const exp of expectedChecks) {
      const match = checks.find((c) => c.conname === exp.conname && c.table_name === exp.table_name);
      expect(match, `Missing check constraint ${exp.table_name}.${exp.conname}`).toBeDefined();
    }
  }, DB_TIMEOUT_MS);

  it("matches production UNIQUE constraints across public tables", async () => {
    const uniques = await sql<{ conname: string; table_name: string }[]>`
      select con.conname, rel.relname as table_name
      from pg_constraint con
      join pg_class rel on rel.oid = con.conrelid
      join pg_namespace nsp on nsp.oid = rel.relnamespace
      where con.contype = 'u' and nsp.nspname = 'public'
      order by rel.relname, con.conname
    `;

    const expectedUniques = [
      { conname: "loop_participants_loop_id_user_id_key", table_name: "loop_participants" },
      { conname: "push_subscriptions_endpoint_key", table_name: "push_subscriptions" },
      { conname: "shared_driver_reports_driver_reporter_key", table_name: "shared_driver_reports" },
      { conname: "shared_trusted_drivers_phone_normalized_key", table_name: "shared_trusted_drivers" },
      { conname: "trust_events_dedupe_key_key", table_name: "trust_events" },
      { conname: "user_notifications_dedupe_key_key", table_name: "user_notifications" },
    ];

    expect(uniques.length).toBe(expectedUniques.length);
    for (const exp of expectedUniques) {
      const match = uniques.find((u) => u.conname === exp.conname && u.table_name === exp.table_name);
      expect(match, `Missing unique constraint ${exp.table_name}.${exp.conname}`).toBeDefined();
    }
  }, DB_TIMEOUT_MS);

  it("matches production triggers across public tables", async () => {
    const triggers = await sql<{ trigger_name: string; table_name: string; function_name: string }[]>`
      select
        tg.tgname as trigger_name,
        rel.relname as table_name,
        proc.proname as function_name
      from pg_trigger tg
      join pg_class rel on rel.oid = tg.tgrelid
      join pg_namespace nsp on nsp.oid = rel.relnamespace
      join pg_proc proc on proc.oid = tg.tgfoid
      where not tg.tgisinternal and nsp.nspname = 'public'
      order by rel.relname, tg.tgname
    `;

    const expectedTriggers = [
      { trigger_name: "trg_check_emergency_contacts_limit", table_name: "emergency_contacts", function_name: "check_emergency_contacts_limit" },
      { trigger_name: "trg_expected_fares_cap", table_name: "expected_fares", function_name: "enforce_expected_fares_cap" },
      { trigger_name: "trg_force_server_timestamp", table_name: "expected_fares", function_name: "force_server_timestamp" },
      { trigger_name: "trg_check_loop_capacity", table_name: "loop_members", function_name: "check_loop_capacity" },
      { trigger_name: "trg_force_server_timestamp", table_name: "loop_members", function_name: "force_server_timestamp" },
      { trigger_name: "trg_join_rate_cap", table_name: "loop_members", function_name: "enforce_join_rate_cap" },
      { trigger_name: "trg_auto_add_creator_to_loop_members", table_name: "loops", function_name: "auto_add_creator_to_loop_members" },
      { trigger_name: "trg_check_active_loops_quota", table_name: "loops", function_name: "check_active_loops_quota" },
      { trigger_name: "trg_loop_rate_cap", table_name: "loops", function_name: "enforce_loop_rate_cap" },
      { trigger_name: "trg_force_server_timestamp", table_name: "loops", function_name: "force_server_timestamp" },
      { trigger_name: "trg_guard_female_only_flip", table_name: "loops", function_name: "guard_female_only_flip" },
      { trigger_name: "trg_guard_female_only_reactivation", table_name: "loops", function_name: "guard_female_only_reactivation" },
      { trigger_name: "trg_guard_loops_lifecycle", table_name: "loops", function_name: "guard_loops_lifecycle" },
      { trigger_name: "trg_protect_message_updates", table_name: "messages", function_name: "protect_message_updates" },
      { trigger_name: "trg_message_rate_cap", table_name: "messages", function_name: "enforce_message_rate_cap" },
      { trigger_name: "trg_force_server_timestamp", table_name: "messages", function_name: "force_server_timestamp" },
      { trigger_name: "trg_delete_user_avatars", table_name: "profiles", function_name: "delete_user_avatars" },
      { trigger_name: "trg_protect_profile_updates", table_name: "profiles", function_name: "protect_profile_updates" },
      { trigger_name: "trg_scrub_user_message_content", table_name: "profiles", function_name: "scrub_user_message_content" },
      { trigger_name: "trg_force_profile_phone_null", table_name: "profiles", function_name: "force_profile_phone_null" },
      { trigger_name: "trg_push_subscription_cap", table_name: "push_subscriptions", function_name: "enforce_push_subscription_cap" },
      { trigger_name: "trg_capture_tombstone_on_profile_delete", table_name: "profiles", function_name: "capture_tombstone_on_profile_delete" },
      { trigger_name: "trg_restore_tombstone_on_profile_insert", table_name: "profiles", function_name: "restore_tombstone_on_profile_insert" },
      { trigger_name: "trg_auto_ban_removed_member", table_name: "loop_members", function_name: "auto_ban_removed_member" },
      { trigger_name: "trg_guard_message_insert", table_name: "messages", function_name: "guard_message_insert" },
      { trigger_name: "trg_trusted_vehicles_cap", table_name: "trusted_vehicles", function_name: "enforce_trusted_vehicles_cap" },
      { trigger_name: "trg_guard_loop_member_update", table_name: "loop_members", function_name: "guard_loop_member_update" },
      { trigger_name: "trg_guard_shared_drivers_write", table_name: "shared_trusted_drivers", function_name: "guard_shared_driver_write" },
      { trigger_name: "trg_guard_shared_driver_votes_write", table_name: "shared_driver_votes", function_name: "guard_shared_driver_write" },
      { trigger_name: "trg_guard_shared_driver_reports_write", table_name: "shared_driver_reports", function_name: "guard_shared_driver_write" },
      { trigger_name: "trg_reset_phone_consent_on_schedule_change", table_name: "loops", function_name: "reset_phone_consent_on_schedule_change" },
      { trigger_name: "trg_guard_shared_driver_delete", table_name: "shared_trusted_drivers", function_name: "guard_shared_driver_delete" },
      { trigger_name: "trg_scrub_driver_reports_on_profile_delete", table_name: "profiles", function_name: "scrub_driver_reports_on_profile_delete" },
      { trigger_name: "trg_guard_loop_ban_insert", table_name: "loop_bans", function_name: "guard_loop_ban_insert" },
      { trigger_name: "trg_hide_reported_shared_driver", table_name: "shared_driver_reports", function_name: "hide_reported_shared_driver" },
      { trigger_name: "trg_guard_loop_member_protections", table_name: "loops", function_name: "guard_loop_member_protections" },
      { trigger_name: "trg_reset_phone_consent_on_route_change", table_name: "loops", function_name: "reset_phone_consent_on_schedule_change" },
      { trigger_name: "trg_guard_route_alert_write", table_name: "route_alerts", function_name: "guard_route_alert_write" },
      { trigger_name: "trg_guard_user_report_insert", table_name: "user_reports", function_name: "guard_user_report_insert" },
      { trigger_name: "trg_guard_user_block_insert", table_name: "user_blocks", function_name: "guard_user_block_insert" },
      { trigger_name: "trg_guard_blocked_join", table_name: "loop_members", function_name: "guard_blocked_join" },
      { trigger_name: "trg_force_user_report_open", table_name: "user_reports", function_name: "force_report_open" },
      { trigger_name: "trg_force_driver_report_open", table_name: "shared_driver_reports", function_name: "force_report_open" },
      { trigger_name: "trg_guard_sanctioned_write", table_name: "expected_fares", function_name: "guard_sanctioned_write" },
      { trigger_name: "trg_guard_sanctioned_write", table_name: "loop_members", function_name: "guard_sanctioned_write" },
      { trigger_name: "trg_promote_waitlist_on_leave", table_name: "loop_members", function_name: "promote_waitlist_on_change" },
      { trigger_name: "trg_record_participation_join", table_name: "loop_members", function_name: "record_participation" },
      { trigger_name: "trg_record_participation_leave", table_name: "loop_members", function_name: "record_participation" },
      { trigger_name: "trg_resolve_waitlist_on_join", table_name: "loop_members", function_name: "resolve_waitlist_on_join" },
      { trigger_name: "trg_award_late_cancel_point", table_name: "loops", function_name: "award_late_cancel_point" },
      { trigger_name: "trg_guard_sanctioned_write", table_name: "loops", function_name: "guard_sanctioned_write" },
      { trigger_name: "trg_promote_waitlist_on_capacity", table_name: "loops", function_name: "promote_waitlist_on_change" },
      { trigger_name: "trg_record_participation_loop", table_name: "loops", function_name: "record_participation" },
      { trigger_name: "trg_sync_participation_departure", table_name: "loops", function_name: "sync_participation_departure" },
      { trigger_name: "trg_track_loop_departure", table_name: "loops", function_name: "track_loop_departure" },
      { trigger_name: "trg_guard_sanctioned_write", table_name: "messages", function_name: "guard_sanctioned_write" },
      { trigger_name: "trg_guard_sanctioned_write", table_name: "route_alerts", function_name: "guard_sanctioned_write" },
      { trigger_name: "trg_guard_sanctioned_write", table_name: "shared_driver_reports", function_name: "guard_sanctioned_write" },
      { trigger_name: "trg_guard_sanctioned_write", table_name: "shared_driver_votes", function_name: "guard_sanctioned_write" },
      { trigger_name: "trg_guard_sanctioned_write", table_name: "shared_trusted_drivers", function_name: "guard_sanctioned_write" },
      { trigger_name: "trg_guard_sanctioned_write", table_name: "trusted_vehicles", function_name: "guard_sanctioned_write" },
      { trigger_name: "trg_track_max_departure", table_name: "loops", function_name: "track_max_departure" },
      { trigger_name: "trg_restore_driver_phone_history", table_name: "shared_trusted_drivers", function_name: "restore_driver_phone_history" },
      { trigger_name: "trg_guard_terminal_schedule", table_name: "loops", function_name: "guard_terminal_schedule" },
      { trigger_name: "trg_award_terminal_late_point", table_name: "loops", function_name: "award_terminal_late_point" },
      { trigger_name: "trg_guard_phone_sharing_consent", table_name: "loop_members", function_name: "guard_phone_sharing_consent" },
      { trigger_name: "trg_stamp_host_edit", table_name: "loops", function_name: "stamp_host_edit" },
      { trigger_name: "trg_guard_message_kind", table_name: "messages", function_name: "guard_message_kind" },
      { trigger_name: "trg_guard_profile_contact_claim", table_name: "profile_contacts", function_name: "guard_profile_contact_claim" },
    ];

    expect(triggers.length).toBe(expectedTriggers.length);
    for (const exp of expectedTriggers) {
      const match = triggers.find((t) => t.trigger_name === exp.trigger_name && t.table_name === exp.table_name);
      expect(match, `Missing trigger ${exp.table_name}.${exp.trigger_name}`).toBeDefined();
    }
  }, DB_TIMEOUT_MS);

  it("matches production indexes and composite definitions across public tables", async () => {
    const indexes = await sql<{ tablename: string; indexname: string; indexdef: string }[]>`
      select tablename, indexname, indexdef
      from pg_indexes
      where schemaname = 'public'
      order by tablename, indexname
    `;

    const expectedIndexes = [
      { tablename: "account_tombstones", indexname: "account_tombstones_pkey", isUnique: true, columns: ["email_hash"] },
      { tablename: "account_tombstones", indexname: "idx_account_tombstones_expires_at", isUnique: false, columns: ["expires_at"] },
      { tablename: "allowed_external_emails", indexname: "allowed_external_emails_pkey", isUnique: true, columns: ["email"] },
      { tablename: "chat_read_state", indexname: "chat_read_state_loop_idx", isUnique: false, columns: ["loop_id"] },
      { tablename: "chat_read_state", indexname: "chat_read_state_pkey", isUnique: true, columns: ["user_id", "loop_id"] },
      { tablename: "emergency_contacts", indexname: "emergency_contacts_pkey", isUnique: true, columns: ["id"] },
      { tablename: "emergency_contacts", indexname: "idx_emergency_contacts_user_id", isUnique: false, columns: ["user_id"] },
      { tablename: "expected_fares", indexname: "expected_fares_pkey", isUnique: true, columns: ["id"] },
      { tablename: "expected_fares", indexname: "idx_expected_fares_user_id", isUnique: false, columns: ["user_id"] },
      { tablename: "loop_bans", indexname: "idx_loop_bans_banned_by", isUnique: false, columns: ["banned_by"] },
      { tablename: "loop_bans", indexname: "idx_loop_bans_user_id", isUnique: false, columns: ["user_id"] },
      { tablename: "loop_bans", indexname: "loop_bans_pkey", isUnique: true, columns: ["loop_id", "user_id"] },
      { tablename: "loop_members", indexname: "idx_loop_members_loop_id", isUnique: false, columns: ["loop_id"] },
      { tablename: "loop_members", indexname: "idx_loop_members_user_id", isUnique: false, columns: ["user_id"] },
      { tablename: "loop_members", indexname: "loop_members_pkey", isUnique: true, columns: ["loop_id", "user_id"] },
      { tablename: "loop_participants", indexname: "idx_loop_participants_user_id", isUnique: false, columns: ["user_id"] },
      { tablename: "loop_participants", indexname: "loop_participants_loop_id_user_id_key", isUnique: true, columns: ["loop_id", "user_id"] },
      { tablename: "loop_participants", indexname: "loop_participants_pkey", isUnique: true, columns: ["id"] },
      { tablename: "loops", indexname: "idx_loops_creator_id", isUnique: false, columns: ["creator_id"] },
      { tablename: "loops", indexname: "idx_loops_departure_time_active", isUnique: false, columns: ["departure_time"] },
      { tablename: "loops", indexname: "idx_loops_expires_at", isUnique: false, columns: ["expires_at"] },
      { tablename: "loops", indexname: "idx_loops_status_created", isUnique: false, columns: ["status", "created_at DESC"] },
      { tablename: "loops", indexname: "loops_pkey", isUnique: true, columns: ["id"] },
      { tablename: "messages", indexname: "idx_messages_loop_created", isUnique: false, columns: ["loop_id", "created_at"] },
      { tablename: "messages", indexname: "idx_messages_loop_id", isUnique: false, columns: ["loop_id"] },
      { tablename: "messages", indexname: "idx_messages_user_id", isUnique: false, columns: ["user_id"] },
      { tablename: "messages", indexname: "messages_pkey", isUnique: true, columns: ["id"] },
      { tablename: "profile_contacts", indexname: "profile_contacts_pkey", isUnique: true, columns: ["user_id"] },
      { tablename: "profile_contacts", indexname: "profile_contacts_phone_unique_idx", isUnique: true, columns: ["phone_number"] },
      { tablename: "push_subscriptions", indexname: "push_subscriptions_pkey", isUnique: true, columns: ["id"] },
      { tablename: "push_subscriptions", indexname: "push_subscriptions_endpoint_key", isUnique: true, columns: ["endpoint"] },
      { tablename: "push_subscriptions", indexname: "push_subscriptions_user_idx", isUnique: false, columns: ["user_id"] },
      { tablename: "profiles", indexname: "profiles_pkey", isUnique: true, columns: ["id"] },
      { tablename: "profiles", indexname: "profiles_reg_no_lower_key", isUnique: true, columns: ["lower"] },
      { tablename: "rate_limits", indexname: "rate_limits_pkey", isUnique: true, columns: ["key"] },
      { tablename: "rate_limits", indexname: "rate_limits_reset_at_idx", isUnique: false, columns: ["reset_at"] },
      { tablename: "trusted_vehicles", indexname: "idx_trusted_vehicles_user_id", isUnique: false, columns: ["user_id"] },
      { tablename: "trusted_vehicles", indexname: "trusted_vehicles_pkey", isUnique: true, columns: ["id"] },
      { tablename: "shared_driver_reports", indexname: "idx_shared_driver_reports_driver", isUnique: false, columns: ["driver_id"] },
      { tablename: "shared_driver_reports", indexname: "shared_driver_reports_driver_reporter_key", isUnique: true, columns: ["driver_id", "reporter_id"] },
      { tablename: "shared_driver_reports", indexname: "shared_driver_reports_pkey", isUnique: true, columns: ["id"] },
      { tablename: "shared_driver_votes", indexname: "idx_shared_driver_votes_voter", isUnique: false, columns: ["voter_id"] },
      { tablename: "shared_driver_votes", indexname: "shared_driver_votes_pkey", isUnique: true, columns: ["driver_id", "voter_id"] },
      { tablename: "shared_trusted_drivers", indexname: "shared_trusted_drivers_pkey", isUnique: true, columns: ["id"] },
      { tablename: "shared_trusted_drivers", indexname: "shared_trusted_drivers_phone_normalized_key", isUnique: true, columns: ["phone_normalized"] },
      { tablename: "route_alerts", indexname: "route_alerts_pkey", isUnique: true, columns: ["id"] },
      { tablename: "route_alerts", indexname: "route_alerts_owner_route_date_key", isUnique: true, columns: ["user_id", "travel_date"] },
      { tablename: "route_alerts", indexname: "idx_route_alerts_travel_date", isUnique: false, columns: ["travel_date"] },
      { tablename: "route_alerts", indexname: "idx_route_alerts_user", isUnique: false, columns: ["user_id", "travel_date"] },
      { tablename: "departure_reminder_log", indexname: "departure_reminder_log_pkey", isUnique: true, columns: ["loop_id", "user_id", "kind"] },
      { tablename: "route_alert_notifications", indexname: "route_alert_notifications_pkey", isUnique: true, columns: ["alert_id", "loop_id"] },
      { tablename: "route_alert_notifications", indexname: "idx_route_alert_notifications_loop", isUnique: false, columns: ["loop_id"] },
      { tablename: "user_reports", indexname: "user_reports_pkey", isUnique: true, columns: ["id"] },
      { tablename: "user_reports", indexname: "idx_user_reports_reporter", isUnique: false, columns: ["reporter_id", "created_at DESC"] },
      { tablename: "user_reports", indexname: "idx_user_reports_reported", isUnique: false, columns: ["reported_id", "created_at DESC"] },
      { tablename: "user_blocks", indexname: "user_blocks_pkey", isUnique: true, columns: ["blocker_id", "blocked_id"] },
      { tablename: "user_blocks", indexname: "idx_user_blocks_blocked", isUnique: false, columns: ["blocked_id"] },
      { tablename: "user_reports", indexname: "idx_user_reports_open", isUnique: false, columns: ["created_at", "resolved_at IS NULL"] },
      { tablename: "shared_driver_reports", indexname: "idx_shared_driver_reports_open", isUnique: false, columns: ["created_at", "resolved_at IS NULL"] },
      { tablename: "ride_participation", indexname: "idx_ride_participation_user", isUnique: false, columns: ["user_id", "departure_time DESC"] },
      { tablename: "ride_participation", indexname: "ride_participation_loop_user_key", isUnique: true, columns: ["loop_id", "user_id"] },
      { tablename: "ride_participation", indexname: "ride_participation_pkey", isUnique: true, columns: ["id"] },
      { tablename: "ride_waitlist", indexname: "idx_ride_waitlist_queue", isUnique: false, columns: ["loop_id", "status", "created_at"] },
      { tablename: "ride_waitlist", indexname: "idx_ride_waitlist_user_active", isUnique: false, columns: ["user_id"] },
      { tablename: "ride_waitlist", indexname: "ride_waitlist_active_key", isUnique: true, columns: ["loop_id", "user_id"] },
      { tablename: "ride_waitlist", indexname: "ride_waitlist_pkey", isUnique: true, columns: ["id"] },
      { tablename: "trust_events", indexname: "idx_trust_events_subject_active", isUnique: false, columns: ["subject_id", "created_at"] },
      { tablename: "trust_events", indexname: "trust_events_dedupe_key_key", isUnique: true, columns: ["dedupe_key"] },
      { tablename: "trust_events", indexname: "trust_events_pkey", isUnique: true, columns: ["id"] },
      { tablename: "trust_warnings", indexname: "idx_trust_warnings_subject", isUnique: false, columns: ["subject_id", "created_at DESC"] },
      { tablename: "trust_warnings", indexname: "trust_warnings_pkey", isUnique: true, columns: ["id"] },
      { tablename: "user_notifications", indexname: "idx_user_notifications_push_pending", isUnique: false, columns: ["created_at"] },
      { tablename: "user_notifications", indexname: "idx_user_notifications_user", isUnique: false, columns: ["user_id", "created_at DESC"] },
      { tablename: "user_notifications", indexname: "user_notifications_dedupe_key_key", isUnique: true, columns: ["dedupe_key"] },
      { tablename: "user_notifications", indexname: "user_notifications_pkey", isUnique: true, columns: ["id"] },
      { tablename: "user_reports", indexname: "idx_user_reports_reported_active", isUnique: false, columns: ["reported_id", "created_at"] },
      { tablename: "user_sanctions", indexname: "idx_user_sanctions_user_active", isUnique: false, columns: ["user_id"] },
      { tablename: "user_sanctions", indexname: "user_sanctions_pkey", isUnique: true, columns: ["id"] },
    ];

    expect(indexes.length).toBe(expectedIndexes.length);
    for (const exp of expectedIndexes) {
      const match = indexes.find((i) => i.tablename === exp.tablename && i.indexname === exp.indexname);
      expect(match, `Missing index ${exp.tablename}.${exp.indexname}`).toBeDefined();
      if (exp.isUnique) {
        expect(match!.indexdef).toMatch(/CREATE UNIQUE INDEX/i);
      }
      for (const col of exp.columns) {
        expect(match!.indexdef).toContain(col);
      }
    }
  }, DB_TIMEOUT_MS);

  it("matches production column defaults across public tables", async () => {
    const defaults = await sql<{ table_name: string; column_name: string; column_default: string }[]>`
      select table_name, column_name, column_default
      from information_schema.columns
      where table_schema = 'public' and column_default is not null
      order by table_name, column_name
    `;

    const expectedDefaults = [
      { table_name: "account_tombstones", column_name: "banned_loop_ids", column_default: "'{}'::uuid[]" },
      { table_name: "account_tombstones", column_name: "blocked_by", column_default: "'[]'::jsonb" },
      { table_name: "account_tombstones", column_name: "caps", column_default: "'{}'::jsonb" },
      { table_name: "account_tombstones", column_name: "reports_about", column_default: "'[]'::jsonb" },
      { table_name: "account_tombstones", column_name: "created_at", column_default: "now()" },
      { table_name: "account_tombstones", column_name: "shared_driver_report_ids", column_default: "'{}'::uuid[]" },
      { table_name: "account_tombstones", column_name: "shared_driver_votes", column_default: "'[]'::jsonb" },
      { table_name: "allowed_external_emails", column_name: "created_at", column_default: "now()" },
      { table_name: "chat_read_state", column_name: "last_read_at", column_default: "now()" },
      { table_name: "emergency_contacts", column_name: "created_at", column_default: "now()" },
      { table_name: "emergency_contacts", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "emergency_contacts", column_name: "relation", column_default: "'Parent'::text" },
      { table_name: "emergency_contacts", column_name: "updated_at", column_default: "now()" },
      { table_name: "expected_fares", column_name: "created_at", column_default: "now()" },
      { table_name: "expected_fares", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "expected_fares", column_name: "vehicle_type", column_default: "'auto'::text" },
      { table_name: "loop_members", column_name: "joined_at", column_default: "now()" },
      { table_name: "loop_bans", column_name: "created_at", column_default: "now()" },
      { table_name: "loop_participants", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "loop_participants", column_name: "joined_at", column_default: "now()" },
      { table_name: "loops", column_name: "category", column_default: "'Other'::text" },
      { table_name: "loops", column_name: "created_at", column_default: "now()" },
      { table_name: "loops", column_name: "gender_preference", column_default: "'any'::text" },
      { table_name: "loops", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "loops", column_name: "is_driver_offering", column_default: "false" },
      { table_name: "loops", column_name: "is_female_only", column_default: "false" },
      { table_name: "loops", column_name: "participants_limit", column_default: "4" },
      { table_name: "loops", column_name: "status", column_default: "'active'::text" },
      { table_name: "loops", column_name: "status_changed_at", column_default: "now()" },
      { table_name: "messages", column_name: "created_at", column_default: "now()" },
      { table_name: "messages", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "messages", column_name: "reactions", column_default: "'{}'::jsonb" },
      { table_name: "profile_contacts", column_name: "updated_at", column_default: "now()" },
      { table_name: "profiles", column_name: "bio", column_default: "''::text" },
      { table_name: "profiles", column_name: "is_student_verified", column_default: "false" },
      { table_name: "profiles", column_name: "theme", column_default: "'dark'::text" },
      { table_name: "profiles", column_name: "updated_at", column_default: "now()" },
      { table_name: "push_subscriptions", column_name: "created_at", column_default: "now()" },
      { table_name: "push_subscriptions", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "push_subscriptions", column_name: "updated_at", column_default: "now()" },
      { table_name: "rate_limits", column_name: "count", column_default: "0" },
      { table_name: "trusted_vehicles", column_name: "created_at", column_default: "now()" },
      { table_name: "trusted_vehicles", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "loop_members", column_name: "phone_shared", column_default: "false" },
      { table_name: "messages", column_name: "kind", column_default: "'text'::text" },
      { table_name: "shared_driver_reports", column_name: "created_at", column_default: "now()" },
      { table_name: "shared_driver_reports", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "shared_driver_votes", column_name: "created_at", column_default: "now()" },
      { table_name: "shared_driver_votes", column_name: "updated_at", column_default: "now()" },
      { table_name: "shared_trusted_drivers", column_name: "created_at", column_default: "now()" },
      { table_name: "shared_trusted_drivers", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "shared_trusted_drivers", column_name: "is_hidden", column_default: "false" },
      { table_name: "route_alerts", column_name: "created_at", column_default: "now()" },
      { table_name: "route_alerts", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "departure_reminder_log", column_name: "sent_at", column_default: "now()" },
      { table_name: "route_alert_notifications", column_name: "sent_at", column_default: "now()" },
      { table_name: "user_reports", column_name: "created_at", column_default: "now()" },
      { table_name: "user_reports", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "user_blocks", column_name: "created_at", column_default: "now()" },
      { table_name: "account_tombstones", column_name: "trust_state", column_default: "'{}'::jsonb" },
      { table_name: "ride_participation", column_name: "created_at", column_default: "now()" },
      { table_name: "ride_participation", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "ride_participation", column_name: "joined_at", column_default: "now()" },
      { table_name: "ride_participation", column_name: "role", column_default: "'member'::text" },
      { table_name: "ride_waitlist", column_name: "created_at", column_default: "clock_timestamp()" },
      { table_name: "ride_waitlist", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "ride_waitlist", column_name: "status", column_default: "'waiting'::text" },
      { table_name: "trust_events", column_name: "created_at", column_default: "now()" },
      { table_name: "trust_events", column_name: "expires_at", column_default: "(now() + '180 days'::interval)" },
      { table_name: "trust_events", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "trust_warnings", column_name: "created_at", column_default: "now()" },
      { table_name: "trust_warnings", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "trust_warnings", column_name: "source_kinds", column_default: "'{}'::text[]" },
      { table_name: "user_notifications", column_name: "created_at", column_default: "now()" },
      { table_name: "user_notifications", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "user_notifications", column_name: "payload", column_default: "'{}'::jsonb" },
      { table_name: "user_notifications", column_name: "push_attempts", column_default: "0" },
      { table_name: "user_notifications", column_name: "push_status", column_default: "'pending'::text" },
      { table_name: "user_sanctions", column_name: "created_at", column_default: "now()" },
      { table_name: "user_sanctions", column_name: "id", column_default: "gen_random_uuid()" },
      { table_name: "user_sanctions", column_name: "kind", column_default: "'ban'::text" },
    ];

    expect(defaults.length).toBe(expectedDefaults.length);
    for (const exp of expectedDefaults) {
      const match = defaults.find((d) => d.table_name === exp.table_name && d.column_name === exp.column_name);
      expect(match, `Missing default on ${exp.table_name}.${exp.column_name}`).toBeDefined();
      expect(match!.column_default).toBe(exp.column_default);
    }

    // Explicitly verify profiles.gender has NO default
    const genderCol = await sql<{ column_default: string | null }[]>`
      select column_default from information_schema.columns
      where table_schema = 'public' and table_name = 'profiles' and column_name = 'gender'
    `;
    expect(genderCol[0]?.column_default).toBeNull();
  }, DB_TIMEOUT_MS);

  it("behaviorally enforces auto_add_creator_to_loop_members trigger", async () => {
    const userId = "77777777-7777-7777-7777-777777777777";
    const loopId = "88888888-8888-8888-8888-888888888888";

    await sql.begin(async (tx) => {
      await tx`
        INSERT INTO auth.users (id, email)
        VALUES (${userId}, 'creator_auto@vitapstudent.ac.in')
        ON CONFLICT (id) DO NOTHING
      `;
      await tx`
        INSERT INTO public.profiles (id, display_name)
        VALUES (${userId}, 'Creator Auto')
        ON CONFLICT (id) DO NOTHING
      `;

      await tx`
        INSERT INTO public.loops (id, creator_id, destination, participants_limit, status, expires_at)
        VALUES (${loopId}, ${userId}, 'Airport Drop', 4, 'open', now() + interval '2 hours')
      `;

      const members = await tx<{ user_id: string; loop_id: string }[]>`
        SELECT user_id, loop_id FROM public.loop_members WHERE loop_id = ${loopId}
      `;
      expect(members.length).toBe(1);
      expect(members[0].user_id).toBe(userId);

      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  it("behaviorally enforces check_loop_capacity trigger (full loop, non-existent loop, ended ride)", async () => {
    const creatorId = "12121212-1212-1212-1212-121212121212";
    const memberId = "23232323-2323-2323-2323-232323232323";
    const loopId = "34343434-3434-3434-3434-343434343434";
    const closedLoopId = "35353535-3535-3535-3535-353535353535";
    const nonExistentLoopId = "99999999-9999-9999-9999-999999999999";

    await sql.begin(async (tx) => {
      await tx`INSERT INTO auth.users (id, email) VALUES (${creatorId}, 'cap_creator@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name) VALUES (${creatorId}, 'Cap Creator') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO auth.users (id, email) VALUES (${memberId}, 'cap_member@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name) VALUES (${memberId}, 'Cap Member') ON CONFLICT (id) DO NOTHING`;

      // 1. Non-existent loop
      let notFoundErrMsg = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${nonExistentLoopId}, ${memberId})`;
        } catch (err: unknown) {
          notFoundErrMsg = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(notFoundErrMsg).toMatch(/Ride loop not found/i);

      // 2. Ended / closed loop
      await tx`
        INSERT INTO public.loops (id, creator_id, destination, participants_limit, status, expires_at)
        VALUES (${closedLoopId}, ${creatorId}, 'Closed Campus', 4, 'open', now() + interval '2 hours')
      `;
      await tx`UPDATE public.loops SET status = 'completed' WHERE id = ${closedLoopId}`;
      let closedErrMsg = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${closedLoopId}, ${memberId})`;
        } catch (err: unknown) {
          closedErrMsg = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(closedErrMsg).toMatch(/Cannot join a ride that has ended or is closed/i);

      // 3. Loop at full capacity
      await tx`
        INSERT INTO public.loops (id, creator_id, destination, participants_limit, status, expires_at)
        VALUES (${loopId}, ${creatorId}, 'Campus', 1, 'open', now() + interval '2 hours')
      `;
      let fullErrMsg = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${loopId}, ${memberId})`;
        } catch (err: unknown) {
          fullErrMsg = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(fullErrMsg).toMatch(/This loop is already full/i);

      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  it("behaviorally enforces check_active_loops_quota trigger (capacity bounds, fare bounds, empty destination, max 5 active loops)", async () => {
    const creatorId = "45454545-4545-4545-4545-454545454545";

    await sql.begin(async (tx) => {
      await tx`INSERT INTO auth.users (id, email) VALUES (${creatorId}, 'quota_host@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name) VALUES (${creatorId}, 'Quota Host') ON CONFLICT (id) DO NOTHING`;

      // 1. Invalid capacity (< 1 or > 10)
      let capErrMsg = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`
            INSERT INTO public.loops (creator_id, destination, participants_limit, status, expires_at)
            VALUES (${creatorId}, 'Station', 0, 'open', now() + interval '2 hours')
          `;
        } catch (err: unknown) {
          capErrMsg = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(capErrMsg).toMatch(/Passenger capacity must be between 1 and 10/i);

      // 2. Empty destination
      let destErrMsg = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`
            INSERT INTO public.loops (creator_id, destination, participants_limit, status, expires_at)
            VALUES (${creatorId}, '   ', 4, 'open', now() + interval '2 hours')
          `;
        } catch (err: unknown) {
          destErrMsg = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(destErrMsg).toMatch(/Destination cannot be empty/i);

      // 3. Total fare bounds (< 0 or > 20000)
      let fareErrMsg = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`
            INSERT INTO public.loops (creator_id, destination, participants_limit, total_fare, status, expires_at)
            VALUES (${creatorId}, 'Station', 4, 25000, 'open', now() + interval '2 hours')
          `;
        } catch (err: unknown) {
          fareErrMsg = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(fareErrMsg).toMatch(/Total fare must be between 0 and 20000/i);

      // 4. Max 5 active rides per host quota
      // Insert 5 active loops (1 to 5)
      for (let i = 1; i <= 5; i++) {
        await tx`
          INSERT INTO public.loops (creator_id, destination, participants_limit, status, expires_at)
          VALUES (${creatorId}, ${'Destination ' + i}, 4, 'open', now() + interval '2 hours')
        `;
      }

      // Attempt to insert 6th active loop
      let quotaErrMsg = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`
            INSERT INTO public.loops (creator_id, destination, participants_limit, status, expires_at)
            VALUES (${creatorId}, 'Destination 6', 4, 'open', now() + interval '2 hours')
          `;
        } catch (err: unknown) {
          quotaErrMsg = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(quotaErrMsg).toMatch(/You cannot have more than 5 active rides at the same time/i);

      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  it("behaviorally enforces check_emergency_contacts_limit trigger", async () => {
    const userId = "56565656-5656-5656-5656-565656565656";

    await sql.begin(async (tx) => {
      await tx`INSERT INTO auth.users (id, email) VALUES (${userId}, 'emg_user@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name) VALUES (${userId}, 'Emergency Test User') ON CONFLICT (id) DO NOTHING`;

      // Insert 3 emergency contacts (the allowed limit)
      await tx`INSERT INTO public.emergency_contacts (user_id, name, phone, relation) VALUES (${userId}, 'Contact 1', '+919999900001', 'Parent')`;
      await tx`INSERT INTO public.emergency_contacts (user_id, name, phone, relation) VALUES (${userId}, 'Contact 2', '+919999900002', 'Parent')`;
      await tx`INSERT INTO public.emergency_contacts (user_id, name, phone, relation) VALUES (${userId}, 'Contact 3', '+919999900003', 'Parent')`;

      // Attempt to insert 4th contact
      let limitErrMsg = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`INSERT INTO public.emergency_contacts (user_id, name, phone, relation) VALUES (${userId}, 'Contact 4', '+919999900004', 'Parent')`;
        } catch (err: unknown) {
          limitErrMsg = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(limitErrMsg).toMatch(/A user cannot have more than 3 emergency contacts/i);

      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  it("behaviorally enforces protect_profile_updates trigger (locked student reg_no, locked female gender in female ride)", async () => {
    const userId = "67676767-6767-6767-6767-676767676767";
    const femaleUserId = "78787878-7878-7878-7878-787878787878";
    const femaleLoopId = "89898989-8989-8989-8989-898989898989";

    await sql.begin(async (tx) => {
      // 1. Locked verified student reg_no
      await tx`INSERT INTO auth.users (id, email) VALUES (${userId}, 'student_verified@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`
        INSERT INTO public.profiles (id, display_name, reg_no, is_student_verified)
        VALUES (${userId}, 'Verified Student', '21BCE1001', true)
        ON CONFLICT (id) DO NOTHING
      `;

      // Locked once set for clients (20261127); service role can correct.
      await tx`SELECT set_config('request.jwt.claim.sub', ${userId}, true)`;
      await tx`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`;
      await tx`SELECT set_config('request.jwt.claims', json_build_object('sub', ${userId}::text, 'role', 'authenticated')::text, true)`;
      await tx`SET LOCAL ROLE authenticated`;
      let regErrMsg = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`UPDATE public.profiles SET reg_no = '21BCE9999' WHERE id = ${userId}`;
        } catch (err: unknown) {
          regErrMsg = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(regErrMsg).toMatch(/Registration numbers cannot be modified once set/i);
      await tx`RESET ROLE`;
      await tx`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000000', true)`;

      // 2. Cannot change gender away from female while participating/hosting female-only ride
      await tx`INSERT INTO auth.users (id, email) VALUES (${femaleUserId}, 'female_host@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`
        INSERT INTO public.profiles (id, display_name, gender)
        VALUES (${femaleUserId}, 'Female Host', 'female')
        ON CONFLICT (id) DO NOTHING
      `;

      await tx`
        INSERT INTO public.loops (id, creator_id, destination, participants_limit, is_female_only, status, expires_at)
        VALUES (${femaleLoopId}, ${femaleUserId}, 'Mall', 3, true, 'open', now() + interval '2 hours')
      `;

      let genderErrMsg = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`UPDATE public.profiles SET gender = 'male' WHERE id = ${femaleUserId}`;
        } catch (err: unknown) {
          genderErrMsg = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(genderErrMsg).toMatch(/Cannot change gender while actively hosting or participating in a female-only ride/i);

      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  // ===========================================================================
  // Contact-gating / female-only / rate-cap behaviors
  // (20261023_contact_gating_and_female_only.sql)
  // ===========================================================================

  it("blocks a male creator from inserting or switching a loop to female-only (RLS)", async () => {
    const maleCreator = "a1000000-0000-4000-8000-000000000001";
    const femalePeer = "a1000000-0000-4000-8000-000000000002";

    await sql.begin(async (tx) => {
      await tx`INSERT INTO auth.users (id, email) VALUES (${maleCreator}, 'male_creator@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name, gender) VALUES (${maleCreator}, 'Male Creator', 'male') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO auth.users (id, email) VALUES (${femalePeer}, 'female_peer@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name, gender) VALUES (${femalePeer}, 'Female Peer', 'female') ON CONFLICT (id) DO NOTHING`;

      // Male creator setting session context and inserting female-only loop
      await tx`SELECT set_config('request.jwt.claim.sub', ${maleCreator}, true)`;
      await tx`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`;
      await tx`SET LOCAL ROLE authenticated`;

      let firstErr = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`
            INSERT INTO public.loops (id, creator_id, destination, participants_limit, is_female_only, status, departure_time, expires_at)
            VALUES ('a1000000-0000-4000-8000-000000000011', ${maleCreator}, 'Campus Gate', 2, true, 'open', now() + interval '1 hour', now() + interval '6 hours')
          `;
        } catch (err: unknown) {
          firstErr = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(firstErr).toMatch(/only a host who has self-reported as female/i);

      // A female creator CAN create the female-only loop
      await tx`SELECT set_config('request.jwt.claim.sub', ${femalePeer}, true)`;
      let created = false;
      await tx.savepoint(async (sp) => {
        try {
          await sp`
            INSERT INTO public.loops (id, creator_id, destination, participants_limit, is_female_only, status, departure_time, expires_at)
            VALUES ('a1000000-0000-4000-8000-000000000012', ${femalePeer}, 'Mall Road', 2, true, 'open', now() + interval '1 hour', now() + interval '6 hours')
          `;
          created = true;
        } catch {
          // rejection is measured via `created`; savepoint rolled back below
        }
      }).catch(() => {});
      expect(created).toBe(true);

      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  it("blocks a male joiner from joining someone else's female-only loop (RLS)", async () => {
    const femaleHost = "a1000000-0000-4000-8000-000000000003";
    const maleUser = "a1000000-0000-4000-8000-000000000004";
    const effLoop = "a1000000-0000-4000-8000-000000000013";

    await sql.begin(async (tx) => {
      await tx`INSERT INTO auth.users (id, email) VALUES (${femaleHost}, 'fo_host@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name, gender) VALUES (${femaleHost}, 'Female Host Flex', 'female') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO auth.users (id, email) VALUES (${maleUser}, 'male_join@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name, gender) VALUES (${maleUser}, 'Male Joiner', 'male') ON CONFLICT (id) DO NOTHING`;

      // Host seeds her ride directly (bypass RLS as superuser; triggers still run)
      await tx`
        INSERT INTO public.loops (id, creator_id, destination, participants_limit, is_female_only, status, expires_at)
        VALUES (${effLoop}, ${femaleHost}, 'Market', 3, true, 'open', now() + interval '3 hours')
      `;

      // Male attempts self-join under his own authenticated context
      await tx`SELECT set_config('request.jwt.claim.sub', ${maleUser}, true)`;
      await tx`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`;
      await tx`SET LOCAL ROLE authenticated`;

      let joinErr = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${effLoop}, ${maleUser})`;
        } catch (err: unknown) {
          joinErr = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(joinErr).toMatch(/female-only/i);

      // The female host is auto-added by the loop-creation trigger and remains
      // the only (female) member after the rejected male join.
      await tx`SELECT set_config('request.jwt.claim.sub', ${femaleHost}, true)`;
      const roster = await tx<{ user_id: string }[]>`SELECT user_id FROM public.loop_members WHERE loop_id = ${effLoop}`;
      expect(roster.map((m) => m.user_id)).toEqual([femaleHost]);

      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  it("gates get_loop_contacts: mutual phone_shared consent (20261121+20261138 pairwise), host included", async () => {
    const host = "a1000000-0000-4000-8000-000000000005";
    const p1 = "a1000000-0000-4000-8000-000000000006"; // joined first
    const p2 = "a1000000-0000-4000-8000-000000000007"; // joined after p1
    const drifter = "a1000000-0000-4000-8000-000000000008"; // joined last (attacker spot)
    const rideId = "a1000000-0000-4000-8000-000000000021";

    await sql.begin(async (tx) => {
      for (const [id, name, gender, email] of [
        [host, "Gate Host", "female", "host_gate@vitapstudent.ac.in"],
        [p1, "Passenger One", "female", "p1@vitapstudent.ac.in"],
        [p2, "Passenger Two", "female", "p2@vitapstudent.ac.in"],
        [drifter, "Driveby Rita", "female", "drifter@vitapstudent.ac.in"],
      ] as const) {
        await tx`INSERT INTO auth.users (id, email) VALUES (${id}, ${email}) ON CONFLICT (id) DO NOTHING`;
        await tx`INSERT INTO public.profiles (id, display_name, gender) VALUES (${id}, ${name}, ${gender}) ON CONFLICT (id) DO NOTHING`;
      }

      await tx`
        INSERT INTO public.loops (id, creator_id, destination, participants_limit, status, expires_at)
        VALUES (${rideId}, ${host}, 'Station Y', 4, 'open', now() + interval '4 hours')
      `;
      // Distinct join order so the visibility rule is unambiguous (same-tx
      // now() ticks would otherwise collide).
      await tx`INSERT INTO public.loop_members (loop_id, user_id, joined_at) VALUES (${rideId}, ${p1}, now() - interval '12 minutes')`;
      await tx`INSERT INTO public.loop_members (loop_id, user_id, joined_at) VALUES (${rideId}, ${p2}, now() - interval '6 minutes')`;
      await tx`INSERT INTO public.loop_members (loop_id, user_id, joined_at) VALUES (${rideId}, ${drifter}, now() - interval '1 minute')`;

      for (const id of [host, p1, p2, drifter]) {
        const phone = "+91910000000" + id.substring(35);
        await tx`INSERT INTO public.profile_contacts (user_id, phone_number) VALUES (${id}, ${phone}) ON CONFLICT (user_id) DO NOTHING`;
      }

      const callAs = async (user: string) => {
        await tx`SELECT set_config('request.jwt.claim.sub', ${user}, true)`;
        await tx`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`;
        await tx`SET LOCAL ROLE authenticated`;
        return tx<{ user_id: string }[]>`
          SELECT user_id FROM public.get_loop_contacts(${rideId}) ORDER BY user_id
        `;
      };

      // Seed the outsider BEFORE switching to the authenticated role; INSERTs
      // into auth.users are not available as `authenticated`.
      const outsider = "a1000000-0000-4000-8000-000000000009";
      await tx`INSERT INTO auth.users (id, email) VALUES (${outsider}, 'outsider@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name) VALUES (${outsider}, 'Outsider') ON CONFLICT (id) DO NOTHING`;

      // Departure is derived as expires_at - 5h = 1h ago, so the 2h
      // reveal window is open; consent is the only gate. Nobody has
      // opted in (phone_shared defaults false): nobody sees anything,
      // not even the host, not even their own row via this RPC.
      for (const viewer of [host, p1, p2, drifter, outsider]) {
        expect((await callAs(viewer)).length).toBe(0);
      }

      // Host + p1 + p2 opt in; drifter does not. Seed as owner.
      await tx`RESET ROLE`;
      await tx`
        UPDATE public.loop_members SET phone_shared = true
        WHERE loop_id = ${rideId} AND user_id IN (${host}, ${p1}, ${p2})
      `;

      // Sharers see exactly the sharers (host follows the same rule).
      for (const viewer of [host, p1, p2]) {
        const seen = (await callAs(viewer)).map((r) => r.user_id).sort();
        expect(seen).toEqual([host, p1, p2].sort());
      }

      // Non-sharer sees nobody, even though others shared.
      expect((await callAs(drifter)).length).toBe(0);

      // Non-member gets an empty set
      const seenByOutsider = await callAs(outsider);
      expect(seenByOutsider.length).toBe(0);

      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  it("caps ride joins at 8 per account per 24 hours", async () => {
    const hoarder = "a1000000-0000-4000-8000-00000000000a";

    await sql.begin(async (tx) => {
      await tx`INSERT INTO auth.users (id, email) VALUES (${hoarder}, 'hoarder@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name) VALUES (${hoarder}, 'Hoarder') ON CONFLICT (id) DO NOTHING`;

      // Eight rides, each under a distinct host, so every host stays far below
      // its own creation / membership caps. The hoarder joins all eight with
      // fresh timestamps (joined_at = now()) — all inside the 24 h window.
      for (let i = 1; i <= 8; i++) {
        const n = i.toString().padStart(2, "0");
        const host = `a1000000-0000-4000-8000-00000000c1${n}`;
        await tx`INSERT INTO auth.users (id, email) VALUES (${host}, ${"host_cap" + i + "@vitapstudent.ac.in"}) ON CONFLICT (id) DO NOTHING`;
        await tx`INSERT INTO public.profiles (id, display_name) VALUES (${host}, ${"Host Cap " + i}) ON CONFLICT (id) DO NOTHING`;
        const rideId = `a1000000-0000-4000-8000-0000000020${n}`;
        await tx`
          INSERT INTO public.loops (id, creator_id, destination, participants_limit, status, expires_at)
          VALUES (${rideId}, ${host}, ${"Metro " + i}, 4, 'open', now() + interval '4 hours')
        `;
        await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${rideId}, ${hoarder})`;
      }

      // A 9th join within the 24 h window is rejected by trg_join_rate_cap.
      // The 9th host is unused, so the loop insert itself cannot be the error.
      const ninthHost = "a1000000-0000-4000-8000-00000000c199";
      await tx`INSERT INTO auth.users (id, email) VALUES (${ninthHost}, 'host_cap9@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name) VALUES (${ninthHost}, 'Host Cap 9') ON CONFLICT (id) DO NOTHING`;
      const ninth = "a1000000-0000-4000-8000-000000002099";
      await tx`
        INSERT INTO public.loops (id, creator_id, destination, participants_limit, status, expires_at)
        VALUES (${ninth}, ${ninthHost}, 'Metro 9', 4, 'open', now() + interval '4 hours')
      `;

      let capErr = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${ninth}, ${hoarder})`;
        } catch (err: unknown) {
          capErr = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(capErr).toMatch(/Too many rides joined in the last 24 hours/i);

      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  it("author deletes own message; host may moderate; a plain member may not", async () => {
    const author = "a1000000-0000-4000-8000-00000000000c";
    const host = "a1000000-0000-4000-8000-00000000000d";
    const bystander = "a1000000-0000-4000-8000-00000000000e";
    const rideId = "a1000000-0000-4000-8000-000000000022";
    const msgA = "a1000000-0000-4000-8000-000000000023";
    const msgB = "a1000000-0000-4000-8000-000000000024";

    await sql.begin(async (tx) => {
      await tx`INSERT INTO auth.users (id, email) VALUES (${author}, 'author_del@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name) VALUES (${author}, 'Author') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO auth.users (id, email) VALUES (${host}, 'host_mod@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name) VALUES (${host}, 'Host Mod') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO auth.users (id, email) VALUES (${bystander}, 'bystander@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name) VALUES (${bystander}, 'Bystander') ON CONFLICT (id) DO NOTHING`;

      await tx`
        INSERT INTO public.loops (id, creator_id, destination, participants_limit, status, expires_at)
        VALUES (${rideId}, ${host}, 'Campus B', 3, 'open', now() + interval '3 hours')
      `;
      for (const id of [author, bystander]) {
        await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${rideId}, ${id})`;
      }
      await tx`INSERT INTO public.messages (id, loop_id, user_id, content) VALUES (${msgA}, ${rideId}, ${author}, 'my message to delete')`;
      await tx`INSERT INTO public.messages (id, loop_id, user_id, content) VALUES (${msgB}, ${rideId}, ${author}, 'my message kept')`;

      await tx`SELECT set_config('request.jwt.claim.sub', ${author}, true)`;
      await tx`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`;
      await tx`SET LOCAL ROLE authenticated`;
      const deletedOwn = await tx`DELETE FROM public.messages WHERE id = ${msgA} RETURNING id`;
      expect(deletedOwn.length).toBe(1);

      // Bystander (plain member) cannot delete anyone else's message: RLS makes
      // the delete a no-op that returns zero rows (and never raises).
      await tx`SELECT set_config('request.jwt.claim.sub', ${bystander}, true)`;
      const noop = await tx`DELETE FROM public.messages WHERE id = ${msgB} RETURNING id`;
      expect(noop.length).toBe(0);
      const stillThere = await tx<{ id: string }[]>`SELECT id FROM public.messages WHERE id = ${msgB}`;
      expect(stillThere.length).toBe(1);

      // Host moderation still works under the reconciled messages_delete policy.
      await tx`SELECT set_config('request.jwt.claim.sub', ${host}, true)`;
      const moderated = await tx`DELETE FROM public.messages WHERE id = ${msgB} RETURNING id`;
      expect(moderated.length).toBe(1);

      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  it("forces server timestamps: backdated joined_at/created_at inserts are overwritten", async () => {
    const host = "b1000000-0000-4000-8000-000000000001";
    const joiner = "b1000000-0000-4000-8000-000000000002";
    const rideId = "b1000000-0000-4000-8000-000000000011";

    await sql.begin(async (tx) => {
      for (const [id, email] of [
        [host, "ts_host@vitapstudent.ac.in"],
        [joiner, "ts_joiner@vitapstudent.ac.in"],
      ] as const) {
        await tx`INSERT INTO auth.users (id, email) VALUES (${id}, ${email}) ON CONFLICT (id) DO NOTHING`;
        await tx`INSERT INTO public.profiles (id, display_name) VALUES (${id}, 'TS User') ON CONFLICT (id) DO NOTHING`;
      }

      const [loop] = await tx<{ created_at: Date }[]>`
        INSERT INTO public.loops (id, creator_id, destination, participants_limit, status, expires_at, created_at)
        VALUES (${rideId}, ${host}, 'Timestamp Town', 4, 'open', now() + interval '4 hours', '2000-01-01T00:00:00Z')
        RETURNING created_at
      `;
      expect(new Date(loop.created_at).getTime()).toBeGreaterThan(Date.now() - 60_000);

      const [member] = await tx<{ joined_at: Date }[]>`
        INSERT INTO public.loop_members (loop_id, user_id, joined_at)
        VALUES (${rideId}, ${joiner}, '2000-01-01T00:00:00Z')
        RETURNING joined_at
      `;
      expect(new Date(member.joined_at).getTime()).toBeGreaterThan(Date.now() - 60_000);

      const [msg] = await tx<{ created_at: Date }[]>`
        INSERT INTO public.messages (loop_id, user_id, content, created_at)
        VALUES (${rideId}, ${joiner}, 'backdated?', '2000-01-01T00:00:00Z')
        RETURNING created_at
      `;
      expect(new Date(msg.created_at).getTime()).toBeGreaterThan(Date.now() - 60_000);

      // Updates cannot backdate either.
      const [updated] = await tx<{ joined_at: Date }[]>`
        UPDATE public.loop_members SET joined_at = '2000-01-01T00:00:00Z'
        WHERE loop_id = ${rideId} AND user_id = ${joiner}
        RETURNING joined_at
      `;
      expect(new Date(updated.joined_at).getTime()).toBeGreaterThan(Date.now() - 60_000);

      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  it("blocks flipping a ride to female-only while a non-female member is enrolled", async () => {
    const host = "b1000000-0000-4000-8000-000000000003";
    const male = "b1000000-0000-4000-8000-000000000004";
    const rideId = "b1000000-0000-4000-8000-000000000012";

    await sql.begin(async (tx) => {
      await tx`INSERT INTO auth.users (id, email) VALUES (${host}, 'flip_host@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name, gender) VALUES (${host}, 'Flip Host', 'female') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO auth.users (id, email) VALUES (${male}, 'flip_male@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name, gender) VALUES (${male}, 'Flip Male', 'male') ON CONFLICT (id) DO NOTHING`;

      await tx`
        INSERT INTO public.loops (id, creator_id, destination, participants_limit, status, expires_at)
        VALUES (${rideId}, ${host}, 'Flip Town', 4, 'open', now() + interval '4 hours')
      `;
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${rideId}, ${male})`;

      let flipErr = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`UPDATE public.loops SET is_female_only = true WHERE id = ${rideId}`;
        } catch (err: unknown) {
          flipErr = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(flipErr).toMatch(/female-only while members/i);

      // After removing the non-female member, the flip succeeds.
      await tx`DELETE FROM public.loop_members WHERE loop_id = ${rideId} AND user_id = ${male}`;
      const flipped = await tx`
        UPDATE public.loops SET is_female_only = true WHERE id = ${rideId} RETURNING id
      `;
      expect(flipped.length).toBe(1);

      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  it("allowlist-checks push endpoints and caps subscriptions per user at 10", async () => {
    const user = "b1000000-0000-4000-8000-000000000005";

    await sql.begin(async (tx) => {
      await tx`INSERT INTO auth.users (id, email) VALUES (${user}, 'push_cap@vitapstudent.ac.in') ON CONFLICT (id) DO NOTHING`;
      await tx`INSERT INTO public.profiles (id, display_name) VALUES (${user}, 'Push Cap') ON CONFLICT (id) DO NOTHING`;

      let ssrfErr = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`
            INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth)
            VALUES (${user}, 'https://169.254.169.254/latest/meta-data', 'k', 'a')
          `;
        } catch (err: unknown) {
          ssrfErr = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(ssrfErr).toMatch(/check_push_endpoint_allowlist/i);

      for (let i = 1; i <= 10; i++) {
        await tx`
          INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth)
          VALUES (${user}, ${"https://fcm.googleapis.com/fcm/send/cap-" + i}, 'k', 'a')
        `;
      }

      let capErr = "";
      await tx.savepoint(async (sp) => {
        try {
          await sp`
            INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth)
            VALUES (${user}, 'https://fcm.googleapis.com/fcm/send/cap-11', 'k', 'a')
          `;
        } catch (err: unknown) {
          capErr = (err as Error).message;
          throw err;
        }
      }).catch(() => {});
      expect(capErr).toMatch(/Too many push subscriptions/i);

      // Re-registering an existing endpoint (upsert) still works at the cap.
      await tx`
        INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth)
        VALUES (${user}, 'https://fcm.googleapis.com/fcm/send/cap-1', 'k2', 'a2')
        ON CONFLICT (endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh
      `;

      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);
});


