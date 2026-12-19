BEGIN;
ALTER TABLE payroll_drafts ADD UNIQUE(tenant_id,period_id,employee_id,id);
CREATE TABLE payroll_workflows(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES tenants(id),version int NOT NULL CHECK(version>0),effective_month text NOT NULL CHECK(effective_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),stages jsonb NOT NULL CHECK(jsonb_typeof(stages)='array' AND jsonb_array_length(stages) BETWEEN 1 AND 5),created_by text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,id),UNIQUE(tenant_id,version));
CREATE INDEX payroll_workflow_effective ON payroll_workflows(tenant_id,effective_month);
CREATE TABLE payroll_reviews(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,period_id uuid NOT NULL,employee_id uuid NOT NULL,draft_id uuid NOT NULL,workflow_id uuid NOT NULL,version int NOT NULL CHECK(version>0),stage_index int NOT NULL DEFAULT 0 CHECK(stage_index>=0),status text NOT NULL DEFAULT 'SUBMITTED' CHECK(status IN ('SUBMITTED','APPROVED','REJECTED','INVALIDATED','FINALIZED')),digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$'),created_by text NOT NULL,created_actor_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,id),CONSTRAINT payroll_review_version UNIQUE(tenant_id,period_id,employee_id,version),FOREIGN KEY(tenant_id,period_id,employee_id,draft_id) REFERENCES payroll_drafts(tenant_id,period_id,employee_id,id),FOREIGN KEY(tenant_id,workflow_id) REFERENCES payroll_workflows(tenant_id,id));
CREATE UNIQUE INDEX payroll_review_active ON payroll_reviews(tenant_id,period_id,employee_id) WHERE status IN ('SUBMITTED','APPROVED','FINALIZED');
CREATE TABLE payroll_decisions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,review_id uuid NOT NULL,sequence int NOT NULL CHECK(sequence>0),stage_index int NOT NULL,action text NOT NULL CHECK(action IN ('SUBMIT','APPROVE_STAGE','APPROVE','REJECT','INVALIDATE','FINALIZE')),actor_id text NOT NULL,actor_user_id text NOT NULL,reason text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),FOREIGN KEY(tenant_id,review_id) REFERENCES payroll_reviews(tenant_id,id),UNIQUE(tenant_id,review_id,sequence));
CREATE TABLE finalized_payroll(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,period_id uuid NOT NULL,employee_id uuid NOT NULL,review_id uuid NOT NULL,draft_id uuid NOT NULL,snapshot_id uuid NOT NULL,data jsonb NOT NULL,digest text NOT NULL,approval_history jsonb NOT NULL,finalized_by text NOT NULL,finalized_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,id),CONSTRAINT payroll_final_employee_period UNIQUE(tenant_id,period_id,employee_id),UNIQUE(tenant_id,review_id),FOREIGN KEY(tenant_id,review_id) REFERENCES payroll_reviews(tenant_id,id),FOREIGN KEY(tenant_id,period_id,employee_id,draft_id) REFERENCES payroll_drafts(tenant_id,period_id,employee_id,id),FOREIGN KEY(tenant_id,snapshot_id) REFERENCES attendance_snapshots(tenant_id,id));
ALTER TABLE payroll_adjustments ADD COLUMN source_finalized_id uuid;
ALTER TABLE payroll_adjustments ADD FOREIGN KEY(tenant_id,source_finalized_id) REFERENCES finalized_payroll(tenant_id,id);
CREATE TABLE payroll_reversals(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,finalized_id uuid NOT NULL,reason text NOT NULL,created_by text NOT NULL,status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED')),reviewed_by text,reviewed_at timestamptz,reversal_data jsonb,created_at timestamptz NOT NULL DEFAULT now(),CHECK((status='PENDING' AND reviewed_by IS NULL AND reviewed_at IS NULL) OR (status IN ('APPROVED','REJECTED') AND reviewed_by IS NOT NULL AND reviewed_by<>created_by AND reviewed_at IS NOT NULL)),FOREIGN KEY(tenant_id,finalized_id) REFERENCES finalized_payroll(tenant_id,id));
CREATE UNIQUE INDEX payroll_one_reversal ON payroll_reversals(tenant_id,finalized_id) WHERE status IN ('PENDING','APPROVED');
CREATE TABLE payroll_period_locks(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,period_id uuid NOT NULL,created_by text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),FOREIGN KEY(tenant_id,period_id) REFERENCES payroll_periods(tenant_id,id),UNIQUE(tenant_id,period_id));
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['payroll_workflows','payroll_reviews','payroll_decisions','finalized_payroll','payroll_reversals','payroll_period_locks'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY tenant_scope ON %I TO humora_runtime USING(tenant_id=humora_app.current_tenant_id()) WITH CHECK(tenant_id=humora_app.current_tenant_id())',t);
 EXECUTE format('GRANT SELECT,INSERT ON %I TO humora_runtime',t);
END LOOP; END $$;
GRANT UPDATE(status,stage_index) ON payroll_reviews TO humora_runtime;
GRANT UPDATE(status,reviewed_by,reviewed_at,reversal_data) ON payroll_reversals TO humora_runtime;
CREATE FUNCTION humora_app.guard_payroll_locked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,6));
 IF EXISTS(SELECT 1 FROM finalized_payroll WHERE tenant_id=NEW.tenant_id AND period_id=NEW.period_id AND employee_id=NEW.employee_id)
 OR EXISTS(SELECT 1 FROM payroll_period_locks WHERE tenant_id=NEW.tenant_id AND period_id=NEW.period_id) THEN
 RAISE EXCEPTION 'Finalized payroll is locked' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payroll_lock_draft BEFORE INSERT ON payroll_drafts FOR EACH ROW EXECUTE FUNCTION humora_app.guard_payroll_locked();
