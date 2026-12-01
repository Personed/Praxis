import { randomUUID } from "node:crypto";
import { getDatabase } from "../db/database";

const MAX_RECENTS_PER_WORKSPACE = 100;

export function browserRecentKey(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }
  return `${parsed.origin}${parsed.pathname}${parsed.search}`;
}

function fallbackTitle(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

export type BrowserRecentUpsertInput = {
  workspaceId: string;
  url: string;
  title?: string;
  favicon?: string;
  touch?: boolean;
};

/** Pure normalization for the upsert: URL key, title fallback, favicon empty-string nulling and touch default. */
export function browserRecentWrite(input: BrowserRecentUpsertInput) {
  const urlKey = browserRecentKey(input.url);
  if (!urlKey) {
    return undefined;
  }
  return {
    urlKey,
    title: input.title?.trim() || fallbackTitle(input.url),
    favicon: input.favicon?.trim() || null,
    touch: input.touch !== false,
  };
}

export function upsertBrowserRecent(input: BrowserRecentUpsertInput): void {
  const write = browserRecentWrite(input);
  if (!write) {
    return;
  }

  const now = new Date().toISOString();
  const { urlKey, title, favicon } = write;
  const touch = write.touch ? 1 : 0;
  const db = getDatabase();

  db.prepare(
    `insert into browser_recents (
       id, workspace_id, url_key, url, title, favicon, last_opened_at, created_at
     ) values (?, ?, ?, ?, ?, ?, ?, ?)
     on conflict(workspace_id, url_key) do update set
       url = excluded.url,
       title = excluded.title,
       favicon = coalesce(excluded.favicon, browser_recents.favicon),
       last_opened_at = case when ? = 1
         then excluded.last_opened_at
         else browser_recents.last_opened_at
       end`,
  ).run(randomUUID(), input.workspaceId, urlKey, input.url, title, favicon, now, now, touch);

  db.prepare(
    `delete from browser_recents
     where workspace_id = ?
       and id not in (
         select id from browser_recents
         where workspace_id = ?
         order by last_opened_at desc, rowid desc
         limit ?
       )`,
  ).run(input.workspaceId, input.workspaceId, MAX_RECENTS_PER_WORKSPACE);
}
