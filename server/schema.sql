-- The rules the database itself refuses to break.
-- Times are UTC epoch seconds. Runs inside a private schema chosen by db.ts.

CREATE TABLE demo_run (
  singleton integer PRIMARY KEY CHECK (singleton = 1),
  run_id text NOT NULL UNIQUE,
  now_at bigint NOT NULL
);

CREATE TABLE reports (
  report_id text PRIMARY KEY,
  order_ref text NOT NULL UNIQUE,
  sample_ref text NOT NULL UNIQUE,
  edition integer NOT NULL CHECK (edition >= 1),
  estimate_at bigint NOT NULL,
  review text NOT NULL CHECK (review IN ('NOT_REQUIRED','REQUIRED','SENT','ACCEPTED','COMPLETE')),
  edit_version integer NOT NULL DEFAULT 0 CHECK (edit_version >= 0),
  UNIQUE (report_id, edition, order_ref, sample_ref)
);

CREATE TABLE test_items (
  report_id text NOT NULL REFERENCES reports(report_id),
  code text NOT NULL,
  state text NOT NULL CHECK (state IN ('UNKNOWN','BATCH_WAIT','REPEAT','VERIFIED')),
  confirmed_at bigint,
  verifier text,
  PRIMARY KEY (report_id, code),
  CHECK ((state = 'UNKNOWN' AND confirmed_at IS NULL AND verifier IS NULL) OR
         (state <> 'UNKNOWN' AND confirmed_at IS NOT NULL AND verifier IS NOT NULL))
);
CREATE UNIQUE INDEX one_repeat ON test_items(report_id) WHERE state = 'REPEAT';

CREATE TABLE cases (
  report_id text PRIMARY KEY,
  affected_code text NOT NULL,
  desk_owner text NOT NULL CHECK (desk_owner IN ('D1','D2')),
  verifier text NOT NULL CHECK (verifier = 'V1'),
  opened_at bigint NOT NULL,
  last_lab_at bigint NOT NULL,
  decision_at bigint,
  decision_known_at bigint,
  dispute text CHECK (dispute IN ('IDENTITY','SCOPE','EVIDENCE','UNSUPPORTED')),
  FOREIGN KEY (report_id, affected_code) REFERENCES test_items(report_id, code),
  CHECK (last_lab_at >= opened_at),
  CHECK ((decision_at IS NULL) = (decision_known_at IS NULL))
);

CREATE TABLE lab_checks (
  check_id text PRIMARY KEY,
  report_id text NOT NULL REFERENCES cases(report_id),
  question text NOT NULL CHECK (question IN
    ('REPEAT','REMAINING_WORK','REVIEW_HANDOFF','REVIEW_ACCEPTANCE','RELEASE','RECONCILE')),
  owner text NOT NULL CHECK (owner = 'V1'),
  opened_at bigint NOT NULL,
  due_at bigint NOT NULL,
  ended_at bigint,
  outcome text CHECK (outcome IN ('ANSWERED','SUPERSEDED')),
  CHECK (ended_at >= opened_at),
  CHECK ((ended_at IS NULL) = (outcome IS NULL))
);
CREATE UNIQUE INDEX one_open_check ON lab_checks(report_id) WHERE ended_at IS NULL;

CREATE TABLE outreach (
  outreach_id text PRIMARY KEY,
  report_id text NOT NULL REFERENCES cases(report_id),
  kind text NOT NULL CHECK (kind IN ('INITIAL','PROMISE','FINAL')),
  opened_at bigint NOT NULL,
  promised_for bigint,
  next_attempt_at bigint NOT NULL,
  reached_at bigint,
  outcome text CHECK (outcome IN ('REACHED_UPDATE','REACHED_RELEASE')),
  UNIQUE (report_id, outreach_id),
  CHECK (reached_at >= opened_at),
  CHECK ((kind = 'PROMISE') = (promised_for IS NOT NULL)),
  CHECK (promised_for IS NULL OR promised_for > opened_at),
  CHECK (next_attempt_at >= opened_at),
  CHECK ((reached_at IS NULL) = (outcome IS NULL)),
  CHECK (kind <> 'FINAL' OR outcome IS NULL OR outcome = 'REACHED_RELEASE')
);
CREATE UNIQUE INDEX one_open_contact ON outreach(report_id) WHERE reached_at IS NULL;

