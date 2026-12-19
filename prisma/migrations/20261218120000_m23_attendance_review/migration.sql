BEGIN;
ALTER TABLE attendance_daily ADD UNIQUE(tenant_id,employee_id,work_date,id);
CREATE TABLE attendance_verifications(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 employee_id uuid NOT NULL, work_date date NOT NULL, daily_id uuid NOT NULL, sequence integer NOT NULL CHECK(sequence>0),
 status text NOT NULL CHECK(status IN ('VERIFIED','EXCEPTION')), reason text NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,employee_id,work_date,daily_id) REFERENCES attendance_daily(tenant_id,employee_id,work_date,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,daily_id,sequence)
);
CREATE TABLE attendance_review_workflows(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 name text NOT NULL, version integer NOT NULL CHECK(version>0), effective_from date NOT NULL,
 stages jsonb NOT NULL CHECK(jsonb_typeof(stages)='array' AND jsonb_array_length(stages) BETWEEN 1 AND 5),
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,version), UNIQUE(tenant_id,effective_from)
);
CREATE TABLE attendance_month_reviews(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 employee_id uuid NOT NULL, workflow_id uuid NOT NULL, month_start date NOT NULL, month_end date NOT NULL,
 version integer NOT NULL CHECK(version>0),
 status text NOT NULL DEFAULT 'SUBMITTED' CHECK(status IN ('SUBMITTED','APPROVED','LOCKED','REJECTED','WITHDRAWN','REOPENED')),
 stage_index integer NOT NULL DEFAULT 0, stage_count integer NOT NULL CHECK(stage_count BETWEEN 1 AND 5),
 data jsonb NOT NULL CHECK(jsonb_typeof(data)='object'), digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$'),
 created_by text NOT NULL, created_actor_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 approved_by text, approved_at timestamptz, locked_by text, locked_at timestamptz, reopened_by text, reopened_at timestamptz,
 CHECK(month_start=date_trunc('month',month_start)::date AND month_end=(month_start+interval '1 month - 1 day')::date),
 CHECK(stage_index BETWEEN 0 AND stage_count),
 FOREIGN KEY(tenant_id,employee_id) REFERENCES employees(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,workflow_id) REFERENCES attendance_review_workflows(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,id), CONSTRAINT attendance_review_employee_month_id_key UNIQUE(tenant_id,employee_id,month_start,id), CONSTRAINT attendance_review_employee_month_version_key UNIQUE(tenant_id,employee_id,month_start,version)
);
CREATE INDEX attendance_month_review_lookup ON attendance_month_reviews(tenant_id,employee_id,month_start,status);
CREATE UNIQUE INDEX attendance_month_review_active ON attendance_month_reviews(tenant_id,employee_id,month_start) WHERE status IN ('SUBMITTED','APPROVED','LOCKED');
CREATE TABLE attendance_review_decisions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, review_id uuid NOT NULL,
 sequence integer NOT NULL CHECK(sequence>0), stage_index integer NOT NULL CHECK(stage_index>=0),
 action text NOT NULL CHECK(action IN ('SUBMIT','APPROVE_STAGE','APPROVE','REJECT','WITHDRAW','LOCK','REOPEN')),
 actor_user_id text NOT NULL, actor_id text NOT NULL, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,review_id) REFERENCES attendance_month_reviews(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,review_id,sequence)
);
CREATE TABLE attendance_snapshots(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 employee_id uuid NOT NULL, month_start date NOT NULL, review_id uuid NOT NULL,
 data jsonb NOT NULL CHECK(jsonb_typeof(data)='object'), approval_history jsonb NOT NULL CHECK(jsonb_typeof(approval_history)='array'),
 digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$'), approved_by text NOT NULL, approved_at timestamptz NOT NULL,
 FOREIGN KEY(tenant_id,employee_id,month_start,review_id) REFERENCES attendance_month_reviews(tenant_id,employee_id,month_start,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,review_id), UNIQUE(tenant_id,employee_id,month_start,review_id)
);
CREATE TABLE attendance_payroll_usages(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 snapshot_id uuid NOT NULL, payroll_reference text NOT NULL CHECK(length(btrim(payroll_reference)) BETWEEN 1 AND 200),
 finalized_at timestamptz NOT NULL DEFAULT now(), linked_by text NOT NULL,
 FOREIGN KEY(tenant_id,snapshot_id) REFERENCES attendance_snapshots(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,snapshot_id,payroll_reference)
);
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['attendance_verifications','attendance_review_workflows','attendance_month_reviews','attendance_review_decisions','attendance_snapshots','attendance_payroll_usages'] LOOP
  EXECUTE format('GRANT SELECT, INSERT ON %I TO humora_runtime',t);
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_scope ON %I FOR ALL TO humora_runtime USING (tenant_id=humora_app.current_tenant_id()) WITH CHECK (tenant_id=humora_app.current_tenant_id())',t);
 END LOOP;
