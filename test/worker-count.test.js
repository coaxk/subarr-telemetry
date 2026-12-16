// subarr #674: subgen_worker_count, the number of subgen workers an install has
// configured (1 = today's single subgen). The ingest drops unknown keys
// silently, so without the allow-list entry the count is sent and never stored.
//
// The end-to-end cases run the real ping handler against a real SQLite engine
// (node:sqlite) built from the real migrations, through a thin D1-shaped
// adapter, so they prove the value lands in the pings column, not just that
// validatePayload returns it.
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import worker, { validatePayload } from "../src/worker.js";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

const BASE = {
  install_id: "0123456789abcdef0123456789abcdef",
  sent_at: 1781129058.97,
  subarr_version: "2.8.0",
  python_version: "3.12.13",
  os_arch: "Linux/x86_64",
  subgen_kind: "subarr-subgen",
  docker_tier: 1,
};

function d1(db) {
  const wrap = (stmt, args = []) => ({
    bind: (...a) => wrap(stmt, a),
    run: async () => {
      const r = stmt.run(...args);
      return { success: true, meta: { changes: Number(r.changes) } };
    },
    first: async () => stmt.get(...args) ?? null,
    all: async () => ({ results: stmt.all(...args) }),
  });
  return {
    prepare: (sql) => wrap(db.prepare(sql)),
    batch: async (stmts) => Promise.all(stmts.map((s) => s.run())),
  };
}

function freshDb() {
  const db = new DatabaseSync(":memory:");
  const files = readdirSync(here("../migrations")).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) db.exec(readFileSync(here(`../migrations/${f}`), "utf8"));
  return db;
}

async function ping(db, payload) {
  const req = new Request("https://telemetry.test/v1/ping", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return worker.fetch(req, { DB: d1(db) }, { waitUntil() {} });
}

const stored = (db) =>
  db.prepare("SELECT subgen_worker_count AS n FROM pings ORDER BY rowid DESC LIMIT 1").get().n;

beforeAll(() => {
  // The fetch handler reads caches.default on every request; workerd provides it.
  globalThis.caches ??= { default: { match: async () => undefined, put: async () => {} } };
});

describe("validatePayload: subgen_worker_count", () => {
  it.each([1, 3, 64])("keeps a valid count %s", (n) => {
    const v = validatePayload({ ...BASE, subgen_worker_count: n });
    expect(v.ok).toBe(true);
    expect(v.value.subgen_worker_count).toBe(n);
  });

  it.each([0, 65, -1, "3", 2.5, true, Number.NaN, {}, [2]])(
    "drops an invalid count %s, never the ping",
    (n) => {
      const v = validatePayload({ ...BASE, subgen_worker_count: n });
      expect(v.ok).toBe(true);
      expect(v.value.subgen_worker_count).toBeNull();
    },
  );

  it("passes null and a missing key through as absent", () => {
    expect(validatePayload({ ...BASE, subgen_worker_count: null }).value.subgen_worker_count ?? null).toBeNull();
    expect(validatePayload(BASE).value.subgen_worker_count ?? null).toBeNull();
  });
});

describe("migration 0007", () => {
  it("adds a nullable INTEGER column to pings", () => {
    const db = freshDb();
    const col = db.prepare("PRAGMA table_info(pings)").all().find((c) => c.name === "subgen_worker_count");
    expect(col).toBeDefined();
    expect(col.type).toBe("INTEGER");
    expect(col.notnull).toBe(0);
  });
});

describe("ingest end to end: the count lands in pings", () => {
  let db;
  beforeEach(() => {
    db = freshDb();
  });

  it("stores 3", async () => {
    const res = await ping(db, { ...BASE, subgen_worker_count: 3 });
    expect(res.status).toBe(200);
    expect(stored(db)).toBe(3);
  });

  it("stores NULL for an old client that does not send it", async () => {
    const res = await ping(db, BASE);
    expect(res.status).toBe(200);
    expect(stored(db)).toBeNull();
  });

  it("stores NULL for an invalid count and still accepts the ping", async () => {
    const res = await ping(db, { ...BASE, subgen_worker_count: "lots" });
    expect(res.status).toBe(200);
    expect(stored(db)).toBeNull();
  });
});
