import type { DatabaseSync } from "node:sqlite";
import { getDatabase } from "../db/database";
import { rerank03CacheIdentity } from "../local-models/embed-cache";
import { RERANK03_MODEL } from "../local-models/manifest";
import type { MemoryEncoder } from "../local-models/tool-filter-controller";
import { getTurnToolFilter } from "../local-models/turn-tool-filter";
import {
  type PlanningScope,
  type ProjectMemoryRetrievalInput,
  planningScope,
} from "./project-memory-service";

// Bound both the foreground scan and the background backlog. No model load,
// download, external service or text cache is initiated by the planner.
const INDEX_LIMIT = 2048;
const QUERY_MS = 65;
// One strong match or two corroborating fields. Reject close runners-up even
// if they fall just below the threshold. These are RERANK-03 heuristics.
const STRONG = 0.72;
const CORROBORATED = 0.66;
const MIN_MARGIN = 0.025;
const MODEL_KEY = `memory-v1:${rerank03CacheIdentity()}`;
const width = RERANK03_MODEL.dimensions;
const warming = new WeakMap<DatabaseSync, Promise<void>>();

function encoder(): MemoryEncoder | undefined {
  const filter = getTurnToolFilter();
  return filter?.enabled() && filter.memory?.loaded() ? filter.memory : undefined;
}

// Deliberately stricter than lexical recall. Do not walk Git history for every
// vector. Only unpinned facts and facts verified at this exact HEAD participate.
function scope(input: PlanningScope) {
  const { scopeAndSettingsSql, scopeParams, head } = planningScope(input);
  return {
    sql: `${scopeAndSettingsSql} and (r.valid_revision is null or r.valid_revision = ?)`,
    params: [...scopeParams, head ?? null],
  };
}

function eligibleIds(db: DatabaseSync, input: PlanningScope) {
  const { sql, params } = scope(input);
  return db
    .prepare(`select r.id, v.memory_id as indexed_id from project_memory_records r
    left join project_memory_vectors v on v.memory_id = r.id and v.model_key = ?
    where ${sql} order by coalesce(r.last_verified_at,r.created_at) desc,r.id asc limit ?`)
    .all(MODEL_KEY, ...params, INDEX_LIMIT) as { id: string; indexed_id: string | null }[];
}

// A cut between surrogate halves must still be valid JSON for the Rust worker.
function boundedText(text: string) {
  return text.slice(0, 2048).toWellFormed();
}

function unit(v: Float32Array | undefined): v is Float32Array {
  if (!v || v.length !== width) return false;
  let norm = 0;
  for (const x of v) norm += x * x;
  return Math.abs(norm - 1) < 0.02;
}

async function indexMissing(
  db: DatabaseSync,
  input: PlanningScope,
  model: MemoryEncoder,
  ids: string[],
) {
  const { sql } = scope(input);
  const read = db.prepare(`select r.id,r.title,r.claim from project_memory_records r
    where r.id in (?, ?) and ${sql}`);
  // A proposal can be edited, disabled, expire or disappear during inference.
  // Recheck contents and eligibility atomically before accepting any vectors.
  const write =
    db.prepare(`insert into project_memory_vectors(memory_id,model_key,title_vector,claim_vector)
    select r.id,?,?,? from project_memory_records r
    where r.id=? and r.title=? and r.claim=? and ${sql}
    on conflict(memory_id) do update set model_key=excluded.model_key,
    title_vector=excluded.title_vector, claim_vector=excluded.claim_vector`);
  for (let i = 0; i < ids.length; i += 2) {
    // The first prompt often overlaps catalog warming. Give foreground
    // tools priority without abandoning the index until another user turn.
    // Only background work waits. Stop on release or a persistently busy host.
    await new Promise<void>((resolve) => setTimeout(resolve, 3));
    for (let retry = 0; !model.ready(); retry++) {
      if (retry >= 40 || encoder() !== model || !db.isOpen) return;
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    if (encoder() !== model || !db.isOpen) return;
    const rows = read.all(ids[i] ?? null, ids[i + 1] ?? null, ...scope(input).params) as {
      id: string;
      title: string;
      claim: string;
    }[];
    if (!rows.length) continue;
    const vectors = await model.embed(
      rows.flatMap((r) => [boundedText(r.title), boundedText(r.claim)]),
      false,
    );
    if (encoder() !== model || !db.isOpen) return;
    for (const [j, row] of rows.entries()) {
      const title = vectors[j * 2],
        claim = vectors[j * 2 + 1];
      if (!unit(title) || !unit(claim)) continue;
      write.run(
        MODEL_KEY,
        Buffer.from(title.buffer, title.byteOffset, title.byteLength),
        Buffer.from(claim.buffer, claim.byteOffset, claim.byteLength),
        row.id,
        row.title,
        row.claim,
        ...scope(input).params,
      );
    }
  }
}

export function warmMemoryIndex(input: PlanningScope, missing?: string[]): Promise<void> {
  const model = encoder();
  if (!model) return Promise.resolve();
  const db = getDatabase();
  const active = warming.get(db);
  if (active) return active;
  const ids =
    missing ??
    eligibleIds(db, input)
      .filter((r) => !r.indexed_id)
      .map((r) => r.id);
  if (!ids.length) return Promise.resolve();
  const work = indexMissing(
    db,
    {
      inbox: input.inbox,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.git?.head ? { git: { head: input.git.head } } : {}),
    },
    model,
    ids,
  )
    .catch(() => {
      /* A later turn can retry without blocking lexical retrieval. */
    })
    .finally(() => warming.delete(db));
  warming.set(db, work);
  return work;
}

