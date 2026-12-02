-- 002_triggers.sql: database backstops for immutability (tasks.md T059, data-model.md).
-- The application has no edit or delete path; these make that guarantee hold even for raw SQL.

-- FR-006: requests cannot be edited after submission. Only status and decision columns may change.
CREATE FUNCTION assistance_requests_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.nonprofit_id          IS DISTINCT FROM OLD.nonprofit_id
  OR NEW.participant_id        IS DISTINCT FROM OLD.participant_id
  OR NEW.fund_id               IS DISTINCT FROM OLD.fund_id
  OR NEW.purpose               IS DISTINCT FROM OLD.purpose
  OR NEW.description           IS DISTINCT FROM OLD.description
  OR NEW.amount_cents          IS DISTINCT FROM OLD.amount_cents
  OR NEW.submitted_by_staff_id IS DISTINCT FROM OLD.submitted_by_staff_id
  OR NEW.submitted_at          IS DISTINCT FROM OLD.submitted_at
  OR NEW.idempotency_key       IS DISTINCT FROM OLD.idempotency_key
  OR NEW.id                    IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'assistance request % cannot be edited after submission (FR-006)', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER assistance_requests_immutable
  BEFORE UPDATE ON assistance_requests
  FOR EACH ROW EXECUTE FUNCTION assistance_requests_immutable();

-- FR-014: history entries are never changed or deleted. TRUNCATE (used only by reset) is unaffected.
CREATE FUNCTION request_events_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'request history is append-only (FR-014)'
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER request_events_append_only
  BEFORE UPDATE OR DELETE ON request_events
  FOR EACH ROW EXECUTE FUNCTION request_events_append_only();
