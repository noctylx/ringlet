export const migration = `
-- Initial schema (version 1).
PRAGMA foreign_keys = ON;
CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at INTEGER NOT NULL
);
CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL,
    canonical_version INTEGER NOT NULL DEFAULT 1 CHECK (canonical_version > 0),
    canonical_json TEXT NOT NULL CHECK (json_valid(canonical_json)),
    content_hash TEXT NOT NULL CHECK (length(content_hash) = 64),
    route_revision TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
    terminal_at INTEGER
);
CREATE INDEX messages_source_created ON messages(source_id, created_at, id);
CREATE INDEX messages_terminal ON messages(terminal_at) WHERE terminal_at IS NOT NULL;
-- No FK: retains idempotency tombstones after history pruning.
CREATE TABLE idempotency (
    source_id TEXT NOT NULL,
    key_hash TEXT NOT NULL CHECK (length(key_hash) = 64),
    message_id TEXT NOT NULL,
    content_hash TEXT NOT NULL CHECK (length(content_hash) = 64),
    created_at INTEGER NOT NULL,
    retain_until INTEGER NOT NULL CHECK (retain_until > created_at),
    PRIMARY KEY (source_id, key_hash)
);
CREATE INDEX idempotency_retention ON idempotency(retain_until);
CREATE TABLE deliveries (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    destination_id TEXT NOT NULL,
    -- Stable adapter/config ID; adding a provider must not require a schema migration.
    provider TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 128),
    prepared_build_version TEXT NOT NULL,
    destination_fingerprint TEXT NOT NULL,
    payload_version INTEGER NOT NULL CHECK (payload_version > 0),
    prepared_json TEXT NOT NULL CHECK (json_valid(prepared_json)),
    transport_json TEXT NOT NULL CHECK (json_valid(transport_json)),
    retry_policy_json TEXT NOT NULL CHECK (json_valid(retry_policy_json)),
    warnings_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(warnings_json)),
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','sending','retrying','accepted','failed','expired')),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    round INTEGER NOT NULL DEFAULT 0 CHECK (round >= 0),
    round_attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (round_attempt_count >= 0),
    max_attempts INTEGER NOT NULL DEFAULT 10 CHECK (max_attempts > 0),
    created_at INTEGER NOT NULL,
    deadline_at INTEGER NOT NULL CHECK (deadline_at > created_at),
    next_attempt_at INTEGER NOT NULL,
    lease_token TEXT,
    lease_until INTEGER,
    accepted_at INTEGER,
    provider_message_id TEXT,
    last_error_code TEXT,
    finished_at INTEGER,
    UNIQUE (message_id, destination_id),
    CHECK ((status = 'sending' AND lease_token IS NOT NULL AND lease_until IS NOT NULL)
        OR (status <> 'sending' AND lease_token IS NULL AND lease_until IS NULL)),
    CHECK ((status = 'accepted' AND accepted_at IS NOT NULL)
        OR (status <> 'accepted' AND accepted_at IS NULL)),
    CHECK ((status IN ('accepted','failed','expired') AND finished_at IS NOT NULL)
        OR (status IN ('pending','sending','retrying') AND finished_at IS NULL)),
    CHECK (round_attempt_count <= attempt_count)
);
CREATE INDEX deliveries_due ON deliveries(next_attempt_at, created_at, id)
    WHERE status IN ('pending','retrying');
CREATE INDEX deliveries_destination_state ON deliveries(destination_id, status);
CREATE INDEX deliveries_lease ON deliveries(lease_until) WHERE status = 'sending';
CREATE TABLE attempts (
    delivery_id TEXT NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
    attempt_no INTEGER NOT NULL CHECK (attempt_no > 0),
    build_version TEXT NOT NULL,
    round INTEGER NOT NULL CHECK (round >= 0),
    lease_token TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    outcome TEXT NOT NULL CHECK (outcome IN ('started','accepted','retryable','permanent_failure','unknown')),
    safe_error_code TEXT,
    http_status INTEGER CHECK (http_status BETWEEN 100 AND 599),
    PRIMARY KEY (delivery_id, attempt_no),
    CHECK ((outcome = 'started' AND finished_at IS NULL)
        OR (outcome <> 'started' AND finished_at IS NOT NULL))
);
CREATE TABLE receipt_tasks (
    delivery_id TEXT PRIMARY KEY REFERENCES deliveries(id) ON DELETE CASCADE,
    handle_json TEXT NOT NULL CHECK (json_valid(handle_json)),
    status TEXT NOT NULL CHECK (status IN ('pending','checked','downstream_failed','unknown')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_check_at INTEGER NOT NULL,
    deadline_at INTEGER NOT NULL,
    safe_result_json TEXT CHECK (safe_result_json IS NULL OR json_valid(safe_result_json)),
    updated_at INTEGER NOT NULL
);
CREATE INDEX receipt_tasks_due ON receipt_tasks(next_check_at) WHERE status = 'pending';
CREATE TABLE admin_actions (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    delivery_id TEXT NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
    action TEXT NOT NULL CHECK (action = 'retry'),
    reason TEXT NOT NULL,
    before_json TEXT NOT NULL CHECK (json_valid(before_json)),
    after_json TEXT NOT NULL CHECK (json_valid(after_json)),
    created_at INTEGER NOT NULL
);
`;

export const migrations = [migration, `
-- Version 2. Existing messages have at least one delivery.
ALTER TABLE messages ADD COLUMN record_only INTEGER NOT NULL DEFAULT 0
    CHECK (record_only IN (0, 1) AND (record_only = 0 OR terminal_at IS NOT NULL));
CREATE INDEX messages_recorded ON messages(terminal_at) WHERE record_only = 1;
CREATE INDEX messages_created ON messages(created_at, id);
`];
