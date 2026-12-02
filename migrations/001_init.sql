-- 001_init.sql: schema for Emergency Assistance Funding.
-- Source of truth: specs/001-emergency-assistance-funding/data-model.md
-- Triggers (immutability, append-only events) are added separately in 002_triggers.sql (tasks.md T059).

CREATE TABLE nonprofits (
  id    text PRIMARY KEY CHECK (id ~ '^[a-z0-9_]{1,64}$'),
  name  text NOT NULL UNIQUE
);

CREATE TABLE staff (
  id            text PRIMARY KEY CHECK (id ~ '^[a-z0-9_]{1,64}$'),
  nonprofit_id  text NOT NULL REFERENCES nonprofits (id),
  display_name  text NOT NULL,
  role          text NOT NULL CHECK (role IN ('case_worker', 'program_manager', 'finance')),
  CONSTRAINT staff_nonprofit_id_uq UNIQUE (nonprofit_id, id)
);

CREATE TABLE participants (
  id            text PRIMARY KEY CHECK (id ~ '^[a-z0-9_]{1,64}$'),
  nonprofit_id  text NOT NULL REFERENCES nonprofits (id),
  display_name  text NOT NULL,
  CONSTRAINT participants_nonprofit_id_uq UNIQUE (nonprofit_id, id)
);

CREATE TABLE funds (
  id                text PRIMARY KEY CHECK (id ~ '^[a-z0-9_]{1,64}$'),
  nonprofit_id      text NOT NULL REFERENCES nonprofits (id),
  name              text NOT NULL,
  allocation_cents  bigint NOT NULL CHECK (allocation_cents BETWEEN 0 AND 100000000000000),
  committed_cents   bigint NOT NULL DEFAULT 0 CHECK (committed_cents >= 0),
  paid_cents        bigint NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
  -- Database-level overspend guard (FR-022, FR-027).
  CONSTRAINT funds_no_overspend CHECK (committed_cents + paid_cents <= allocation_cents),
  CONSTRAINT funds_nonprofit_id_uq UNIQUE (nonprofit_id, id)
);

CREATE TABLE assistance_requests (
  id                     text PRIMARY KEY DEFAULT ('req_' || gen_random_uuid()),
  nonprofit_id           text NOT NULL REFERENCES nonprofits (id),
  participant_id         text NOT NULL,
  fund_id                text NOT NULL,
  purpose                text NOT NULL CHECK (purpose IN ('rent', 'utilities', 'transportation', 'other')),
  description            text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 500),
  amount_cents           integer NOT NULL CHECK (amount_cents BETWEEN 1 AND 100000000),
  status                 text NOT NULL DEFAULT 'pending'
                           CHECK (status IN ('pending', 'approved', 'rejected', 'paid')),
  submitted_by_staff_id  text NOT NULL,
  submitted_at           timestamptz NOT NULL DEFAULT now(),
  idempotency_key        text CHECK (idempotency_key IS NULL OR char_length(idempotency_key) BETWEEN 1 AND 100),
  decided_by_staff_id    text,
  decided_at             timestamptz,
  rejection_reason       text CHECK (rejection_reason IS NULL OR char_length(rejection_reason) BETWEEN 1 AND 500),
  approval_note          text CHECK (approval_note IS NULL OR char_length(approval_note) BETWEEN 1 AND 500),

  -- Tenant-safe references: every referenced row must belong to the same nonprofit.
  CONSTRAINT ar_participant_fk FOREIGN KEY (nonprofit_id, participant_id)
    REFERENCES participants (nonprofit_id, id),
  CONSTRAINT ar_fund_fk FOREIGN KEY (nonprofit_id, fund_id)
    REFERENCES funds (nonprofit_id, id),
  CONSTRAINT ar_submitter_fk FOREIGN KEY (nonprofit_id, submitted_by_staff_id)
    REFERENCES staff (nonprofit_id, id),
  CONSTRAINT ar_decider_fk FOREIGN KEY (nonprofit_id, decided_by_staff_id)
    REFERENCES staff (nonprofit_id, id),

  -- State consistency (FR-010, FR-013).
  CONSTRAINT ar_pending_iff_undecided
    CHECK ((status = 'pending') = (decided_by_staff_id IS NULL AND decided_at IS NULL)),
  CONSTRAINT ar_rejected_iff_reason
    CHECK ((status = 'rejected') = (rejection_reason IS NOT NULL)),
  CONSTRAINT ar_note_only_when_approved
    CHECK (approval_note IS NULL OR status IN ('approved', 'paid')),

  CONSTRAINT ar_nonprofit_id_uq UNIQUE (nonprofit_id, id),
  CONSTRAINT ar_id_amount_uq UNIQUE (id, amount_cents)
);

