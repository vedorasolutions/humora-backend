BEGIN;
CREATE TABLE formula_templates (
 code text PRIMARY KEY, name text NOT NULL, statutory boolean NOT NULL, rule jsonb NOT NULL
);
CREATE TABLE formula_versions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 code text NOT NULL REFERENCES formula_templates(code),
 version integer NOT NULL CHECK(version > 0),
 rule jsonb NOT NULL,
 dependency_snapshot jsonb NOT NULL,
 dependency_version_ids jsonb NOT NULL,
 status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','TESTED','APPROVED','ACTIVE')),
 effective_from date NOT NULL,
 created_by text NOT NULL,
 approved_by text,
 approved_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,code,version)
);
CREATE INDEX formula_versions_lookup ON formula_versions(tenant_id,code,status,effective_from);
CREATE UNIQUE INDEX formula_active_date ON formula_versions(tenant_id,code,effective_from) WHERE status='ACTIVE';
GRANT SELECT ON formula_templates TO humora_runtime;
GRANT SELECT, INSERT ON formula_versions TO humora_runtime;
GRANT UPDATE(status, approved_by, approved_at) ON formula_versions TO humora_runtime;
ALTER TABLE formula_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE formula_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON formula_versions FOR ALL TO humora_runtime
 USING (tenant_id = humora_app.current_tenant_id()) WITH CHECK (tenant_id = humora_app.current_tenant_id());
