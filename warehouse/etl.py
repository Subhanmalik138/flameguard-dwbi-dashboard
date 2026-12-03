#!/usr/bin/env python3
"""FlameGuard DWBI — ETL (stdlib + sqlite3 only).

Bronze (raw JSON/CSV in ../data, vendored from
mrpsyco815-cyber/FlameGuard-AI) -> Silver (cleaned records) ->
Gold (star schema in flameguard_dw.db).

Rules, enforced here:
- NEVER invent numbers. Oxygen % is parsed from free-text conditions with a
  regex and the source field is recorded in oxygen_parsed_from. No % in the
  text means NULL, never a guess.
- research_records.json is SKIPPED: it contains one fictional DEMO-001 record.
- Extended records stay labelled 'preliminary' (except the 2 that the source
  itself marks psi_record_verified).
- SCD Type 2: a study_id whose verification_status changes gets its old
  history row closed (valid_to set, is_current=0) and a new current row.

Usage:  python3 etl.py            (run from warehouse/, builds flameguard_dw.db)
        python3 etl.py --db PATH  (custom DB path)
"""
from __future__ import annotations

import argparse
import csv
import json
import re
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA_DIR = HERE.parent / "data"
SCHEMA_SQL = HERE / "schema.sql"

# ---------------------------------------------------------------- helpers

def load_json(name: str):
    with open(DATA_DIR / name, encoding="utf-8-sig") as fh:
        return json.load(fh)


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# Canonical experiment names, checked in order (longest/most specific first).
EXPERIMENT_RULES = [
    ("BASS-II", ["bass-ii", "bass ii"]),
    ("BASS", ["bass"]),
    ("SAFFIRE-VI", ["saffire-vi", "saffire vi"]),
    ("SAFFIRE-IV/V", ["saffire-iv", "saffire iv", "saffire-v", "saffire v"]),
    ("SAFFIRE-I", ["saffire-i", "saffire i"]),
    ("SAFFIRE", ["saffire"]),
    ("SoFIE-GEL", ["sofie-gel", "sofie gel", "sofi e-gel", "gel"]),
    ("FLEX", ["flex"]),
    ("SPICE", ["spice"]),
    ("SAME", ["same"]),
    ("SLICE", ["slice"]),
    ("ACME", ["acme"]),
]


def canonical_experiment(raw: str | None) -> str:
    """Map a messy investigation string to one canonical experiment name."""
    if not raw:
        return "Other / not classified"
    low = raw.lower()
    for name, keys in EXPERIMENT_RULES:
        if any(k in low for k in keys):
            return name
    return "Other / not classified"


def material_family(fuel_text: str | None, comparison_keys: str | None = None,
                    title: str | None = None) -> str:
    """Coarse material family from free-text fuel descriptions."""
    text = " ".join(t for t in (fuel_text, comparison_keys, title) if t).lower()
    if "pmma" in text:
        return "PMMA"
    if "sibal" in text or "cotton" in text or "fabric" in text or "jersey" in text:
        return "SIBAL / fabric"
    if "methanol" in text or "heptane" in text or "droplet" in text:
        return "Droplet fuels"
    if "gas-jet" in text or "gas jet" in text or "ethylene" in text or "propane" in text or "propylene" in text:
        return "Gas-jet fuels"
    if "cellulose" in text or "kapton" in text or "teflon" in text or "silicone" in text:
        return "Cellulose / polymers"
    return "Other / not stated"


PCT_RE = re.compile(
    r"(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*%\s*(?:O2|oxygen)"      # 13-28% O2
    r"|(\d+(?:\.\d+)?)\s*%\s*(?:O2|oxygen)"                            # 13.6% O2
    r"|(?:O2|oxygen)\s*(?:=|:|at|around|of|is)?\s*(\d+(?:\.\d+)?)\s*%"  # O2 30%
    r"|(?:O2|oxygen)[^0-9%]{0,25}?(\d+(?:\.\d+)?)\s*%\s*(?:-|to|–)\s*(\d+(?:\.\d+)?)\s*%"  # O2 30% down to 12%
)
YEAR_RE = re.compile(r"\b(?:19|20)\d{2}\b")


