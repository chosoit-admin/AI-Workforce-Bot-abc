\set ON_ERROR_STOP on
BEGIN;
SET LOCAL ROLE aiwf_owner;

CREATE SCHEMA aiwf;
REVOKE ALL ON SCHEMA aiwf FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE aiwf_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE DOMAIN aiwf.sha256 AS text CHECK (VALUE ~ '^[0-9a-f]{64}$');
CREATE TYPE aiwf.approval_state AS ENUM ('pending', 'approved', 'declined', 'expired', 'stale');
CREATE TYPE aiwf.qc_classification AS ENUM ('confirmed_bug', 'expected_behavior', 'needs_information');

CREATE TABLE aiwf.reviewer (
    reviewer_id text PRIMARY KEY CHECK (reviewer_id ~ '^U[A-Z0-9]+$'),
    enabled boolean NOT NULL DEFAULT true
);
INSERT INTO aiwf.reviewer (reviewer_id) VALUES ('U0CPMJP8G5N');

CREATE TABLE aiwf.approval_request (
    request_id uuid PRIMARY KEY,
    repository text NOT NULL CHECK (repository = 'chosoit-admin/AI-Workforce-Bot-abc'),
    issue_number bigint NOT NULL CHECK (issue_number > 0),
    issue_revision timestamptz NOT NULL CHECK (isfinite(issue_revision)),
    issue_digest aiwf.sha256 NOT NULL,
    qc_digest aiwf.sha256 NOT NULL,
    qc_classification aiwf.qc_classification NOT NULL,
    channel_id text NOT NULL CHECK (channel_id = 'C0CP31WCRB3'),
    message_id text NOT NULL CHECK (message_id ~ '^[0-9]+[.][0-9]{6}$'),
    reviewer_id text NOT NULL REFERENCES aiwf.reviewer (reviewer_id),
    request_execution_id text NOT NULL CHECK (request_execution_id ~ '^[0-9]+$'),
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL CHECK (expires_at = created_at + interval '12 hours'),
    state aiwf.approval_state NOT NULL DEFAULT 'pending',
    UNIQUE (repository, issue_number, issue_revision, issue_digest),
    UNIQUE (channel_id, message_id)
);
CREATE INDEX pending_requests_by_expiry ON aiwf.approval_request (expires_at)
    WHERE state = 'pending';

CREATE TABLE aiwf.approval_event (
    request_id uuid PRIMARY KEY REFERENCES aiwf.approval_request (request_id),
    state aiwf.approval_state NOT NULL CHECK (state <> 'pending'),
    reviewer_id text REFERENCES aiwf.reviewer (reviewer_id),
    callback_digest aiwf.sha256 UNIQUE,
    decision_execution_id text NOT NULL CHECK (decision_execution_id ~ '^[0-9]+$'),
    recorded_at timestamptz NOT NULL,
    CHECK (
        (state IN ('approved', 'declined') AND reviewer_id IS NOT NULL AND callback_digest IS NOT NULL)
        OR (state = 'expired' AND reviewer_id IS NULL AND callback_digest IS NULL)
        OR (state = 'stale' AND reviewer_id IS NOT NULL AND callback_digest IS NOT NULL)
    )
);

-- Bind only trusted Slack send metadata. An idempotent repeat must match every binding.
CREATE FUNCTION aiwf.register_request(
    p_request_id uuid, p_repository text, p_issue_number bigint, p_issue_revision timestamptz,
    p_issue_digest aiwf.sha256, p_qc_digest aiwf.sha256, p_classification aiwf.qc_classification,
    p_channel_id text, p_message_id text, p_reviewer_id text, p_execution_id text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    result uuid;
    registered_at timestamptz := clock_timestamp();
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM aiwf.reviewer AS reviewer WHERE reviewer.reviewer_id = p_reviewer_id AND reviewer.enabled
    ) THEN
        RAISE EXCEPTION 'Reviewer is not enabled' USING ERRCODE = '42501';
    END IF;

    INSERT INTO aiwf.approval_request (
        request_id, repository, issue_number, issue_revision, issue_digest, qc_digest,
        qc_classification, channel_id, message_id, reviewer_id, request_execution_id, created_at, expires_at
    ) VALUES (
        p_request_id, p_repository, p_issue_number, p_issue_revision, p_issue_digest, p_qc_digest,
        p_classification, p_channel_id, p_message_id, p_reviewer_id, p_execution_id,
        registered_at, registered_at + interval '12 hours'
    ) ON CONFLICT (repository, issue_number, issue_revision, issue_digest) DO NOTHING
    RETURNING request_id INTO result;

    IF result IS NULL THEN
        SELECT request_id INTO result FROM aiwf.approval_request AS request
        WHERE request.repository = p_repository AND request.issue_number = p_issue_number
          AND request.issue_revision = p_issue_revision AND request.issue_digest = p_issue_digest
          AND request.request_id = p_request_id AND request.qc_digest = p_qc_digest
          AND request.qc_classification = p_classification AND request.channel_id = p_channel_id
          AND request.message_id = p_message_id AND request.reviewer_id = p_reviewer_id
          AND request.request_execution_id = p_execution_id;
        IF result IS NULL THEN
            RAISE EXCEPTION 'Approval request binding conflicts with an existing request'
                USING ERRCODE = '23505';
        END IF;
    END IF;
    RETURN result;
END;
$$;

