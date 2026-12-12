import type { DatabaseSync } from "node:sqlite";

import { getDatabase } from "../db/database";

/**
 * Durable Kiri runtime consumer configuration for product reviews.
 *
 * The setting lives in `app_settings` and is the only homologated way to
 * enable the runtime gate: the default is OFF (no row or a row with
 * `enabled: false`), and with the gate off no RuntimeManager call is ever
 * made and review behavior is exactly the pre-existing one. The IPC surface
 * (`review:get-runtime-config` / `review:set-runtime-config`) is the product
 * surface for reading and writing it.
 */
export const REVIEW_RUNTIME_CONFIG_KEY = "reviewRuntimeConfig";
export const REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY = "linux-x64/reviewer-profile-v1";
export const REVIEW_RUNTIME_INSTALLATION_ID = "praxis-kiri-runtime";
export const REVIEW_RUNTIME_OWNERSHIP = "managed" as const;

export type ReviewRuntimeConfig = {
  enabled: boolean;
  compatibleProfileKey: typeof REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY;
};

export function defaultReviewRuntimeConfig(): ReviewRuntimeConfig {
  return { enabled: false, compatibleProfileKey: REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY };
}

function parseConfigValue(value: string): ReviewRuntimeConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("review runtime config is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("review runtime config must be a strict object");
  }
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.length !== 2 || !keys.includes("enabled") || !keys.includes("compatibleProfileKey")) {
    throw new Error("review runtime config must carry exactly enabled and compatibleProfileKey");
  }
  if (typeof record.enabled !== "boolean") {
    throw new Error("review runtime config enabled must be a boolean");
  }
  if (record.compatibleProfileKey !== REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY) {
    throw new Error(
      `review runtime config compatibleProfileKey must be ${REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY}`,
    );
  }
  return {
    enabled: record.enabled,
    compatibleProfileKey: REVIEW_RUNTIME_COMPATIBLE_PROFILE_KEY,
  };
}

/** Strict read: a missing row means the default OFF config; a malformed row fails closed. */
export function readReviewRuntimeConfig(db?: DatabaseSync): ReviewRuntimeConfig {
  const database = db ?? getDatabase();
  const row = database
    .prepare("select value from app_settings where key = ?")
    .get(REVIEW_RUNTIME_CONFIG_KEY) as { value: string | null } | undefined;
  if (row?.value === undefined || row.value === null) return defaultReviewRuntimeConfig();
  return parseConfigValue(row.value);
}

/** Strict write with the same validation as the read path. */
export function writeReviewRuntimeConfig(input: unknown, db?: DatabaseSync): ReviewRuntimeConfig {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("review runtime config must be a strict object");
  }
  const config = parseConfigValue(JSON.stringify(input));
  const database = db ?? getDatabase();
  database
    .prepare(
      `insert into app_settings (key, value, updated_at) values (?, ?, ?)
       on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(REVIEW_RUNTIME_CONFIG_KEY, JSON.stringify(config), new Date().toISOString());
  return config;
}

/** The runtime input fact derived from the durable config and the host platform. */
export function reviewRuntimeInputFact(config: ReviewRuntimeConfig): {
  installationId: string;
  compatibleProfileKey: string;
  platform: string;
  ownership: typeof REVIEW_RUNTIME_OWNERSHIP;
} {
  return {
    installationId: REVIEW_RUNTIME_INSTALLATION_ID,
    compatibleProfileKey: config.compatibleProfileKey,
    platform: `${process.platform}-${process.arch}`,
    ownership: REVIEW_RUNTIME_OWNERSHIP,
  };
}