def parse_oxygen(text: str | None) -> tuple[float | None, float | None]:
    """Oxygen percentages from a free-text conditions string.

    Only numbers anchored to O2/oxygen are taken, so a stray 'CO2 70%' in the
    same sentence is NOT counted as oxygen. Returns (min, max) or (None, None).
    """
    if not text:
        return None, None
    nums: list[float] = []
    for m in PCT_RE.finditer(text):
        nums.extend(float(g) for g in m.groups() if g is not None)
    if not nums:
        return None, None
    return min(nums), max(nums)


def parse_year(text: str | dict | None) -> int | None:
    if text is None:
        return None
    if isinstance(text, dict):
        text = json.dumps(text)
    m = YEAR_RE.search(text)
    return int(m.group(0)) if m else None


def ck_segment(comparison_keys: str | None, key: str) -> str | None:
    """Extract 'key = value' segment from a comparison_keys string."""
    if not comparison_keys:
        return None
    for part in comparison_keys.split(";"):
        part = part.strip()
        if part.lower().startswith(key.lower() + " =") or part.lower().startswith(key.lower() + "="):
            return part.split("=", 1)[1].strip() or None
    return None


# ---------------------------------------------------------------- dimensions

class DimCache:
    def __init__(self, cur: sqlite3.Cursor):
        self.cur = cur
        self.exp: dict[str, int] = {}
        self.mat: dict[str, int] = {}
        self.env: dict[tuple, int] = {}
        self.src: dict[str, int] = {}
        self.date: dict[int, int] = {}

    def experiment(self, name: str, raw: str | None, platform: str | None) -> int:
        if name in self.exp:
            return self.exp[name]
        self.cur.execute(
            "INSERT OR IGNORE INTO Dim_Experiment (experiment_name, investigation_raw, platform)"
            " VALUES (?, ?, ?)", (name, raw, platform))
        self.cur.execute("SELECT experiment_key FROM Dim_Experiment WHERE experiment_name = ?", (name,))
        k = self.cur.fetchone()[0]
        self.exp[name] = k
        return k

    def material(self, family: str, raw: str | None) -> int:
        if family in self.mat:
            return self.mat[family]
        self.cur.execute(
            "INSERT OR IGNORE INTO Dim_Material (material_family, material_raw) VALUES (?, ?)",
            (family, raw))
        self.cur.execute("SELECT material_key FROM Dim_Material WHERE material_family = ?", (family,))
        k = self.cur.fetchone()[0]
        self.mat[family] = k
        return k

    def environment(self, gravity, pressure, oxygen, flow) -> int:
        key = (gravity, pressure, oxygen, flow)
        if key in self.env:
            return self.env[key]
        self.cur.execute(
            "INSERT OR IGNORE INTO Dim_Environment (gravity, pressure_text, oxygen_text, flow_text)"
            " VALUES (?, ?, ?, ?)", key)
        self.cur.execute(
            "SELECT environment_key FROM Dim_Environment"
            " WHERE gravity IS ? AND pressure_text IS ? AND oxygen_text IS ? AND flow_text IS ?",
            key)
        k = self.cur.fetchone()[0]
        self.env[key] = k
        return k

    def source(self, doi, license_, url, file_name, file_format, file_size, access) -> int:
        dedup = url or (f"file:{file_name}" if file_name else None)
        if dedup and dedup in self.src:
            return self.src[dedup]
        self.cur.execute(
            "INSERT OR IGNORE INTO Dim_Source"
            " (doi, license, source_url, file_name, file_format, file_size_bytes, access_status)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            (doi, license_, url, file_name, file_format, file_size, access))
        self.cur.execute(
            "SELECT source_key FROM Dim_Source WHERE doi IS ? AND source_url IS ? AND file_name IS ?",
            (doi, url, file_name))
        row = self.cur.fetchone()
        k = row[0]
        if dedup:
            self.src[dedup] = k
        return k

    def year(self, year: int | None):
        if year is None:
            return None
        if year in self.date:
            return self.date[year]
        self.cur.execute("INSERT OR IGNORE INTO Dim_Date (year) VALUES (?)", (year,))
        self.cur.execute("SELECT date_key FROM Dim_Date WHERE year = ?", (year,))
        k = self.cur.fetchone()[0]
        self.date[year] = k
        return k


# ---------------------------------------------------------------- SCD Type 2

def apply_scd2(cur: sqlite3.Cursor, study_id: str, status: str, ts: str) -> None:
    """Genuine SCD Type 2 on verification_status: close the old current row
    when the status changed, open a new current row. No-op when unchanged."""
    cur.execute(
        "SELECT history_id, verification_status FROM Record_Status_History"
        " WHERE study_id = ? AND is_current = 1", (study_id,))
    row = cur.fetchone()
    if row is None:
        cur.execute(
            "INSERT INTO Record_Status_History (study_id, verification_status, valid_from, valid_to, is_current)"
            " VALUES (?, ?, ?, NULL, 1)", (study_id, status, ts))
        return
    if row[1] == status:
        return
    cur.execute(
        "UPDATE Record_Status_History SET valid_to = ?, is_current = 0 WHERE history_id = ?",
        (ts, row[0]))
    cur.execute(
        "INSERT INTO Record_Status_History (study_id, verification_status, valid_from, valid_to, is_current)"
        " VALUES (?, ?, ?, NULL, 1)", (study_id, status, ts))


# ---------------------------------------------------------------- load

def load_records(cur: sqlite3.Cursor, dims: DimCache, records: list, kind: str, ts: str) -> tuple[int, int]:
    loaded = skipped = 0
    for r in records:
        study_id = r.get("study_id")
        if not study_id:
            skipped += 1
            continue
        status = r.get("verification_status") or "unknown"
        investigation = r.get("investigation")
        exp_name = canonical_experiment(investigation)
        exp_key = dims.experiment(exp_name, investigation,
                                  (r.get("experiment_conditions") or {}).get("platform")
                                  if kind == "verified_core" else None)

        ec = r.get("experiment_conditions") or {}
        ck_raw = r.get("comparison_keys")
        ck = ck_raw if isinstance(ck_raw, str) else (
            json.dumps(ck_raw) if isinstance(ck_raw, dict) else None)
        if kind == "verified_core":
            fuel = ec.get("fuel_or_material")
            gravity, pressure, oxygen_t, flow = (ec.get("gravity"), ec.get("pressure") or ec.get("oxygen_pressure"),
                                                 ec.get("oxygen"), ec.get("flow"))
            o_min, o_max = parse_oxygen(oxygen_t)
            o_from = "experiment_conditions.oxygen" if o_min is not None else None
        else:
            fuel = ck_segment(ck, "fuel")
            gravity = pressure = None
            oxygen_t = ck_segment(ck, "oxygen")
            flow = ck_segment(ck, "flow")
            o_min, o_max = parse_oxygen(oxygen_t)
            o_from = "comparison_keys.oxygen" if o_min is not None else None

        mat_key = dims.material(material_family(fuel, ck, r.get("title")), fuel)
        env_key = dims.environment(gravity, pressure, oxygen_t, flow)
        src_key = dims.source(r.get("doi"), r.get("license"), r.get("source_url"),
                              r.get("file_name"), None,
                              r.get("file_size") if isinstance(r.get("file_size"), int) else None,
                              None)
        year = parse_year(r.get("publication_details"))
        date_key = dims.year(year)
        passages = r.get("evidence_passages") or []
        missing = r.get("missing_fields") or []
        rank = r.get("moon_mars_rank")
        if isinstance(rank, str):
            rank = rank.split("—")[0].strip()  # keep HIGH/MEDIUM/LOW, drop the reason text

        cur.execute(
            """INSERT INTO Fact_Flame_Observation
               (study_id, title, record_kind, experiment_key, material_key, environment_key,
                source_key, date_key, verification_status, evidence_passage_count,
                missing_field_count, oxygen_min_pct, oxygen_max_pct, oxygen_parsed_from,
                moon_mars_rank, plain_summary, source_file, entry_id)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(study_id) DO UPDATE SET
                 title=excluded.title, verification_status=excluded.verification_status,
                 evidence_passage_count=excluded.evidence_passage_count,
                 missing_field_count=excluded.missing_field_count,
                 oxygen_min_pct=excluded.oxygen_min_pct, oxygen_max_pct=excluded.oxygen_max_pct,
                 plain_summary=excluded.plain_summary""",
            (study_id, r.get("title"), kind, exp_key, mat_key, env_key, src_key, date_key,
             status, len(passages), len(missing), o_min, o_max, o_from, rank,
             r.get("plain_summary"), r.get("source_file"), r.get("entry_id")))
        apply_scd2(cur, study_id, status, ts)
        loaded += 1
    return loaded, skipped


def load_source_register(cur: sqlite3.Cursor, ts: str) -> tuple[int, int]:
    path = DATA_DIR / "subhan_source_register.csv"
    loaded = skipped = 0
    with open(path, encoding="utf-8-sig", newline="") as fh:
        for i, row in enumerate(csv.DictReader(fh), start=1):
            try:
                size = int(row["file_size"]) if (row.get("file_size") or "").strip().isdigit() else None
            except ValueError:
                size = None
            cur.execute(
                """INSERT INTO Source_Register
                   (row_no, title, investigation, source_url, file_name, file_format,
                    file_size_bytes, publication_date, doi, license, access_status,
                    extraction_status, verification_notes)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (i, row.get("title"), row.get("investigation"), row.get("source_url"),
                 row.get("file_name"), row.get("file_format"), size,
                 row.get("publication_date"), row.get("doi"), row.get("license"),
                 row.get("access_status"), row.get("extraction_status"),
                 row.get("verification_notes")))
            loaded += 1
    return loaded, skipped


def audit(cur: sqlite3.Cursor, ts: str, source_file: str, loaded: int, skipped: int, notes: str):
    cur.execute("INSERT INTO Load_Audit (loaded_at, source_file, rows_loaded, rows_skipped, notes)"
                " VALUES (?, ?, ?, ?, ?)", (ts, source_file, loaded, skipped, notes))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=str(HERE / "flameguard_dw.db"))
    args = ap.parse_args()
    ts = now_iso()

    manifest = load_json("subhan_manifest.json")
    core = load_json("subhan_verified_core.json")
    extended = load_json("subhan_extended_preliminary.json")

    con = sqlite3.connect(args.db)
    con.execute("PRAGMA foreign_keys = ON")
    with open(SCHEMA_SQL, encoding="utf-8") as fh:
        con.executescript(fh.read())
    cur = con.cursor()
    dims = DimCache(cur)

    # research_records.json is deliberately NOT loaded: single fictional DEMO-001.
    n_core, s_core = load_records(cur, dims, core, "verified_core", ts)
    audit(cur, ts, "data/processed/subhan_verified_core.json", n_core, s_core,
          "Verified core (verified_from_opened_pdf).")
    n_ext, s_ext = load_records(cur, dims, extended, "extended", ts)
    audit(cur, ts, "data/processed/subhan_extended_preliminary.json", n_ext, s_ext,
          "Extended set: 174 preliminary + 2 psi_record_verified, labelled as published.")
    n_reg, s_reg = load_source_register(cur, ts)
    audit(cur, ts, "data/documentation/subhan_source_register.csv", n_reg, s_reg,
          "Source register lineage rows.")
    audit(cur, ts, "data/processed/research_records.json", 0, 1,
          "SKIPPED on purpose: single fictional DEMO-001 record, not real data.")
    con.commit()

    print(f"Manifest: {manifest.get('counts', {})}")
    print(f"Verified core loaded: {n_core} (skipped {s_core})")
    print(f"Extended loaded:      {n_ext} (skipped {s_ext})")
    print(f"Source register rows: {n_reg}")
    for row in cur.execute(
            "SELECT verification_status, COUNT(*) FROM Fact_Flame_Observation GROUP BY 1"):
        print(f"  status {row[0]}: {row[1]} facts")
    print("DB:", args.db)
    con.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
