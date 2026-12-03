"""FlameGuard DWBI — read API over the SQLite warehouse (warehouse/flameguard_dw.db).

Run locally:
    pip install -r requirements.txt
    uvicorn main:app --reload          (from the api/ directory)
    http://127.0.0.1:8000/docs for the interactive docs.

All data is the real FlameGuard record set: 10 verified-core records,
176 extended records (174 preliminary + 2 psi_record_verified), 14 source
register rows. Preliminary records are never presented as verified.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Query

HERE = Path(__file__).resolve().parent
DB_PATH = HERE.parent / "warehouse" / "flameguard_dw.db"

app = FastAPI(title="FlameGuard DWBI API",
              description="Read API over the FlameGuard microgravity-combustion data warehouse.",
              version="1.0.0")


def conn() -> sqlite3.Connection:
    c = sqlite3.connect(DB_PATH)
    c.row_factory = sqlite3.Row
    return c


def rows(sql: str, params=()):
    with conn() as c:
        return [dict(r) for r in c.execute(sql, params)]


@app.get("/")
def health():
    with conn() as c:
        facts = c.execute("SELECT COUNT(*) FROM Fact_Flame_Observation").fetchone()[0]
        verified = c.execute(
            "SELECT COUNT(*) FROM Fact_Flame_Observation"
            " WHERE verification_status = 'verified_from_opened_pdf'").fetchone()[0]
        preliminary = c.execute(
            "SELECT COUNT(*) FROM Fact_Flame_Observation"
            " WHERE verification_status = 'preliminary'").fetchone()[0]
    return {"service": "FlameGuard DWBI API", "status": "ok",
            "facts": facts, "verified_core": verified, "preliminary": preliminary}


@app.get("/experiments")
def experiments():
    return rows(
        """SELECT e.experiment_name, COUNT(*) AS observations,
                  SUM(CASE WHEN f.verification_status='verified_from_opened_pdf' THEN 1 ELSE 0 END) AS verified
           FROM Fact_Flame_Observation f
           JOIN Dim_Experiment e ON e.experiment_key = f.experiment_key
           GROUP BY e.experiment_name ORDER BY observations DESC""")


@app.get("/observations")
def observations(
        experiment: Optional[str] = Query(None, description="Canonical experiment, e.g. FLEX"),
        material: Optional[str] = Query(None, description="Material family, e.g. PMMA"),
        oxygen_min: Optional[float] = Query(None, description="Minimum oxygen_min_pct"),
        oxygen_max: Optional[float] = Query(None, description="Maximum oxygen_max_pct"),
        verification_status: Optional[str] = Query(None),
        record_kind: Optional[str] = Query(None, description="verified_core | extended"),
        limit: int = Query(50, le=200)):
    where, params = [], []
    if experiment:
        where.append("e.experiment_name = ?"); params.append(experiment)
    if material:
        where.append("m.material_family = ?"); params.append(material)
    if oxygen_min is not None:
        where.append("f.oxygen_min_pct >= ?"); params.append(oxygen_min)
    if oxygen_max is not None:
        where.append("f.oxygen_max_pct <= ?"); params.append(oxygen_max)
    if verification_status:
        where.append("f.verification_status = ?"); params.append(verification_status)
    if record_kind:
        where.append("f.record_kind = ?"); params.append(record_kind)
    sql = """SELECT f.study_id, f.title, f.record_kind, e.experiment_name,
                    m.material_family, f.verification_status,
                    f.evidence_passage_count, f.missing_field_count,
                    f.oxygen_min_pct, f.oxygen_max_pct, f.moon_mars_rank,
                    f.plain_summary, f.source_file
             FROM Fact_Flame_Observation f
             JOIN Dim_Experiment e ON e.experiment_key = f.experiment_key
             JOIN Dim_Material m ON m.material_key = f.material_key"""
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY f.study_id LIMIT ?"
    params.append(limit)
    return rows(sql, params)


@app.get("/observations/{study_id}")
def observation(study_id: str):
    out = rows(
        """SELECT f.*, e.experiment_name, m.material_family,
                  env.gravity, env.pressure_text, env.oxygen_text, env.flow_text,
                  s.doi, s.license, s.source_url, s.file_name, d.year AS publication_year
           FROM Fact_Flame_Observation f
           JOIN Dim_Experiment e ON e.experiment_key = f.experiment_key
           JOIN Dim_Material m ON m.material_key = f.material_key
           JOIN Dim_Environment env ON env.environment_key = f.environment_key
           LEFT JOIN Dim_Source s ON s.source_key = f.source_key
           LEFT JOIN Dim_Date d ON d.date_key = f.date_key
           WHERE f.study_id = ?""", (study_id,))
    if not out:
        raise HTTPException(status_code=404, detail="study_id not found")
    return out[0]


@app.get("/olap/by-experiment")
def olap_by_experiment():
    return rows(
        """SELECT e.experiment_name, f.verification_status, COUNT(*) AS observations
           FROM Fact_Flame_Observation f
           JOIN Dim_Experiment e ON e.experiment_key = f.experiment_key
           GROUP BY e.experiment_name, f.verification_status ORDER BY observations DESC""")


@app.get("/olap/by-material")
def olap_by_material():
    return rows(
        """SELECT m.material_family, COUNT(*) AS observations,
                  SUM(CASE WHEN f.verification_status='verified_from_opened_pdf' THEN 1 ELSE 0 END) AS verified
           FROM Fact_Flame_Observation f
           JOIN Dim_Material m ON m.material_key = f.material_key
           GROUP BY m.material_family ORDER BY observations DESC""")


@app.get("/olap/oxygen-bands")
def olap_oxygen_bands():
    return rows(
        """SELECT CASE
                    WHEN oxygen_min_pct IS NULL THEN 'not stated'
                    WHEN oxygen_min_pct < 14 THEN '< 14% O2'
                    WHEN oxygen_min_pct < 16 THEN '14-16% O2'
                    WHEN oxygen_min_pct < 18 THEN '16-18% O2'
                    WHEN oxygen_min_pct < 21 THEN '18-21% O2'
                    ELSE '>= 21% O2' END AS oxygen_band,
                  COUNT(*) AS observations,
                  ROUND(AVG(oxygen_min_pct), 1) AS avg_min_o2_pct
           FROM Fact_Flame_Observation
           GROUP BY oxygen_band ORDER BY observations DESC""")


@app.get("/sources")
def sources():
    return rows("SELECT * FROM Source_Register ORDER BY row_no")


@app.get("/quality")
def quality():
    with conn() as c:
        total = c.execute("SELECT COUNT(*) FROM Fact_Flame_Observation").fetchone()[0]
        by_status = {r[0]: r[1] for r in c.execute(
            "SELECT verification_status, COUNT(*) FROM Fact_Flame_Observation GROUP BY 1")}
        missing = c.execute(
            "SELECT COUNT(*) FROM Fact_Flame_Observation WHERE missing_field_count > 0").fetchone()[0]
        with_doi = c.execute(
            "SELECT COUNT(*) FROM Fact_Flame_Observation f JOIN Dim_Source s"
            " ON s.source_key = f.source_key WHERE s.doi IS NOT NULL AND s.doi <> ''").fetchone()[0]
        with_oxygen = c.execute(
            "SELECT COUNT(*) FROM Fact_Flame_Observation WHERE oxygen_min_pct IS NOT NULL").fetchone()[0]
        with_year = c.execute(
            "SELECT COUNT(*) FROM Fact_Flame_Observation WHERE date_key IS NOT NULL").fetchone()[0]
        evidence = c.execute(
            "SELECT COALESCE(SUM(evidence_passage_count), 0) FROM Fact_Flame_Observation").fetchone()[0]
    return {
        "total_facts": total,
        "by_verification_status": by_status,
        "records_with_missing_fields": missing,
        "records_with_doi": with_doi,
        "records_with_oxygen_range": with_oxygen,
        "records_with_publication_year": with_year,
        "total_evidence_passages": evidence,
        "note": "Extended records are preliminary unless the source marks them psi_record_verified.",
    }


@app.get("/status-history/{study_id}")
def status_history(study_id: str):
    out = rows(
        "SELECT study_id, verification_status, valid_from, valid_to, is_current"
        " FROM Record_Status_History WHERE study_id = ? ORDER BY valid_from",
        (study_id,))
    if not out:
        raise HTTPException(status_code=404, detail="study_id not found")
    return out
