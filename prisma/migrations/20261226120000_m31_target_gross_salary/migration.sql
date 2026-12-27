UPDATE formula_templates
SET name = 'Target Gross Salary',
    rule = '{"kind": "formula", "expression": "MONTHLY_CTC - EMPLOYER_CONTRIBUTIONS - OTHER_CTC_COSTS", "variables": {"MONTHLY_CTC": "decimal", "EMPLOYER_CONTRIBUTIONS": "decimal", "OTHER_CTC_COSTS": "decimal"}, "parameters": {}, "dependencies": {}, "precision": 2, "minimum": "0", "tests": [{"inputs": {"MONTHLY_CTC": "50000", "EMPLOYER_CONTRIBUTIONS": "2357.14", "OTHER_CTC_COSTS": "500"}, "expected": "47142.86"}, {"inputs": {"MONTHLY_CTC": "500", "EMPLOYER_CONTRIBUTIONS": "200", "OTHER_CTC_COSTS": "300"}, "expected": "0.00"}, {"inputs": {"MONTHLY_CTC": "0", "EMPLOYER_CONTRIBUTIONS": "0", "OTHER_CTC_COSTS": "0"}, "expected": "0.00"}]}'::jsonb
WHERE code = 'SAL-014';