CREATE TABLE release_receipts (
  report_id text PRIMARY KEY REFERENCES cases(report_id),
  edition integer NOT NULL,
  order_ref text NOT NULL,
  sample_ref text NOT NULL,
  source_ref text NOT NULL UNIQUE,
  codes text[] NOT NULL,
  released_at bigint NOT NULL,
  recorded_at bigint NOT NULL,
  CHECK (recorded_at >= released_at),
  FOREIGN KEY (report_id, edition, order_ref, sample_ref)
    REFERENCES reports(report_id, edition, order_ref, sample_ref)
);

CREATE TABLE history (
  request_id text PRIMARY KEY,
  report_id text NOT NULL REFERENCES reports(report_id),
  edit_version integer NOT NULL CHECK (edit_version > 0),
  actor text NOT NULL CHECK (actor IN ('D1','D2','SIM')),
  source text NOT NULL,
  action text NOT NULL,
  occurred_at bigint NOT NULL,
  recorded_at bigint NOT NULL,
  outreach_id text,
  request jsonb NOT NULL,
  ack jsonb NOT NULL,
  UNIQUE (report_id, edit_version),
  CHECK (recorded_at >= occurred_at),
  FOREIGN KEY (report_id, outreach_id) REFERENCES outreach(report_id, outreach_id)
);

-- Refuses the write with the message given where the trigger is declared.
CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '%', TG_ARGV[0] USING ERRCODE = 'check_violation';
END $$;

CREATE FUNCTION check_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM reports r JOIN cases c USING (report_id)
       WHERE r.report_id = NEW.report_id AND c.dispute IS NULL
         AND r.review IN ('NOT_REQUIRED','COMPLETE')
         AND NEW.released_at >= c.last_lab_at)
     -- Same number of codes, and every expected test listed, so extras and duplicates fail too.
     OR cardinality(NEW.codes) = 0
     OR cardinality(NEW.codes) <> (SELECT count(*) FROM test_items WHERE report_id = NEW.report_id)
     OR EXISTS (
       SELECT 1 FROM test_items t WHERE t.report_id = NEW.report_id
         AND (t.state <> 'VERIFIED' OR t.confirmed_at > NEW.released_at
              OR array_position(NEW.codes, t.code) IS NULL))
  THEN
    RAISE EXCEPTION 'receipt disagrees with current report' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_receipt BEFORE INSERT ON release_receipts
  FOR EACH ROW EXECUTE FUNCTION check_receipt();

CREATE FUNCTION require_known_release() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM release_receipts r JOIN cases c USING (report_id)
    WHERE r.report_id = NEW.report_id AND c.dispute IS NULL AND r.recorded_at <= NEW.reached_at)
  THEN
    RAISE EXCEPTION 'no confirmed release at time of contact' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER keep_contact BEFORE UPDATE ON outreach
  FOR EACH ROW WHEN (OLD.reached_at IS NOT NULL)
  EXECUTE FUNCTION refuse('preserve completed contact');
CREATE TRIGGER keep_deadline BEFORE UPDATE ON outreach
  FOR EACH ROW WHEN (NEW.promised_for IS DISTINCT FROM OLD.promised_for)
  EXECUTE FUNCTION refuse('preserve the original promise');
CREATE TRIGGER contact_starts_open BEFORE INSERT ON outreach
  FOR EACH ROW WHEN (NEW.outcome = 'REACHED_RELEASE')
  EXECUTE FUNCTION refuse('record release against an open contact');
CREATE TRIGGER require_known_release BEFORE UPDATE ON outreach
  FOR EACH ROW WHEN (NEW.outcome = 'REACHED_RELEASE')
  EXECUTE FUNCTION require_known_release();
CREATE TRIGGER history_no_change BEFORE UPDATE OR DELETE ON history
  FOR EACH ROW EXECUTE FUNCTION refuse('history is append only');
