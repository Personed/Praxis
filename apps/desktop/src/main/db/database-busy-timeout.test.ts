import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

let userData: string;

vi.mock("electron", () => ({ app: { getPath: () => userData } }));

const { getDatabase } = await import("./database");

beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), "modus-database-busy-timeout-test-"));
});

afterAll(async () => {
  await rm(userData, { recursive: true, force: true }).catch(() => undefined);
});

describe("database busy timeout", () => {
  it("waits for a short write lock held by another process connection", async () => {
    const database = getDatabase();
    const path = join(userData, "modus.sqlite");
    const worker = new Worker(
      `
      const { parentPort, workerData } = require("node:worker_threads");
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(workerData.path);
      db.exec("begin immediate");
      parentPort.postMessage("locked");
      setTimeout(() => {
        db.exec("rollback");
        db.close();
      }, 120);
      `,
      { eval: true, workerData: { path } },
    );

    try {
      await once(worker, "message");
      const exited = once(worker, "exit");
      database
        .prepare(
          `insert into app_settings (key, value, updated_at)
           values ('busy-timeout-test', 'ok', '2026-01-01T00:00:00.000Z')`,
        )
        .run();
      expect(
        database.prepare("select value from app_settings where key = 'busy-timeout-test'").get(),
      ).toEqual({ value: "ok" });
      await exited;
    } finally {
      await worker.terminate();
    }
  });
});
