-- One row per AML/KYT provider call (#2363), for audit and manual review.
-- spec: docs/superpowers/specs/2026-12-02-aml-kyt-providers-design.md#screening-record
CREATE TABLE screenings (
    id BIGSERIAL PRIMARY KEY,
    check_kind TEXT NOT NULL CHECK (check_kind IN ('aml', 'kyt')),
    provider TEXT NOT NULL,
    chain_id BIGINT NOT NULL,
    subject TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('clear', 'flagged', 'unavailable')),
    score REAL,
    signals JSONB,
    raw_response TEXT,
    error_class TEXT,
    screened_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_screenings_chain_subject ON screenings (chain_id, subject, screened_at);
