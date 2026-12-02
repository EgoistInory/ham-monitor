from __future__ import annotations

import zipfile
from io import BytesIO
from pathlib import Path

from fastapi.testclient import TestClient

from ham.web.app import create_app


def _make_client(tmp_path: Path) -> TestClient:
    app = create_app(demo_mode=True, demo_dir=tmp_path / "demo_sandbox")
    return TestClient(app)


def test_web_index_and_overview(tmp_path: Path) -> None:
    client = _make_client(tmp_path)

    home = client.get("/")
    assert home.status_code == 200
    assert "HAM Monitor" in home.text

    ov = client.get("/api/overview")
    assert ov.status_code == 200
    data = ov.json()
    assert data["demo_mode"] is True
    assert data["total_events"] == 6
    assert data["corroboration_count"] == 3
    assert data["chain_valid"] is True
    assert len(data["hourly_histogram"]) == 24
    assert len(data["category_counts"]) >= 4
    assert len(data["direction_counts"]) >= 2
    assert "2026-11-25" in data["available_dates"]

    tax = client.get("/api/taxonomy")
    assert tax.status_code == 200
    tax_data = tax.json()
    assert len(tax_data["category_groups"]) == 5
    assert sum(len(g["items"]) for g in tax_data["category_groups"]) == 19
    assert len(tax_data["directions"]) == 8


def test_web_events_waveform_audio_and_review(tmp_path: Path) -> None:
    client = _make_client(tmp_path)

    events = client.get("/api/events").json()
    assert len(events) == 6
    event_id = events[0]["event_id"]

    # Waveform endpoint
    wf = client.get(f"/api/events/{event_id}/waveform?buckets=64")
    assert wf.status_code == 200
    wf_data = wf.json()
    assert wf_data["buckets"] == 64
    assert len(wf_data["low_energy"]) == 64
    assert len(wf_data["high_energy"]) == 64

    # Default audio endpoint streams desensitized WAV with Accept-Ranges
    audio_desens = client.get(f"/api/events/{event_id}/audio")
    assert audio_desens.status_code == 200
    assert audio_desens.headers["content-type"] == "audio/wav"
    assert audio_desens.headers["x-ham-audio-mode"] == "desensitized"
    assert audio_desens.headers["accept-ranges"] == "bytes"
    assert audio_desens.content[:4] == b"RIFF"

    # Byte-range request returns 206 Partial Content for reliable HTML5 audio seeking
    audio_range = client.get(
        f"/api/events/{event_id}/audio", headers={"Range": "bytes=0-1023"}
    )
    assert audio_range.status_code == 206
    assert len(audio_range.content) == 1024
    assert audio_range.headers["content-range"].startswith("bytes 0-1023/")

    # Raw audio mode explicitly requested
    audio_raw = client.get(f"/api/events/{event_id}/audio?mode=raw")
    assert audio_raw.status_code == 200
    assert audio_raw.headers["x-ham-audio-mode"] == "raw"

    # Patch human review (fine-grained label + direction) without altering raw_evidence
    before_sha = events[0]["raw_evidence"]["sha256"]
    rev = client.patch(
        f"/api/events/{event_id}/review",
        json={
            "verified": True,
            "label": "drilling_renovation",
            "direction": "downstairs",
            "notes": "已通过控制台复核",
        },
    )
    assert rev.status_code == 200
    rev_data = rev.json()
    assert rev_data["raw_evidence"]["sha256"] == before_sha
    assert rev_data["human_review"]["verified"] is True
    assert rev_data["human_review"]["label"] == "drilling_renovation"
    assert rev_data["human_review"]["direction"] == "downstairs"

    # Multi-dimensional filter by label and direction
    filtered = client.get("/api/events?label=drilling_renovation&direction=downstairs").json()
    assert len(filtered) == 1
    assert filtered[0]["event_id"] == event_id


