import { embedCacheDir, rerank03CacheIdentity } from "./embed-cache";
import { RERANK03_MODEL } from "./manifest";
import type { ToolFilterController } from "./tool-filter-controller";
import { localModelDir } from "./tool-ranker";

/**
 * Measurement hook (MODUS_TOOL_FILTER_BENCH=<n>, never set in normal use):
 * once the model is ready, time n main↔utility pings and n selections, and log
 * p50/p95 plus main and utility RSS. Numbers go into the PR, not the product.
 */
const quantile = (sorted: number[], q: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;

const SAMPLE_DOCS = Array.from({ length: 38 }, (_, index) => ({
  name: `tool_${index}`,
  doc: `tool_${index}: Synthetic tool number ${index} that ${["searches the web", "runs a terminal command", "opens a browser tab", "writes a todo list", "reads group messages", "asks the user a question"][index % 6]}.`,
}));

const QUERIES = [
  "Fix the failing test in src/app.ts",
  "Search the web for the latest Electron release notes",
  "Open the dev server in the browser and take a screenshot",
  "Plan the refactor of the settings panel",
];

export async function runToolFilterBench(
  tool: ToolFilterController,
  n: number,
  userDataDir?: string,
): Promise<void> {
  const log = (message: string) => console.info(`[local-models] bench ${message}`);
  const deadline = Date.now() + 15 * 60_000;
  while (tool.ranker.status().state !== "ready") {
    if (Date.now() > deadline) return log("model never became ready");
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const host = tool.host;
  const mainBefore = process.memoryUsage().rss;
  // Unique docs make the first selection a true cold-cache measurement even on a
  // machine whose persistent cache was populated by an earlier bench run.
  const benchId = `${process.pid}-${Date.now()}`;
  const docs = SAMPLE_DOCS.map((toolDoc) => ({
    ...toolDoc,
    doc: `${toolDoc.doc} bench:${benchId}`,
  }));
  const coldStarted = performance.now();
  const cold = await host.select({
    query: QUERIES[0] ?? "",
    docs,
    k: 8,
    budgetMs: 50,
  });
  const coldWallMs = performance.now() - coldStarted;
  await host.warm(docs);
  const ping: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    await host.ping();
    ping.push(performance.now() - t);
  }
  const rtt: number[] = [];
  const wall: number[] = [];
  const inProcess: number[] = [];
  let fallbacks = 0;
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    const reply = await host.select({
      query: QUERIES[i % QUERIES.length] ?? "",
      docs,
      k: 8,
      budgetMs: 50,
    });
    const total = performance.now() - t;
    wall.push(total);
    rtt.push(total - reply.inProcessMs);
    inProcess.push(reply.inProcessMs);
    if (reply.status !== "ok") fallbacks++;
  }
  const stats = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return `p50 ${quantile(sorted, 0.5).toFixed(3)} p95 ${quantile(sorted, 0.95).toFixed(3)} max ${(sorted.at(-1) ?? 0).toFixed(3)} ms`;
  };
  const utilityRss = await host.stats();
  log(`n=${n} model=${RERANK03_MODEL.id}`);
  log(
    `cache cold first-select: status=${cold.status} wall=${coldWallMs.toFixed(3)} ms in-process=${cold.inProcessMs.toFixed(3)} ms state=${cold.cacheState ?? "unknown"} hits=${cold.cacheHits ?? 0} misses=${cold.cacheMisses ?? 0}`,
  );
  log(`ping round-trip: ${stats(ping)}`);
  log(`select IPC overhead (main wall - in-process): ${stats(rtt)}`);
  log(`select main wall (IPC included, what the deadline sees): ${stats(wall)}`);
  log(`select warm-memory in-process: ${stats(inProcess)} (over 50 ms budget: ${fallbacks})`);
  if (userDataDir) {
    host.release();
    const loadStarted = performance.now();
    const reloaded = await host.load(localModelDir(userDataDir), embedCacheDir(userDataDir), {
      cacheIdentity: rerank03CacheIdentity(),
      docMaxLength: RERANK03_MODEL.docMaxLength,
      queryMaxLength: RERANK03_MODEL.queryMaxLength,
    });
    const reloadWallMs = performance.now() - loadStarted;
    const warmStarted = performance.now();
    const warmPersistent = await host.select({
      query: QUERIES[0] ?? "",
      docs,
      k: 8,
      budgetMs: 50,
    });
    const warmPersistentWallMs = performance.now() - warmStarted;
    log(
      `cache warm-persistent reload: load=${reloaded.loadMs} ms wall=${reloadWallMs.toFixed(3)} ms cachedDocs=${reloaded.cachedDocs}`,
    );
    log(
      `cache warm-persistent first-select: status=${warmPersistent.status} wall=${warmPersistentWallMs.toFixed(3)} ms in-process=${warmPersistent.inProcessMs.toFixed(3)} ms state=${warmPersistent.cacheState ?? "unknown"} hits=${warmPersistent.cacheHits ?? 0} misses=${warmPersistent.cacheMisses ?? 0}`,
    );
  }
  log(
    `rss main ${Math.round(mainBefore / 1e6)} -> ${Math.round(process.memoryUsage().rss / 1e6)} MB, utility ${Math.round(utilityRss / 1e6)} MB (pid ${host.pid()})`,
  );
}