INSERT INTO permissions(code,scope,module,resource,action,description,sensitive,created_at)
SELECT 'tenant.formulas.'||action,'TENANT','tenant','formulas',action,'Formula library '||action,true,now()
FROM unnest(ARRAY['read','manage','approve']) action;
INSERT INTO tenant_role_permissions(tenant_id,role_id,permission_code,permission_scope,created_at)
SELECT tenant_id,id,'tenant.formulas.'||action,'TENANT',now()
FROM tenant_roles CROSS JOIN unnest(ARRAY['read','manage','approve']) action
WHERE is_system AND code='TENANT_ADMIN';
INSERT INTO formula_templates VALUES ('SAL-001','Monthly CTC',false,'{"kind": "formula", "expression": "ANNUAL_CTC / 12", "variables": {"ANNUAL_CTC": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('SAL-002','Basic salary',false,'{"kind": "percentage", "expression": "TARGET_GROSS * BASIC_RATE", "variables": {"TARGET_GROSS": "decimal", "BASIC_RATE": "decimal"}, "parameters": {"BASIC_RATE": "0.50"}, "dependencies": {}, "precision": 2, "tests": [{"inputs": {"TARGET_GROSS": "50000"}, "expected": "25000.00"}]}'::jsonb);
INSERT INTO formula_templates VALUES ('SAL-003','HRA',false,'{"kind": "percentage", "expression": "BASIC * HRA_RATE", "variables": {"BASIC": "decimal", "HRA_RATE": "decimal"}, "parameters": {"HRA_RATE": "0.40"}, "dependencies": {}, "precision": 2, "tests": [{"inputs": {"BASIC": "25000"}, "expected": "10000.00"}]}'::jsonb);
INSERT INTO formula_templates VALUES ('SAL-004','DA',false,'{"kind": "percentage", "expression": "BASIC * DA_RATE", "variables": {"BASIC": "decimal", "DA_RATE": "decimal"}, "parameters": {"DA_RATE": "0"}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('SAL-005','Conveyance',false,'{"kind": "fixed", "currency": "INR", "expression": "CONVEYANCE_AMOUNT", "variables": {"CONVEYANCE_AMOUNT": "decimal"}, "parameters": {"CONVEYANCE_AMOUNT": "1600"}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('SAL-006','Medical',false,'{"kind": "fixed", "currency": "INR", "expression": "MEDICAL_AMOUNT", "variables": {"MEDICAL_AMOUNT": "decimal"}, "parameters": {"MEDICAL_AMOUNT": "1500"}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('SAL-007','Special allowance',false,'{"kind": "formula", "expression": "TARGET_GROSS - SUM(OTHER_FIXED_EARNINGS)", "variables": {"TARGET_GROSS": "decimal", "OTHER_FIXED_EARNINGS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": [{"inputs": {"TARGET_GROSS": "50000", "OTHER_FIXED_EARNINGS": ["38100"]}, "expected": "11900.00"}], "minimum": "0"}'::jsonb);
INSERT INTO formula_templates VALUES ('SAL-008','Performance bonus',false,'{"kind": "percentage", "expression": "BONUS_BASE * BONUS_RATE", "variables": {"BONUS_BASE": "decimal", "BONUS_RATE": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('SAL-009','Incentive',false,'{"kind": "manual", "expression": "INCENTIVE_AMOUNT", "variables": {"INCENTIVE_AMOUNT": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('SAL-010','Overtime amount',false,'{"kind": "formula", "expression": "HOURLY_RATE * OT_HOURS * OT_MULTIPLIER", "variables": {"HOURLY_RATE": "decimal", "OT_HOURS": "decimal", "OT_MULTIPLIER": "decimal"}, "parameters": {"OT_MULTIPLIER": "2"}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('SAL-011','Gross earnings',false,'{"kind": "formula", "expression": "SUM(EARNING_COMPONENTS)", "variables": {"EARNING_COMPONENTS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('SAL-012','Hourly rate',false,'{"kind": "formula", "expression": "OT_BASE_SALARY / STANDARD_MONTHLY_HOURS", "variables": {"OT_BASE_SALARY": "decimal", "STANDARD_MONTHLY_HOURS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('SAL-013','Annual CTC',false,'{"kind": "formula", "expression": "SUM(ANNUAL_CTC_COMPONENTS)", "variables": {"ANNUAL_CTC_COMPONENTS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('SAL-014','Target gross from CTC',false,'{"kind": "formula", "expression": "MONTHLY_CTC - NON_GROSS_CTC_COMPONENTS", "variables": {"MONTHLY_CTC": "decimal", "NON_GROSS_CTC_COMPONENTS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": [], "minimum": "0"}'::jsonb);
INSERT INTO formula_templates VALUES ('DED-001','Loan recovery',false,'{"kind": "formula", "expression": "MIN(EMI_AMOUNT, OUTSTANDING_LOAN)", "variables": {"EMI_AMOUNT": "decimal", "OUTSTANDING_LOAN": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": [], "minimum": "0"}'::jsonb);
INSERT INTO formula_templates VALUES ('DED-002','Advance recovery',false,'{"kind": "manual", "expression": "APPROVED_RECOVERY_AMOUNT", "variables": {"APPROVED_RECOVERY_AMOUNT": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('DED-003','Other deduction',false,'{"kind": "manual", "expression": "APPROVED_DEDUCTION_AMOUNT", "variables": {"APPROVED_DEDUCTION_AMOUNT": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('DED-004','Insurance',false,'{"kind": "manual", "expression": "EMPLOYEE_INSURANCE_AMOUNT", "variables": {"EMPLOYEE_INSURANCE_AMOUNT": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('DED-005','LOP deduction',false,'{"kind": "formula", "expression": "PRORATABLE_SALARY / SALARY_DAYS * LOP_DAYS", "variables": {"PRORATABLE_SALARY": "decimal", "SALARY_DAYS": "decimal", "LOP_DAYS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('DED-006','Total deductions',false,'{"kind": "formula", "expression": "SUM(APPLICABLE_DEDUCTIONS)", "variables": {"APPLICABLE_DEDUCTIONS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('DED-007','Net salary',false,'{"kind": "formula", "expression": "GROSS_PAYABLE_EARNINGS - TOTAL_DEDUCTIONS", "variables": {"GROSS_PAYABLE_EARNINGS": "decimal", "TOTAL_DEDUCTIONS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": [], "minimum": "0"}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-001','Shift duration',false,'{"kind": "formula", "expression": "SHIFT_END - SHIFT_START", "variables": {"SHIFT_END": "decimal", "SHIFT_START": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": [], "minimum": "0"}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-002','Standard minutes',false,'{"kind": "formula", "expression": "SHIFT_DURATION - SCHEDULED_BREAK", "variables": {"SHIFT_DURATION": "decimal", "SCHEDULED_BREAK": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": [], "minimum": "0"}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-003','Gross worked minutes',false,'{"kind": "formula", "expression": "SUM(VALID_IN_OUT_INTERVALS)", "variables": {"VALID_IN_OUT_INTERVALS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-004','Net worked minutes',false,'{"kind": "formula", "expression": "MAX(0, GROSS_WORKED_MINUTES - UNPAID_BREAK_WITHIN_INTERVALS)", "variables": {"GROSS_WORKED_MINUTES": "decimal", "UNPAID_BREAK_WITHIN_INTERVALS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-005','Working hours',false,'{"kind": "formula", "expression": "NET_WORKED_MINUTES / 60", "variables": {"NET_WORKED_MINUTES": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-006','Late minutes',false,'{"kind": "formula", "expression": "MAX(0, FIRST_IN - SHIFT_START - LATE_GRACE)", "variables": {"FIRST_IN": "decimal", "SHIFT_START": "decimal", "LATE_GRACE": "decimal"}, "parameters": {"LATE_GRACE": "15"}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-007','Early minutes',false,'{"kind": "formula", "expression": "MAX(0, SHIFT_END - LAST_OUT - EARLY_GRACE)", "variables": {"SHIFT_END": "decimal", "LAST_OUT": "decimal", "EARLY_GRACE": "decimal"}, "parameters": {"EARLY_GRACE": "15"}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-008','Shortfall minutes',false,'{"kind": "formula", "expression": "MAX(0, STANDARD_MINUTES - NET_WORKED_MINUTES)", "variables": {"STANDARD_MINUTES": "decimal", "NET_WORKED_MINUTES": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-009','Eligible OT minutes',false,'{"kind": "formula", "expression": "MAX(0, NET_WORKED_MINUTES - OT_THRESHOLD)", "variables": {"NET_WORKED_MINUTES": "decimal", "OT_THRESHOLD": "decimal"}, "parameters": {"OT_THRESHOLD": "480"}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-010','Overtime hours',false,'{"kind": "formula", "expression": "APPROVED_OT_MINUTES / 60", "variables": {"APPROVED_OT_MINUTES": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-011','Attendance percentage',false,'{"kind": "formula", "expression": "PRESENT_DAY_EQUIVALENTS / ELIGIBLE_WORKING_DAYS * 100", "variables": {"PRESENT_DAY_EQUIVALENTS": "decimal", "ELIGIBLE_WORKING_DAYS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-012','Excess late count',false,'{"kind": "formula", "expression": "MAX(0, LATE_COUNT - ALLOWED_LATE_COUNT)", "variables": {"LATE_COUNT": "decimal", "ALLOWED_LATE_COUNT": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-013','Late penalty days',false,'{"kind": "formula", "expression": "FLOOR(EXCESS_LATE_COUNT / PENALTY_GROUP) * PENALTY_DAY_VALUE", "variables": {"EXCESS_LATE_COUNT": "decimal", "PENALTY_GROUP": "decimal", "PENALTY_DAY_VALUE": "decimal"}, "parameters": {"PENALTY_GROUP": "1", "PENALTY_DAY_VALUE": "0"}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-014','Early departure count',false,'{"kind": "formula", "expression": "COUNT(EARLY_DEPARTURE_EVENTS)", "variables": {"EARLY_DEPARTURE_EVENTS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('ATT-015','Approved monthly OT',false,'{"kind": "formula", "expression": "SUM(APPROVED_DAILY_OT_MINUTES) / 60", "variables": {"APPROVED_DAILY_OT_MINUTES": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-001','Calendar days',false,'{"kind": "formula", "expression": "DAYS_IN_MONTH", "variables": {"DAYS_IN_MONTH": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-002','Working days',false,'{"kind": "formula", "expression": "COUNT(SCHEDULED_WORKING_DATES)", "variables": {"SCHEDULED_WORKING_DATES": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-003','Present days',false,'{"kind": "formula", "expression": "COUNT(FULL_PRESENT_DAYS)", "variables": {"FULL_PRESENT_DAYS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-004','Half days',false,'{"kind": "formula", "expression": "COUNT(HALF_PRESENT_DAYS)", "variables": {"HALF_PRESENT_DAYS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-005','Present equivalents',false,'{"kind": "formula", "expression": "FULL_PRESENT_DAYS + HALF_PRESENT_DAYS * 0.5", "variables": {"FULL_PRESENT_DAYS": "decimal", "HALF_PRESENT_DAYS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-006','Paid leave',false,'{"kind": "formula", "expression": "SUM(PAID_LEAVE_DAY_FRACTIONS)", "variables": {"PAID_LEAVE_DAY_FRACTIONS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-007','Unpaid leave',false,'{"kind": "formula", "expression": "SUM(UNPAID_LEAVE_DAY_FRACTIONS)", "variables": {"UNPAID_LEAVE_DAY_FRACTIONS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-008','Absent days',false,'{"kind": "formula", "expression": "SUM(ABSENT_DAY_FRACTIONS)", "variables": {"ABSENT_DAY_FRACTIONS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-009','Holiday days',false,'{"kind": "formula", "expression": "COUNT(ELIGIBLE_HOLIDAY_DATES)", "variables": {"ELIGIBLE_HOLIDAY_DATES": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-010','Weekly-off days',false,'{"kind": "formula", "expression": "COUNT(ELIGIBLE_WEEKLY_OFF_DATES)", "variables": {"ELIGIBLE_WEEKLY_OFF_DATES": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-011','Paid off days',false,'{"kind": "formula", "expression": "COUNT(ELIGIBLE_PAID_OFF_DATES)", "variables": {"ELIGIBLE_PAID_OFF_DATES": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-012','Payable days',false,'{"kind": "formula", "expression": "PRESENT_EQUIVALENTS + PAID_LEAVE_DAYS + PAID_OFF_DAYS", "variables": {"PRESENT_EQUIVALENTS": "decimal", "PAID_LEAVE_DAYS": "decimal", "PAID_OFF_DAYS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-013','LOP days',false,'{"kind": "formula", "expression": "ELIGIBLE_SALARY_DAYS - PAYABLE_DAYS", "variables": {"ELIGIBLE_SALARY_DAYS": "decimal", "PAYABLE_DAYS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": [], "minimum": "0"}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-014','Monthly OT',false,'{"kind": "formula", "expression": "SUM(APPROVED_OT_HOURS)", "variables": {"APPROVED_OT_HOURS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-015','Late count',false,'{"kind": "formula", "expression": "COUNT(LATE_ARRIVAL_EVENTS)", "variables": {"LATE_ARRIVAL_EVENTS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('MAT-016','Pending count',false,'{"kind": "formula", "expression": "COUNT(UNRESOLVED_ATTENDANCE_DATES)", "variables": {"UNRESOLVED_ATTENDANCE_DATES": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-001','Per-day salary',false,'{"kind": "formula", "expression": "MONTHLY_GROSS / SALARY_DAYS", "variables": {"MONTHLY_GROSS": "decimal", "SALARY_DAYS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-002','Payable ratio',false,'{"kind": "formula", "expression": "PAYABLE_DAYS / SALARY_DAYS", "variables": {"PAYABLE_DAYS": "decimal", "SALARY_DAYS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": [], "minimum": "0", "maximum": "1"}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-003','Payable basic',false,'{"kind": "formula", "expression": "BASIC * PAYABLE_RATIO", "variables": {"BASIC": "decimal", "PAYABLE_RATIO": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-004','Payable HRA',false,'{"kind": "formula", "expression": "HRA * PAYABLE_RATIO", "variables": {"HRA": "decimal", "PAYABLE_RATIO": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-005','Payable allowance',false,'{"kind": "formula", "expression": "ALLOWANCE * PAYABLE_RATIO", "variables": {"ALLOWANCE": "decimal", "PAYABLE_RATIO": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-006','Non-prorated allowance',false,'{"kind": "formula", "expression": "ALLOWANCE_AMOUNT", "variables": {"ALLOWANCE_AMOUNT": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-007','Gross payable',false,'{"kind": "formula", "expression": "SUM(PAYABLE_EARNING_COMPONENTS)", "variables": {"PAYABLE_EARNING_COMPONENTS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-008','OT earnings',false,'{"kind": "formula", "expression": "HOURLY_RATE * APPROVED_OT_HOURS * OT_MULTIPLIER", "variables": {"HOURLY_RATE": "decimal", "APPROVED_OT_HOURS": "decimal", "OT_MULTIPLIER": "decimal"}, "parameters": {"OT_MULTIPLIER": "2"}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-009','Arrears',false,'{"kind": "formula", "expression": "REVISED_ELIGIBLE_EARNINGS - PREVIOUS_ELIGIBLE_EARNINGS", "variables": {"REVISED_ELIGIBLE_EARNINGS": "decimal", "PREVIOUS_ELIGIBLE_EARNINGS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-010','Total earnings',false,'{"kind": "formula", "expression": "GROSS_PAYABLE + OT_EARNINGS + BONUS + ARREARS", "variables": {"GROSS_PAYABLE": "decimal", "OT_EARNINGS": "decimal", "BONUS": "decimal", "ARREARS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-011','Total deductions',false,'{"kind": "formula", "expression": "SUM(APPLICABLE_DEDUCTIONS)", "variables": {"APPLICABLE_DEDUCTIONS": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-012','Net salary',false,'{"kind": "formula", "expression": "TOTAL_EARNINGS - TOTAL_DEDUCTIONS", "variables": {"TOTAL_EARNINGS": "decimal", "TOTAL_DEDUCTIONS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": [], "minimum": "0"}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-013','Rounded net',false,'{"kind": "formula", "expression": "ROUND(NET_SALARY, CURRENCY_PRECISION)", "variables": {"NET_SALARY": "decimal", "CURRENCY_PRECISION": "decimal"}, "parameters": {"CURRENCY_PRECISION": "2"}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-014','Employer cost',false,'{"kind": "formula", "expression": "TOTAL_EARNINGS + EMPLOYER_CONTRIBUTIONS + OTHER_EMPLOYER_COSTS", "variables": {"TOTAL_EARNINGS": "decimal", "EMPLOYER_CONTRIBUTIONS": "decimal", "OTHER_EMPLOYER_COSTS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-015','Payroll total',false,'{"kind": "formula", "expression": "SUM(EMPLOYEE_NET_SALARIES)", "variables": {"EMPLOYEE_NET_SALARIES": "list"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-016','Eligible start',false,'{"kind": "formula", "expression": "MAX(MONTH_START, JOINING_DATE)", "variables": {"MONTH_START": "decimal", "JOINING_DATE": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 0, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-017','Eligible end',false,'{"kind": "formula", "expression": "MIN(MONTH_END, LAST_WORKING_DATE_OR_MONTH_END)", "variables": {"MONTH_END": "decimal", "LAST_WORKING_DATE_OR_MONTH_END": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 0, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-018','Eligible days',false,'{"kind": "formula", "expression": "COUNT_ELIGIBLE_DAYS(START, END, BASIS)", "variables": {"START": "decimal", "END": "decimal", "BASIS": "list"}, "parameters": {}, "dependencies": {}, "precision": 0, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('PAY-019','Join/exit salary',false,'{"kind": "formula", "expression": "MONTHLY_SALARY * PAYABLE_DAYS / SALARY_DAYS", "variables": {"MONTHLY_SALARY": "decimal", "PAYABLE_DAYS": "decimal", "SALARY_DAYS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('STAT-001','Employee PF',true,'{"kind": "formula", "expression": "APPLICABLE_PF_WAGES * EMPLOYEE_PF_RATE", "variables": {"APPLICABLE_PF_WAGES": "decimal", "EMPLOYEE_PF_RATE": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('STAT-002','Employer PF',true,'{"kind": "formula", "expression": "APPLICABLE_PF_WAGES * EMPLOYER_PF_RATE", "variables": {"APPLICABLE_PF_WAGES": "decimal", "EMPLOYER_PF_RATE": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('STAT-003','Employer EPS',true,'{"kind": "formula", "expression": "APPLICABLE_EPS_WAGES * EPS_RATE", "variables": {"APPLICABLE_EPS_WAGES": "decimal", "EPS_RATE": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('STAT-004','Employer EPF',true,'{"kind": "formula", "expression": "EMPLOYER_PF_CONTRIBUTION - EPS_CONTRIBUTION", "variables": {"EMPLOYER_PF_CONTRIBUTION": "decimal", "EPS_CONTRIBUTION": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": [], "minimum": "0"}'::jsonb);
INSERT INTO formula_templates VALUES ('STAT-005','Employee ESI',true,'{"kind": "formula", "expression": "APPLICABLE_ESI_WAGES * EMPLOYEE_ESI_RATE", "variables": {"APPLICABLE_ESI_WAGES": "decimal", "EMPLOYEE_ESI_RATE": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('STAT-006','Employer ESI',true,'{"kind": "formula", "expression": "APPLICABLE_ESI_WAGES * EMPLOYER_ESI_RATE", "variables": {"APPLICABLE_ESI_WAGES": "decimal", "EMPLOYER_ESI_RATE": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('STAT-007','Professional tax',true,'{"kind": "formula", "expression": "LOOKUP_SLAB(STATE, WAGES, PERIOD)", "variables": {"STATE": "decimal", "WAGES": "decimal", "PERIOD": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('STAT-008','Labour welfare fund',true,'{"kind": "formula", "expression": "LOOKUP_LWF_RULE(STATE, ELIGIBILITY, PERIOD)", "variables": {"STATE": "decimal", "ELIGIBILITY": "decimal", "PERIOD": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('STAT-009','Projected taxable income',true,'{"kind": "formula", "expression": "PROJECTED_TAXABLE_EARNINGS - ELIGIBLE_EXEMPTIONS - ELIGIBLE_DEDUCTIONS", "variables": {"PROJECTED_TAXABLE_EARNINGS": "decimal", "ELIGIBLE_EXEMPTIONS": "decimal", "ELIGIBLE_DEDUCTIONS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('STAT-010','Annual tax',true,'{"kind": "formula", "expression": "CALCULATE_TAX(TAXABLE_INCOME, REGIME, FINANCIAL_YEAR)", "variables": {"TAXABLE_INCOME": "decimal", "REGIME": "decimal", "FINANCIAL_YEAR": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('STAT-011','Indicative TDS',true,'{"kind": "formula", "expression": "MAX(0, PROJECTED_ANNUAL_TAX - TDS_ALREADY_DEDUCTED) / REMAINING_PERIODS", "variables": {"PROJECTED_ANNUAL_TAX": "decimal", "TDS_ALREADY_DEDUCTED": "decimal", "REMAINING_PERIODS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('STAT-012','Gratuity provision',true,'{"kind": "formula", "expression": "ELIGIBLE_GRATUITY_WAGES * PROVISION_RATE", "variables": {"ELIGIBLE_GRATUITY_WAGES": "decimal", "PROVISION_RATE": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
INSERT INTO formula_templates VALUES ('STAT-013','Statutory bonus',true,'{"kind": "formula", "expression": "ELIGIBLE_BONUS_WAGES * APPLICABLE_BONUS_RATE", "variables": {"ELIGIBLE_BONUS_WAGES": "decimal", "APPLICABLE_BONUS_RATE": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "tests": []}'::jsonb);
CREATE FUNCTION humora_app.guard_formula_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' OR NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL THEN
      RAISE EXCEPTION 'Formula must begin as a draft';
    END IF;
  ELSE
    IF NOT ((OLD.status = 'DRAFT' AND NEW.status = 'TESTED')
      OR (OLD.status = 'TESTED' AND NEW.status = 'APPROVED')
      OR (OLD.status = 'APPROVED' AND NEW.status = 'ACTIVE')) THEN
      RAISE EXCEPTION 'Invalid formula lifecycle transition';
    END IF;
    IF NEW.status IN ('APPROVED','ACTIVE') AND
       (NEW.approved_by IS NULL OR NEW.approved_at IS NULL OR NEW.approved_by = NEW.created_by) THEN
      RAISE EXCEPTION 'Independent formula approval required';
    END IF;
    IF NEW.status = 'ACTIVE' AND (SELECT statutory FROM formula_templates WHERE code = NEW.code) THEN
      RAISE EXCEPTION 'Statutory formula activation blocked';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER formula_version_guard BEFORE INSERT OR UPDATE ON formula_versions
FOR EACH ROW EXECUTE FUNCTION humora_app.guard_formula_version();
COMMIT;