function similarity(query: Float32Array, bytes: unknown) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== width * 4) return undefined;
  const data = bytes.byteOffset % 4 === 0 ? bytes : Uint8Array.from(bytes);
  const v = new Float32Array(data.buffer, data.byteOffset, width);
  let score = 0,
    norm = 0;
  for (let i = 0; i < width; i++) {
    const x = v[i] ?? 0;
    norm += x * x;
    score += x * (query[i] ?? 0);
  }
  return Math.abs(norm - 1) < 0.02 ? score : undefined;
}

async function encodeQuery(model: MemoryEncoder, query: string, refresh?: Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.all([model.embed([query], true), refresh]).then(([v]) => v[0]),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), QUERY_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

type TurnInput = ProjectMemoryRetrievalInput & { excludeIds?: readonly string[] };

// Encode alongside optional context sources. Resolve the winner only after
// they settle, in the same synchronous phase as the final lexical read.
export async function prepareSemanticRecall(
  input: TurnInput,
): Promise<(() => string | undefined) | undefined> {
  const query = boundedText(input.query.trim());
  const model = encoder();
  if (!model || query.length < 4 || (input.tokenBudget ?? 1) <= 0) return;
  const db = getDatabase();
  const ids = eligibleIds(db, input);
  const missing = ids.filter((r) => !r.indexed_id).map((r) => r.id);
  // A new decision after each run must not permanently starve semantic
  // recall. A single incremental batch shares the query deadline. A cold
  // start or a larger rebuild always leaves the current turn to lexical search.
  const refresh = missing.length ? warmMemoryIndex(input, missing) : undefined;
  if (missing.length === ids.length || missing.length > 2 || !model.ready()) return;
  const q = await encodeQuery(model, query, refresh);
  if (!unit(q)) return;
  return () => {
    if (encoder() !== model || !db.isOpen) return;
    return nearestMemory(db, input, q);
  };
}

function nearestMemory(db: DatabaseSync, input: TurnInput, q: Float32Array): string | undefined {
  const excluded = new Set(input.excludeIds);
  const { sql, params } = scope(input);
  const rows = db
    .prepare(`select top.id,v.title_vector,v.claim_vector from (
    select r.id from project_memory_records r where ${sql}
    order by coalesce(r.last_verified_at,r.created_at) desc,r.id asc limit ?
  ) top left join project_memory_vectors v on v.memory_id=top.id and v.model_key=?`)
    .iterate(...params, INDEX_LIMIT, MODEL_KEY);
  let best = -1,
    second = -1,
    id: string | undefined;
  for (const row of rows) {
    if (typeof row.id !== "string" || excluded.has(row.id)) continue;
    const title = similarity(q, row.title_vector);
    const claim = similarity(q, row.claim_vector);
    if (title === undefined || claim === undefined) {
      // Never promote a winner with a missing or corrupt runner-up.
      void warmMemoryIndex(input, [row.id]);
      return;
    }
    const score = Math.max(title, claim);
    if (score > best) {
      second = best;
      best = score;
      id = score >= STRONG || Math.min(title, claim) >= CORROBORATED ? row.id : undefined;
    } else if (score > second) second = score;
  }
  return best - second >= MIN_MARGIN ? id : undefined;
}
