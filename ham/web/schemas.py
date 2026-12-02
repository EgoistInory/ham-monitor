from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

CorroborationCategory = Literal[
    "property_notice",
    "community_mediation",
    "police_call",
    "neighbor_witness",
    "landlord_notice",
    "cma_test",
    "other",
]


class RawEvidenceSchema(BaseModel):
    file: str
    filename: str
    sha256: str
    prev_chain_hash: str
    chain_hash: str
    sample_rate: int
    channels: int
    ntp_synced: bool
    device_calibrated: bool
    node_id: str
    location_tag: str
    start_time: str
    end_time: str
    trigger_time: str


class AlgoMetricsSchema(BaseModel):
    trigger_band: str
    peak_dbfs: float
    baseline_dbfs: float
    delta_db: float
    low_peak_dbfs: float
    high_peak_dbfs: float
    duration_sec: float
    inferred_tag: str


class HumanReviewSchema(BaseModel):
    verified: bool
    label: Optional[str] = None
    direction: str = ""
    notes: str = ""


class EventRecordSchema(BaseModel):
    event_id: str
    raw_evidence: RawEvidenceSchema
    algo_metrics: AlgoMetricsSchema
    human_review: HumanReviewSchema


class ReviewUpdateRequest(BaseModel):
    verified: bool = True
    label: Optional[str] = Field(default=None, max_length=64)
    direction: Optional[str] = Field(default=None, max_length=64)
    notes: str = Field(default="", max_length=1000)


class BatchReviewRequest(BaseModel):
    event_ids: list[str] = Field(min_length=1, max_length=500)
    verified: bool = True
    label: Optional[str] = Field(default=None, max_length=64)
    direction: Optional[str] = Field(default=None, max_length=64)
    notes: Optional[str] = Field(default=None, max_length=1000)


class BatchReviewResponse(BaseModel):
    updated_count: int
    missing_ids: list[str]


class CorroborationCreateRequest(BaseModel):
    category: CorroborationCategory
    summary: str = Field(min_length=1, max_length=1000)
    reference_code: str = Field(default="", max_length=128)
    related_event_id: str = Field(default="", max_length=128)
    logged_at: Optional[str] = None


class CorroborationSchema(BaseModel):
    log_id: int
    log_date: str
    logged_at: str
    category: str
    reference_code: str
    summary: str
    attachment_sha256: str
    related_event_id: str


class HourlyBucketSchema(BaseModel):
    hour: int
    label: str
    count: int
    total_duration_sec: float
    max_delta_db: float


class CategoryStatSchema(BaseModel):
    code: str
    label: str
    group: str
    group_label: str
    count: int
    total_duration_sec: float


class DirectionStatSchema(BaseModel):
    code: str
    label: str
    count: int


class OverviewResponse(BaseModel):
    selected_date: Optional[str]
    available_dates: list[str]
    node_id: str
    location_tag: str
    device_calibrated: bool
    schedule_start: str
    schedule_end: str
    demo_mode: bool
    total_events: int
    verified_events: int
    total_duration_sec: float
    max_delta_db: float
    band_counts: dict[str, int]
    category_counts: list[CategoryStatSchema]
    direction_counts: list[DirectionStatSchema]
    corroboration_count: int
    chain_valid: bool
    chain_errors: list[str]
    hourly_histogram: list[HourlyBucketSchema]


class ChainVerifyResponse(BaseModel):
    valid: bool
    checked_events: int
    errors: list[str]
    checked_at: str


class WaveformResponse(BaseModel):
    event_id: str
    sample_rate: int
    duration_sec: float
    trigger_offset_sec: float = 0.0
    buckets: int
    raw_peaks: list[float]
    low_energy: list[float]
    high_energy: list[float]


class ShareExportRequest(BaseModel):
    date: Optional[str] = None
    include_lowpass_audio: bool = False
    cutoff_hz: float = Field(default=250.0, ge=80.0, le=400.0)
    include_notes: bool = False


class ShareExportResponse(BaseModel):
    filename: str
    download_url: str
    size_bytes: int
    scope: str
    include_lowpass_audio: bool


class CorrelatedPairSchema(BaseModel):
    ceiling_event_id: str
    center_event_id: str
    time_diff_sec: float
    ceiling_low_peak_dbfs: float
    center_low_peak_dbfs: float
    low_band_diff_db: float
    ceiling_high_peak_dbfs: float
    center_high_peak_dbfs: float
    high_band_diff_db: float
    assessment: str


class SystemConfigResponse(BaseModel):
    node_id: str
    location_tag: str
    calibrated: bool
    sample_rate: int
    schedule_enabled: bool
    schedule_start: str
    schedule_end: str
    low_band_hz: list[float]
    high_band_hz: list[float]
    low_delta_db: float
    low_min_dbfs: float
    high_delta_db: float
    high_min_dbfs: float
    pre_roll_sec: float
    post_roll_sec: float
    raw_retention_days: int
    demo_mode: bool
    ingest_token_required: bool = False


class NodeSummarySchema(BaseModel):
    node_id: str
    location_tag: str
    event_count: int
    last_seen: str
    calibrated: bool


class IngestEventResponse(BaseModel):
    status: Literal["created", "duplicate"]
    event_id: str
    sha256: str
    chain_hash: str


class IngestUploadResponse(BaseModel):
    status: str
    node_id: str
    location_tag: str
    imported_count: int
    event_ids: list[str]


class StorageStatsResponse(BaseModel):
    evidence_mb: float
    daily_evidence_mb: float
    raw_mb: float
    exports_mb: float
    db_mb: float
    free_disk_mb: float
    max_evidence_mb: float
    max_daily_evidence_mb: float
    min_free_disk_mb: float
    target_date: str


class StorageCleanupRequest(BaseModel):
    purge_exports: bool = True
    purge_raw: bool = True
    purge_false_positives: bool = False


class StorageCleanupResponse(BaseModel):
    removed_files: int
    purged_false_positive_events: int
    reclaimed_mb: float
    stats: StorageStatsResponse


class MonitorPauseRequest(BaseModel):
    minutes: int = Field(ge=0, le=240, description="0 表示立即恢复，>0 表示暂停录证分钟数")
    reason: str = Field(default="临睡前本户免打扰", max_length=200)


class MonitorStatusResponse(BaseModel):
    heartbeat_status: str
    heartbeat_timestamp: Optional[str] = None
    blocks_processed: int = 0
    saved_events: int = 0
    low_baseline_dbfs: Optional[float] = None
    high_baseline_dbfs: Optional[float] = None
    period_max_low_delta_db: Optional[float] = None
    period_max_high_delta_db: Optional[float] = None
    near_miss_blocks: int = 0
    is_paused: bool = False
    paused_until: Optional[str] = None
    pause_reason: str = ""


class HeatmapCellSchema(BaseModel):
    hour: int
    label: str
    count: int
    max_delta_db: float


class HeatmapRowSchema(BaseModel):
    date: str
    total_events: int
    upstairs_count: int
    cells: list[HeatmapCellSchema]


class MultiDayHeatmapResponse(BaseModel):
    days_requested: int
    active_days: int
    total_events: int
    upstairs_confirmed_count: int
    corroboration_count: int
    peak_hour_label: str
    hours_order: list[int]
    rows: list[HeatmapRowSchema]


class MultiDaySummaryResponse(BaseModel):
    days: int
    date_range: str
    markdown: str