CREATE TRIGGER payroll_lock_adjustment BEFORE INSERT OR UPDATE ON payroll_adjustments FOR EACH ROW EXECUTE FUNCTION humora_app.guard_payroll_locked();
CREATE FUNCTION humora_app.guard_payroll_correction_reference() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.source_finalized_id IS NOT NULL AND (NEW.kind NOT IN ('EARNING','DEDUCTION') OR NOT EXISTS(
 SELECT 1 FROM finalized_payroll f JOIN payroll_periods original ON original.tenant_id=f.tenant_id AND original.id=f.period_id JOIN payroll_periods target ON target.tenant_id=NEW.tenant_id AND target.id=NEW.period_id WHERE f.tenant_id=NEW.tenant_id AND f.id=NEW.source_finalized_id AND f.employee_id=NEW.employee_id AND original.month<target.month)) THEN RAISE EXCEPTION 'Correction requires a finalized payroll for the same employee in an earlier period'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payroll_correction_reference BEFORE INSERT ON payroll_adjustments FOR EACH ROW EXECUTE FUNCTION humora_app.guard_payroll_correction_reference();
CREATE TRIGGER payroll_lock_stat_rule BEFORE INSERT OR UPDATE ON payroll_stat_rules FOR EACH ROW EXECUTE FUNCTION humora_app.guard_payroll_locked();
CREATE TRIGGER payroll_lock_review BEFORE INSERT ON payroll_reviews FOR EACH ROW EXECUTE FUNCTION humora_app.guard_payroll_locked();
CREATE FUNCTION humora_app.guard_payroll_period_lock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE start_date date; end_date date;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,6));
 SELECT (month||'-01')::date INTO start_date FROM payroll_periods WHERE tenant_id=NEW.tenant_id AND id=NEW.period_id;
 end_date:=(start_date+interval '1 month - 1 day')::date;
 IF EXISTS(SELECT 1 FROM employees e WHERE e.tenant_id=NEW.tenant_id AND e.joining_date<=end_date AND (e.last_working_date IS NULL OR e.last_working_date>=start_date) AND NOT EXISTS(SELECT 1 FROM finalized_payroll f WHERE f.tenant_id=e.tenant_id AND f.period_id=NEW.period_id AND f.employee_id=e.id)) THEN RAISE EXCEPTION 'Finalize every eligible employee before locking payroll'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payroll_period_lock_guard BEFORE INSERT ON payroll_period_locks FOR EACH ROW EXECUTE FUNCTION humora_app.guard_payroll_period_lock();
CREATE FUNCTION humora_app.guard_payroll_review_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE stages int;
BEGIN
 SELECT jsonb_array_length(w.stages) INTO stages FROM payroll_workflows w WHERE w.tenant_id=NEW.tenant_id AND w.id=NEW.workflow_id;
 IF TG_OP='INSERT' THEN
 IF NEW.status<>'SUBMITTED' OR NEW.stage_index<>0 THEN RAISE EXCEPTION 'Review must begin submitted'; END IF;
 ELSIF NOT ((OLD.status='SUBMITTED' AND NEW.status='SUBMITTED' AND NEW.stage_index=OLD.stage_index+1 AND NEW.stage_index<stages)
 OR (OLD.status='SUBMITTED' AND NEW.status='APPROVED' AND NEW.stage_index=OLD.stage_index+1 AND NEW.stage_index=stages)
 OR (OLD.status IN ('SUBMITTED','APPROVED') AND NEW.status IN ('INVALIDATED','REJECTED') AND NEW.stage_index=OLD.stage_index)
 OR (OLD.status='APPROVED' AND NEW.status='FINALIZED' AND NEW.stage_index=stages AND EXISTS(SELECT 1 FROM finalized_payroll f WHERE f.tenant_id=NEW.tenant_id AND f.review_id=NEW.id))) THEN RAISE EXCEPTION 'Invalid payroll review transition'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payroll_review_transition BEFORE INSERT OR UPDATE ON payroll_reviews FOR EACH ROW EXECUTE FUNCTION humora_app.guard_payroll_review_transition();
