INSERT INTO formula_templates VALUES (
 'LEV-001','Leave earned entitlement',false,
 '{"kind":"formula","expression":"ELIGIBLE_UNITS / THRESHOLD * CREDIT_QUANTITY","variables":{"ELIGIBLE_UNITS":"decimal","THRESHOLD":"decimal","CREDIT_QUANTITY":"decimal"},"parameters":{},"dependencies":{},"precision":4,"minimum":"0","tests":[{"inputs":{"ELIGIBLE_UNITS":"63","THRESHOLD":"42","CREDIT_QUANTITY":"1"},"expected":"1.5000"}]}'::jsonb
);