END $$;
GRANT UPDATE(status,stage_index,approved_by,approved_at,locked_by,locked_at,reopened_by,reopened_at) ON attendance_month_reviews TO humora_runtime;

CREATE FUNCTION humora_app.assert_attendance_open(p_tenant uuid,p_employee uuid,p_from date,p_to date) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text,6));
 IF EXISTS(SELECT 1 FROM attendance_month_reviews
  WHERE tenant_id=p_tenant AND employee_id=p_employee AND status IN ('APPROVED','LOCKED')
  AND month_start<=p_to AND month_end>=p_from) THEN
  RAISE EXCEPTION 'Attendance period is approved or locked' USING ERRCODE='23514';
 END IF;
END $$;
CREATE FUNCTION humora_app.guard_attendance_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
 IF TG_OP='DELETE' THEN r:=OLD; ELSE r:=NEW; END IF;
 IF TG_TABLE_NAME='attendance_assignments' THEN
  PERFORM humora_app.assert_attendance_open(r.tenant_id,r.employee_id,r.effective_from,'infinity'::date);
 ELSIF TG_TABLE_NAME='leave_application' THEN
  PERFORM humora_app.assert_attendance_open(r.tenant_id,r."employeeId",r.start,r."end");
 ELSIF TG_TABLE_NAME='leave_slot' THEN
  PERFORM humora_app.assert_attendance_open(r.tenant_id,r."employeeId",r.day,r.day);
 ELSE
  PERFORM humora_app.assert_attendance_open(r.tenant_id,r.employee_id,r.work_date,r.work_date);
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER attendance_guard_punch BEFORE INSERT ON attendance_punches FOR EACH ROW EXECUTE FUNCTION humora_app.guard_attendance_source();
CREATE TRIGGER attendance_guard_daily BEFORE INSERT ON attendance_daily FOR EACH ROW EXECUTE FUNCTION humora_app.guard_attendance_source();
CREATE TRIGGER attendance_guard_verification BEFORE INSERT ON attendance_verifications FOR EACH ROW EXECUTE FUNCTION humora_app.guard_attendance_source();
CREATE TRIGGER attendance_guard_correction BEFORE INSERT OR UPDATE ON attendance_corrections FOR EACH ROW EXECUTE FUNCTION humora_app.guard_attendance_source();
CREATE TRIGGER attendance_guard_assignment BEFORE INSERT ON attendance_assignments FOR EACH ROW EXECUTE FUNCTION humora_app.guard_attendance_source();
CREATE TRIGGER attendance_guard_leave_application BEFORE INSERT OR UPDATE ON leave_application FOR EACH ROW EXECUTE FUNCTION humora_app.guard_attendance_source();
CREATE TRIGGER attendance_guard_leave_slot BEFORE INSERT OR DELETE ON leave_slot FOR EACH ROW EXECUTE FUNCTION humora_app.guard_attendance_source();
-- Serialize calendar changes with attendance review. Historical snapshots are unaffected.
CREATE FUNCTION humora_app.serialize_attendance_calendar() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(OLD.tenant_id::text,6)); RETURN OLD;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,6)); RETURN NEW;
END $$;
CREATE TRIGGER attendance_calendar_holiday BEFORE INSERT OR UPDATE OR DELETE ON holidays FOR EACH ROW EXECUTE FUNCTION humora_app.serialize_attendance_calendar();
CREATE TRIGGER attendance_calendar_holiday_branch BEFORE INSERT OR UPDATE OR DELETE ON holiday_branches FOR EACH ROW EXECUTE FUNCTION humora_app.serialize_attendance_calendar();
CREATE TRIGGER attendance_calendar_weekly_off BEFORE INSERT OR UPDATE OR DELETE ON weekly_offs FOR EACH ROW EXECUTE FUNCTION humora_app.serialize_attendance_calendar();