def test_web_chain_corroboration_correlate_and_export(tmp_path: Path) -> None:
    client = _make_client(tmp_path)

    # Full hash chain audit
    verify = client.post("/api/chain/verify")
    assert verify.status_code == 200
    assert verify.json()["valid"] is True
    assert verify.json()["checked_events"] == 6

    # Create external corroboration log
    created = client.post(
        "/api/corroborations",
        json={
            "category": "community_mediation",
            "reference_code": "SQ-20261125-01",
            "summary": "社区网格员已电话沟通房东并记录在案",
        },
    )
    assert created.status_code == 201
    assert created.json()["category"] == "community_mediation"

    logs = client.get("/api/corroborations").json()
    assert len(logs) == 4

    # Dual-node correlation
    corr = client.get("/api/correlate")
    assert corr.status_code == 200
    pairs = corr.json()
    assert len(pairs) == 2
    assert all(p["assessment"] == "likely_ceiling_source" for p in pairs)

    # Export desensitized ZIP & download
    exp = client.post(
        "/api/export/share",
        json={"date": "2026-11-25", "include_lowpass_audio": True, "cutoff_hz": 250.0},
    )
    assert exp.status_code == 200
    exp_data = exp.json()
    assert exp_data["filename"].endswith(".zip")

    dl = client.get(exp_data["download_url"])
    assert dl.status_code == 200
    with zipfile.ZipFile(BytesIO(dl.content), "r") as zf:
        names = set(zf.namelist())
        assert "MANIFEST.json" in names
        assert "SUMMARY_REPORT.md" in names
        assert "TIMESTAMP_MANIFEST.txt" in names

    # Path traversal must be rejected
    bad = client.get("/api/exports/..%5Csecret.zip")
    assert bad.status_code in (400, 404)

    # Read-only config & storage stats + cleanup endpoints
    cfg = client.get("/api/config")
    assert cfg.status_code == 200
    assert cfg.json()["demo_mode"] is True

    st = client.get("/api/storage")
    assert st.status_code == 200
    assert st.json()["exports_mb"] > 0

    cl = client.post(
        "/api/storage/cleanup",
        json={"purge_exports": True, "purge_raw": True, "purge_false_positives": False},
    )
    assert cl.status_code == 200
    assert cl.json()["removed_files"] >= 1


def test_web_batch_review_desensitized_normalization_and_trigger_offset(tmp_path: Path) -> None:
    client = _make_client(tmp_path)
    events = client.get("/api/events").json()
    assert len(events) == 6
    target_ids = [events[0]["event_id"], events[1]["event_id"]]

    # Waveform returns trigger_offset_sec for UI jump-to-trigger
    wf = client.get(f"/api/events/{target_ids[0]}/waveform?buckets=64").json()
    assert wf["trigger_offset_sec"] == 3.0

    # Desensitized audio returns loudness gain header while raw keeps 0.0 dB gain
    audio_desens = client.get(f"/api/events/{target_ids[0]}/audio?mode=desensitized&normalize=true")
    assert audio_desens.status_code == 200
    assert "x-ham-audio-gain-db" in audio_desens.headers
    assert float(audio_desens.headers["x-ham-audio-gain-db"]) >= 0.0

    audio_raw = client.get(f"/api/events/{target_ids[0]}/audio?mode=raw")
    assert audio_raw.status_code == 200
    assert audio_raw.headers["x-ham-audio-gain-db"] == "0.0"

    # Batch review updates multiple events atomically without breaking hash chain
    batch = client.post(
        "/api/events/batch-review",
        json={
            "event_ids": [*target_ids, "nonexistent_event_999"],
            "verified": True,
            "label": "self_noise",
            "direction": "self_household",
            "notes": "批量标为本户自噪",
        },
    )
    assert batch.status_code == 200
    bdata = batch.json()
    assert bdata["updated_count"] == 2
    assert bdata["missing_ids"] == ["nonexistent_event_999"]

    for eid in target_ids:
        ev = client.get(f"/api/events/{eid}").json()
        assert ev["human_review"]["verified"] is True
        assert ev["human_review"]["label"] == "self_noise"
        assert ev["human_review"]["direction"] == "self_household"

    # Hash chain must remain 100% valid after batch review
    verify = client.post("/api/chain/verify").json()
    assert verify["valid"] is True


def test_web_monitor_pause_heatmap_and_multiday_summary(tmp_path: Path) -> None:
    client = _make_client(tmp_path)

    # Desensitized bass enhancement header present
    events = client.get("/api/events").json()
    audio_enh = client.get(f"/api/events/{events[0]['event_id']}/audio?mode=desensitized&normalize=true&enhance_bass=true")
    assert audio_enh.status_code == 200
    assert audio_enh.headers["x-ham-audio-bass-enhanced"] == "1"

    # Bedtime pause gate on/off
    p_on = client.post("/api/monitor/pause", json={"minutes": 30, "reason": "睡前洗漱"})
    assert p_on.status_code == 200
    assert p_on.json()["is_paused"] is True
    assert p_on.json()["paused_until"] is not None

    st = client.get("/api/monitor/status").json()
    assert st["is_paused"] is True

    p_off = client.post("/api/monitor/pause", json={"minutes": 0})
    assert p_off.status_code == 200
    assert p_off.json()["is_paused"] is False

    # Multi-day heatmap
    hm = client.get("/api/analytics/heatmap?days=14")
    assert hm.status_code == 200
    hm_data = hm.json()
    assert hm_data["active_days"] == 2
    assert hm_data["total_events"] == 6
    assert len(hm_data["rows"]) == 2
    assert len(hm_data["rows"][0]["cells"]) == 24

    # One-page narrative summary
    sm = client.get("/api/reports/summary?days=14")
    assert sm.status_code == 200
    md = sm.json()["markdown"]
    assert "室内夜间噪声长期复现汇总摘要" in md
    assert "外部沟通与互证留痕" in md
