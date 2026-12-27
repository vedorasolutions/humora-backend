UPDATE formula_templates
SET name = 'Basic Salary',
    rule = '{"kind": "percentage", "expression": "TARGET_GROSS * BASIC_PERCENTAGE / 100", "variables": {"TARGET_GROSS": "decimal", "BASIC_PERCENTAGE": "decimal"}, "parameters": {"BASIC_PERCENTAGE": "50"}, "dependencies": {}, "precision": 2, "minimum": "0", "tests": [{"inputs": {"TARGET_GROSS": "40000"}, "expected": "20000.00"}, {"inputs": {"TARGET_GROSS": "0"}, "expected": "0.00"}, {"inputs": {"TARGET_GROSS": "0.01"}, "expected": "0.01"}]}'::jsonb
WHERE code = 'SAL-002';