CREATE FUNCTION humora_app.guard_payroll_decision_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r payroll_reviews%ROWTYPE; creator text;
BEGIN
 SELECT * INTO r FROM payroll_reviews WHERE tenant_id=NEW.tenant_id AND id=NEW.review_id;
 SELECT created_by INTO creator FROM payroll_drafts WHERE id=r.draft_id AND tenant_id=r.tenant_id;
 IF NEW.action IN ('APPROVE','APPROVE_STAGE') AND (NEW.actor_user_id IN (r.created_by,creator) OR EXISTS(SELECT 1 FROM payroll_decisions d WHERE d.tenant_id=NEW.tenant_id AND d.review_id=r.id AND d.action IN ('APPROVE','APPROVE_STAGE') AND (d.actor_user_id=NEW.actor_user_id OR d.actor_id=NEW.actor_id OR d.stage_index=NEW.stage_index))) THEN RAISE EXCEPTION 'Independent payroll approval required'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payroll_decision_guard BEFORE INSERT ON payroll_decisions FOR EACH ROW EXECUTE FUNCTION humora_app.guard_payroll_decision_insert();
CREATE FUNCTION humora_app.guard_finalized_payroll() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,6));
 IF NOT EXISTS(SELECT 1 FROM payroll_reviews r JOIN payroll_drafts d ON d.id=r.draft_id AND d.tenant_id=r.tenant_id JOIN attendance_payroll_usages u ON u.tenant_id=d.tenant_id AND u.snapshot_id=d.snapshot_id AND u.payroll_reference=NEW.id::text WHERE r.tenant_id=NEW.tenant_id AND r.id=NEW.review_id AND r.status='APPROVED' AND NEW.finalized_by<>r.created_by AND NEW.finalized_by<>d.created_by AND r.period_id=NEW.period_id AND r.employee_id=NEW.employee_id AND d.id=NEW.draft_id AND d.snapshot_id=NEW.snapshot_id AND d.data=NEW.data AND d.digest=NEW.digest AND (SELECT count(*) FROM payroll_decisions pd WHERE pd.tenant_id=r.tenant_id AND pd.review_id=r.id AND pd.action IN ('APPROVE_STAGE','APPROVE'))=r.stage_index AND NOT EXISTS(SELECT 1 FROM payroll_drafts later WHERE later.tenant_id=d.tenant_id AND later.period_id=d.period_id AND later.employee_id=d.employee_id AND later.revision>d.revision)) THEN RAISE EXCEPTION 'Finalized payroll requires the current approved draft and locked attendance linkage'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payroll_final_guard BEFORE INSERT ON finalized_payroll FOR EACH ROW EXECUTE FUNCTION humora_app.guard_finalized_payroll();
CREATE FUNCTION humora_app.guard_payroll_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (TG_OP='INSERT' AND NEW.status<>'PENDING') OR (TG_OP='UPDATE' AND (OLD.status<>'PENDING' OR NEW.status NOT IN ('APPROVED','REJECTED'))) OR ((NEW.status='APPROVED') IS DISTINCT FROM (NEW.reversal_data IS NOT NULL)) THEN RAISE EXCEPTION 'Invalid reversal transition'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payroll_reversal_guard BEFORE INSERT OR UPDATE ON payroll_reversals FOR EACH ROW EXECUTE FUNCTION humora_app.guard_payroll_reversal();
INSERT INTO permissions(code,scope,module,resource,action,description,sensitive,created_at) SELECT 'tenant.payroll.'||a,'TENANT','tenant','payroll',a,'Payroll review '||a,true,now() FROM unnest(ARRAY['approve','finalize','reverse','review_reversal']) a;
INSERT INTO tenant_role_permissions(tenant_id,role_id,permission_code,permission_scope,created_at) SELECT tenant_id,tenant_roles.id,p.code,'TENANT',now() FROM tenant_roles CROSS JOIN permissions p WHERE is_system AND tenant_roles.code='TENANT_ADMIN' AND p.code IN ('tenant.payroll.approve','tenant.payroll.finalize','tenant.payroll.reverse','tenant.payroll.review_reversal');
COMMIT;