-- Private helper. Callers hold the request row lock before calling this function.
CREATE FUNCTION aiwf.finish_request(
    p_request_id uuid, p_state aiwf.approval_state, p_reviewer_id text,
    p_callback_digest aiwf.sha256, p_execution_id text, p_now timestamptz
) RETURNS aiwf.approval_state
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    UPDATE aiwf.approval_request SET state = p_state
    WHERE request_id = p_request_id AND state = 'pending';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Approval request is no longer pending' USING ERRCODE = '55000';
    END IF;
    INSERT INTO aiwf.approval_event (
        request_id, state, reviewer_id, callback_digest, decision_execution_id, recorded_at
    ) VALUES (p_request_id, p_state, p_reviewer_id, p_callback_digest, p_execution_id, p_now);
    RETURN p_state;
END;
$$;

CREATE FUNCTION aiwf.expire_request(p_request_id uuid, p_execution_id text)
RETURNS aiwf.approval_state
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    request aiwf.approval_request%ROWTYPE;
    observed_at timestamptz;
BEGIN
    SELECT * INTO request FROM aiwf.approval_request WHERE request_id = p_request_id FOR UPDATE;
    IF NOT FOUND OR request.state <> 'pending' THEN
        RAISE EXCEPTION 'Approval request is unavailable' USING ERRCODE = '55000';
    END IF;
    observed_at := clock_timestamp();
    IF observed_at < request.expires_at THEN
        RETURN 'pending';
    END IF;
    RETURN aiwf.finish_request(p_request_id, 'expired', NULL, NULL, p_execution_id, observed_at);
END;
$$;

-- Only the trusted future Slack boundary may call this operation. PostgreSQL does
-- not verify Slack signatures. The callback role has no login at initialization.
CREATE FUNCTION aiwf.decide_request(
    p_request_id uuid, p_decision aiwf.approval_state, p_verified_reviewer text,
    p_callback_digest aiwf.sha256, p_channel_id text, p_message_id text,
    p_repository text, p_issue_number bigint, p_current_revision timestamptz,
    p_current_issue_digest aiwf.sha256, p_qc_digest aiwf.sha256, p_execution_id text
) RETURNS aiwf.approval_state
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    request aiwf.approval_request%ROWTYPE;
    observed_at timestamptz;
BEGIN
    IF p_decision IS NULL OR p_decision NOT IN ('approved', 'declined') OR
        p_verified_reviewer IS NULL OR p_callback_digest IS NULL OR
        p_current_revision IS NULL OR NOT isfinite(p_current_revision) OR p_current_issue_digest IS NULL THEN
        RAISE EXCEPTION 'Incomplete authenticated decision context' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO request FROM aiwf.approval_request WHERE request_id = p_request_id FOR UPDATE;
    IF NOT FOUND OR request.state <> 'pending' THEN
        RAISE EXCEPTION 'Approval request is unavailable' USING ERRCODE = '55000';
    END IF;
    IF request.reviewer_id IS DISTINCT FROM p_verified_reviewer OR NOT EXISTS (
        SELECT 1 FROM aiwf.reviewer AS reviewer WHERE reviewer.reviewer_id = p_verified_reviewer AND reviewer.enabled
    ) OR request.channel_id IS DISTINCT FROM p_channel_id
      OR request.message_id IS DISTINCT FROM p_message_id
      OR request.repository IS DISTINCT FROM p_repository
      OR request.issue_number IS DISTINCT FROM p_issue_number
      OR request.qc_digest IS DISTINCT FROM p_qc_digest THEN
        RAISE EXCEPTION 'Decision does not match the approval binding' USING ERRCODE = '42501';
    END IF;

    IF EXISTS (SELECT 1 FROM aiwf.approval_event WHERE callback_digest = p_callback_digest) THEN
        RAISE EXCEPTION 'Callback has already been consumed' USING ERRCODE = '23505';
    END IF;

    observed_at := clock_timestamp();
    IF observed_at >= request.expires_at THEN
        RETURN aiwf.finish_request(p_request_id, 'expired', NULL, NULL, p_execution_id, observed_at);
    END IF;
    IF request.issue_revision IS DISTINCT FROM p_current_revision OR
        request.issue_digest IS DISTINCT FROM p_current_issue_digest THEN
        RETURN aiwf.finish_request(
            p_request_id, 'stale', p_verified_reviewer, p_callback_digest, p_execution_id, observed_at
        );
    END IF;
    RETURN aiwf.finish_request(
        p_request_id, p_decision, p_verified_reviewer, p_callback_digest, p_execution_id, observed_at
    );
END;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA aiwf FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA aiwf FROM PUBLIC;
REVOKE ALL ON TYPE aiwf.approval_state, aiwf.qc_classification FROM PUBLIC;
REVOKE ALL ON DOMAIN aiwf.sha256 FROM PUBLIC;
GRANT USAGE ON SCHEMA aiwf TO aiwf_runtime, aiwf_callback;
GRANT USAGE ON TYPE aiwf.approval_state, aiwf.qc_classification, aiwf.sha256 TO aiwf_runtime;
GRANT USAGE ON TYPE aiwf.approval_state, aiwf.sha256 TO aiwf_callback;

GRANT EXECUTE ON FUNCTION aiwf.register_request(
    uuid, text, bigint, timestamptz, aiwf.sha256, aiwf.sha256, aiwf.qc_classification, text, text, text, text
) TO aiwf_runtime;
GRANT EXECUTE ON FUNCTION aiwf.expire_request(uuid, text) TO aiwf_runtime;
GRANT EXECUTE ON FUNCTION aiwf.decide_request(
    uuid, aiwf.approval_state, text, aiwf.sha256, text, text, text, bigint, timestamptz,
    aiwf.sha256, aiwf.sha256, text
) TO aiwf_callback;

COMMIT;