CREATE FUNCTION humora_app.guard_attendance_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,6));
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'SUBMITTED' OR NEW.stage_index<>0 OR NEW.approved_by IS NOT NULL OR NEW.locked_by IS NOT NULL OR NEW.reopened_by IS NOT NULL THEN RAISE EXCEPTION 'Review must begin submitted'; END IF;
 ELSE
  IF NOT ((OLD.status='SUBMITTED' AND NEW.status='SUBMITTED' AND NEW.stage_index=OLD.stage_index+1 AND NEW.stage_index<NEW.stage_count)
   OR (OLD.status='SUBMITTED' AND NEW.status='APPROVED' AND NEW.stage_index=OLD.stage_index+1 AND NEW.stage_index=NEW.stage_count AND NEW.approved_by IS NOT NULL AND NEW.approved_by<>NEW.created_by AND NEW.approved_at IS NOT NULL)
   OR (OLD.status='SUBMITTED' AND NEW.status IN ('REJECTED','WITHDRAWN') AND NEW.stage_index=OLD.stage_index)
   OR (OLD.status='APPROVED' AND NEW.status='LOCKED' AND NEW.locked_by IS NOT NULL AND NEW.locked_at IS NOT NULL AND EXISTS(SELECT 1 FROM attendance_snapshots WHERE tenant_id=NEW.tenant_id AND review_id=NEW.id))
   OR (OLD.status IN ('APPROVED','LOCKED') AND NEW.status='REOPENED' AND NEW.reopened_by IS NOT NULL AND NEW.reopened_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'Invalid attendance review transition';
  END IF;
  IF NEW.status='REOPENED' AND EXISTS(SELECT 1 FROM attendance_snapshots s JOIN attendance_payroll_usages u ON u.tenant_id=s.tenant_id AND u.snapshot_id=s.id WHERE s.tenant_id=NEW.tenant_id AND s.review_id=NEW.id) THEN
    RAISE EXCEPTION 'Attendance is linked to finalized payroll' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER attendance_month_review_guard BEFORE INSERT OR UPDATE ON attendance_month_reviews FOR EACH ROW EXECUTE FUNCTION humora_app.guard_attendance_review();

CREATE FUNCTION humora_app.guard_attendance_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM attendance_month_reviews r WHERE r.tenant_id=NEW.tenant_id AND r.id=NEW.review_id AND r.status='APPROVED' AND r.digest=NEW.digest AND r.data=NEW.data AND r.approved_by=NEW.approved_by AND r.approved_at=NEW.approved_at) THEN
  RAISE EXCEPTION 'Snapshot requires matching approved attendance';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER attendance_snapshot_guard BEFORE INSERT ON attendance_snapshots FOR EACH ROW EXECUTE FUNCTION humora_app.guard_attendance_snapshot();
CREATE FUNCTION humora_app.guard_attendance_payroll_usage() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,6));
 IF NOT EXISTS(SELECT 1 FROM attendance_snapshots s JOIN attendance_month_reviews r ON r.tenant_id=s.tenant_id AND r.id=s.review_id WHERE s.tenant_id=NEW.tenant_id AND s.id=NEW.snapshot_id AND r.status='LOCKED') THEN
  RAISE EXCEPTION 'Finalized payroll requires a locked attendance snapshot';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER attendance_payroll_usage_guard BEFORE INSERT ON attendance_payroll_usages FOR EACH ROW EXECUTE FUNCTION humora_app.guard_attendance_payroll_usage();

INSERT INTO permissions(code,scope,module,resource,action,description,sensitive,created_at)
SELECT 'tenant.attendance.'||action,'TENANT','tenant','attendance',action,'Attendance review '||action,true,now()
FROM unnest(ARRAY['verify','lock','reopen']) action;
INSERT INTO tenant_role_permissions(tenant_id,role_id,permission_code,permission_scope,created_at)
SELECT tenant_id,id,'tenant.attendance.'||action,'TENANT',now()
FROM tenant_roles CROSS JOIN unnest(ARRAY['verify','lock','reopen']) action
WHERE is_system AND code='TENANT_ADMIN';
COMMIT;
