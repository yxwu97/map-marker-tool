export const APPLICATION_ID = 0x4d50524a; // MPRJ
export const SCHEMA_VERSION = 1;

export const REQUIRED_TABLES = [
  'projects', 'maps', 'map_assets', 'map_versions',
  'draft_operations', 'mutation_receipts', 'legacy_imports',
];

export const PUBLISHED_VERSION_TRIGGERS = `
  CREATE TRIGGER published_version_no_update
  BEFORE UPDATE ON map_versions WHEN OLD.status = 'published'
  BEGIN SELECT RAISE(ABORT, 'published version is immutable'); END;

  CREATE TRIGGER published_version_no_delete
  BEFORE DELETE ON map_versions WHEN OLD.status = 'published'
  BEGIN SELECT RAISE(ABORT, 'published version is immutable'); END;
`;

export const INITIAL_SCHEMA = `
  CREATE TABLE projects (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE maps (
    id TEXT NOT NULL PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    floor_label TEXT NOT NULL DEFAULT '',
    current_published_id TEXT,
    next_version_no INTEGER NOT NULL DEFAULT 1 CHECK (next_version_no > 0),
    created_at TEXT NOT NULL,
    FOREIGN KEY (id, current_published_id) REFERENCES map_versions(map_id, id)
      DEFERRABLE INITIALLY DEFERRED
  ) STRICT;

  CREATE TABLE map_assets (
    id TEXT NOT NULL PRIMARY KEY,
    sha256 TEXT NOT NULL UNIQUE CHECK (length(sha256) = 64),
    byte_length INTEGER NOT NULL CHECK (byte_length > 0 AND byte_length = length(content)),
    format TEXT NOT NULL,
    content BLOB NOT NULL
  ) STRICT;

  CREATE TABLE legacy_imports (
    id TEXT NOT NULL PRIMARY KEY,
    map_id TEXT NOT NULL REFERENCES maps(id),
    source_digest TEXT NOT NULL,
    source_manifest_json TEXT NOT NULL CHECK (json_valid(source_manifest_json)),
    legacy_payload ANY NOT NULL,
    imported_at TEXT NOT NULL,
    UNIQUE (map_id, source_digest),
    UNIQUE (map_id, id)
  ) STRICT;

  CREATE TABLE map_versions (
    id TEXT NOT NULL PRIMARY KEY,
    map_id TEXT NOT NULL REFERENCES maps(id),
    version_no INTEGER NOT NULL CHECK (version_no > 0),
    parent_version_id TEXT,
    asset_id TEXT NOT NULL REFERENCES map_assets(id),
    legacy_source_id TEXT,
    source_filename TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'discarded')),
    revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
    operation_cursor INTEGER NOT NULL DEFAULT 0 CHECK (operation_cursor >= 0),
    snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
    parse_json TEXT NOT NULL CHECK (json_valid(parse_json)),
    calibration_json TEXT NOT NULL CHECK (json_valid(calibration_json)),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    published_at TEXT,
    publish_manifest_json TEXT CHECK (json_valid(publish_manifest_json)),
    published_csv BLOB,
    UNIQUE (map_id, version_no),
    UNIQUE (map_id, id),
    FOREIGN KEY (map_id, parent_version_id) REFERENCES map_versions(map_id, id),
    FOREIGN KEY (map_id, legacy_source_id) REFERENCES legacy_imports(map_id, id),
    CHECK (status = 'draft' OR operation_cursor = 0),
    CHECK (
      (status = 'published' AND published_at IS NOT NULL
        AND publish_manifest_json IS NOT NULL AND published_csv IS NOT NULL)
      OR
      (status <> 'published' AND published_at IS NULL
        AND publish_manifest_json IS NULL AND published_csv IS NULL)
    )
  ) STRICT;

  CREATE UNIQUE INDEX one_draft_per_map ON map_versions(map_id) WHERE status = 'draft';

  ${PUBLISHED_VERSION_TRIGGERS}

  CREATE TABLE draft_operations (
    version_id TEXT NOT NULL REFERENCES map_versions(id) ON DELETE CASCADE,
    sequence INTEGER NOT NULL CHECK (sequence > 0),
    kind TEXT NOT NULL,
    patch_json TEXT NOT NULL CHECK (json_valid(patch_json)),
    created_at TEXT NOT NULL,
    PRIMARY KEY (version_id, sequence)
  ) STRICT;

  CREATE TABLE mutation_receipts (
    mutation_id TEXT NOT NULL PRIMARY KEY,
    kind TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    result_json TEXT NOT NULL CHECK (json_valid(result_json)),
    committed_at TEXT NOT NULL
  ) STRICT;
`;
