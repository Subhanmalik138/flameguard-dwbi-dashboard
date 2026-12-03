-- FlameGuard DWBI — star schema (SQLite)
-- Source data: real NASA microgravity combustion records from
-- mrpsyco815-cyber/FlameGuard-AI (data/processed/*.json, data/documentation/*.csv)
-- Verified core = 10 records verified from opened PDFs.
-- Extended set = 176 records, labelled PRELIMINARY (2 of them psi_record_verified).
-- research_records.json is EXCLUDED: it holds a single fictional DEMO-001 record.

PRAGMA foreign_keys = ON;

-- ================= Dimensions =================

CREATE TABLE IF NOT EXISTS Dim_Experiment (
    experiment_key   INTEGER PRIMARY KEY AUTOINCREMENT,
    experiment_name  TEXT NOT NULL UNIQUE,          -- canonical, e.g. BASS-II, SAFFIRE, FLEX
    investigation_raw TEXT,                          -- first raw investigation string seen
    platform         TEXT                            -- e.g. ISS flight
);

CREATE TABLE IF NOT EXISTS Dim_Material (
    material_key     INTEGER PRIMARY KEY AUTOINCREMENT,
    material_family  TEXT NOT NULL UNIQUE,          -- PMMA, SIBAL fabric, Droplet fuels, Gas-jet, Other
    material_raw     TEXT                            -- first raw fuel/material string seen
);

CREATE TABLE IF NOT EXISTS Dim_Environment (
    environment_key  INTEGER PRIMARY KEY AUTOINCREMENT,
    gravity          TEXT,
    pressure_text    TEXT,
    oxygen_text      TEXT,
    flow_text        TEXT,
    UNIQUE (gravity, pressure_text, oxygen_text, flow_text)
);

CREATE TABLE IF NOT EXISTS Dim_Source (
    source_key       INTEGER PRIMARY KEY AUTOINCREMENT,
    doi              TEXT,
    license          TEXT,
    source_url       TEXT,
    file_name        TEXT,
    file_format      TEXT,
    file_size_bytes  INTEGER,
    access_status    TEXT,
    UNIQUE (doi, source_url, file_name)
);

CREATE TABLE IF NOT EXISTS Dim_Date (
    date_key         INTEGER PRIMARY KEY AUTOINCREMENT,
    year             INTEGER UNIQUE
);

-- ================= Fact =================

CREATE TABLE IF NOT EXISTS Fact_Flame_Observation (
    fact_id              INTEGER PRIMARY KEY AUTOINCREMENT,
    study_id             TEXT NOT NULL UNIQUE,
    title                TEXT,
    record_kind          TEXT NOT NULL CHECK (record_kind IN ('verified_core', 'extended')),
    experiment_key       INTEGER NOT NULL REFERENCES Dim_Experiment(experiment_key),
    material_key         INTEGER NOT NULL REFERENCES Dim_Material(material_key),
    environment_key      INTEGER NOT NULL REFERENCES Dim_Environment(environment_key),
    source_key           INTEGER REFERENCES Dim_Source(source_key),
    date_key             INTEGER REFERENCES Dim_Date(date_key),
    verification_status  TEXT NOT NULL,             -- verified_from_opened_pdf | preliminary | psi_record_verified
    evidence_passage_count INTEGER NOT NULL DEFAULT 0,
    missing_field_count  INTEGER NOT NULL DEFAULT 0,
    oxygen_min_pct       REAL,                      -- parsed from free-text conditions; NULL when not stated
    oxygen_max_pct       REAL,
    oxygen_parsed_from   TEXT,                      -- which source field the % came from (audit trail)
    moon_mars_rank       TEXT,
    plain_summary        TEXT,
    source_file          TEXT,
    entry_id             TEXT
);

CREATE INDEX IF NOT EXISTS idx_fact_experiment ON Fact_Flame_Observation(experiment_key);
CREATE INDEX IF NOT EXISTS idx_fact_status    ON Fact_Flame_Observation(verification_status);
CREATE INDEX IF NOT EXISTS idx_fact_oxygen    ON Fact_Flame_Observation(oxygen_min_pct);

-- ================= SCD Type 2: verification-status history =================
-- A record moving preliminary -> verified keeps its full history.
-- valid_to IS NULL and is_current = 1 mark the current row.

CREATE TABLE IF NOT EXISTS Record_Status_History (
    history_id          INTEGER PRIMARY KEY AUTOINCREMENT,
    study_id            TEXT NOT NULL,
    verification_status TEXT NOT NULL,
    valid_from          TEXT NOT NULL,             -- ISO timestamp of the load
    valid_to            TEXT,                      -- NULL while current
    is_current          INTEGER NOT NULL DEFAULT 1 CHECK (is_current IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_hist_study ON Record_Status_History(study_id, is_current);

-- ================= Lineage: source register (14 rows, as published) =================

CREATE TABLE IF NOT EXISTS Source_Register (
    register_key       INTEGER PRIMARY KEY AUTOINCREMENT,
    row_no             INTEGER NOT NULL,
    title              TEXT,
    investigation      TEXT,
    source_url         TEXT,
    file_name          TEXT,
    file_format        TEXT,
    file_size_bytes    INTEGER,
    publication_date   TEXT,
    doi                TEXT,
    license            TEXT,
    access_status      TEXT,
    extraction_status  TEXT,
    verification_notes TEXT
);

-- ================= ETL audit =================

CREATE TABLE IF NOT EXISTS Load_Audit (
    audit_id     INTEGER PRIMARY KEY AUTOINCREMENT,
    loaded_at    TEXT NOT NULL,
    source_file  TEXT NOT NULL,
    rows_loaded  INTEGER NOT NULL,
    rows_skipped INTEGER NOT NULL,
    notes        TEXT
);