-- Submission idempotency (FR-042): one key per (nonprofit, submitting staff).
CREATE UNIQUE INDEX ux_request_idem
  ON assistance_requests (nonprofit_id, submitted_by_staff_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX ix_requests_nonprofit_submitted ON assistance_requests (nonprofit_id, submitted_at DESC);
CREATE INDEX ix_requests_nonprofit_status    ON assistance_requests (nonprofit_id, status);
CREATE INDEX ix_requests_fund_status         ON assistance_requests (fund_id, status);

-- Simulated payments only ever complete (A-13). New values need a spec revision.
CREATE TYPE payment_status AS ENUM ('completed');

CREATE TABLE payments (
  id                    text PRIMARY KEY DEFAULT ('pay_' || gen_random_uuid()),
  nonprofit_id          text NOT NULL REFERENCES nonprofits (id),
  request_id            text NOT NULL,
  amount_cents          integer NOT NULL,
  recorded_by_staff_id  text NOT NULL,
  recorded_at           timestamptz NOT NULL DEFAULT now(),
  reference             text NOT NULL CHECK (reference ~ '^SIM-[0-9A-F]{12}$'),
  status                payment_status NOT NULL DEFAULT 'completed',

  -- At most one payment per request (FR-028).
  CONSTRAINT payments_request_uq UNIQUE (request_id),
  CONSTRAINT payments_reference_uq UNIQUE (reference),
  CONSTRAINT payments_request_fk FOREIGN KEY (nonprofit_id, request_id)
    REFERENCES assistance_requests (nonprofit_id, id),
  -- Payment amount always equals the request amount (FR-023).
  CONSTRAINT payments_amount_fk FOREIGN KEY (request_id, amount_cents)
    REFERENCES assistance_requests (id, amount_cents),
  CONSTRAINT payments_recorder_fk FOREIGN KEY (nonprofit_id, recorded_by_staff_id)
    REFERENCES staff (nonprofit_id, id)
);

CREATE TABLE request_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nonprofit_id    text NOT NULL REFERENCES nonprofits (id),
  request_id      text NOT NULL,
  action          text NOT NULL CHECK (action IN ('submitted', 'approved', 'rejected', 'paid')),
  from_status     text CHECK (from_status IS NULL OR from_status IN ('pending', 'approved', 'rejected', 'paid')),
  to_status       text NOT NULL CHECK (to_status IN ('pending', 'approved', 'rejected', 'paid')),
  amount_cents    integer NOT NULL,
  actor_staff_id  text NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  reason_or_note  text,

  CONSTRAINT events_submitted_iff_no_from CHECK ((action = 'submitted') = (from_status IS NULL)),
  CONSTRAINT events_request_fk FOREIGN KEY (nonprofit_id, request_id)
    REFERENCES assistance_requests (nonprofit_id, id),
  CONSTRAINT events_actor_fk FOREIGN KEY (nonprofit_id, actor_staff_id)
    REFERENCES staff (nonprofit_id, id)
);

CREATE INDEX ix_events_request ON request_events (request_id, id);
