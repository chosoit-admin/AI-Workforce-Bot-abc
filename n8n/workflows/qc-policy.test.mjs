import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { validateQc } from './qc-policy.mjs';

const spec = readFileSync(new URL('../../docs/PRODUCT_SPEC.md', import.meta.url), 'utf8');
const rules = [...spec.matchAll(/^\s*-\s+\*\*(BR-[A-Z]+-\d+):\*\*\s+(?!\[)(?=\S)/gm)].map(match => match[1]);
const fixtures = [
  { key: 'confirmed_bug', issueNumber: 990001, classification: 'confirmed_bug',
    severity: 'high', rule: 'BR-CART-03', violations: ['BR-CART-03'],
    severityAssessment: { kind: 'limited_voucher_http_500' } },
  { key: 'expected_behavior', issueNumber: 990002, classification: 'expected_behavior',
    severity: 'unknown', rule: 'BR-AUTH-02', violations: [] },
  { key: 'needs_information', issueNumber: 990003, classification: 'needs_information',
    severity: 'unknown', rule: 'BR-CART-03', violations: [] },
];
const prompts = fixtures.map(fixture => ({ fixture: { ...fixture, revision: '2000-01-01T00:00:00Z' } }));
const [voucher, lockout, vague] = prompts;
const qc = context => ({
  issue_number: context.fixture.issueNumber,
  classification: context.fixture.classification,
  severity: context.fixture.severity,
  referenced_rules: [context.fixture.rule],
  violated_rules: context.fixture.violations,
  analysis: 'Deterministic QC assessment using the supplied evidence.',
  missing_information: context === vague ? ['HTTP response status and steps to reproduce.'] : [],
  recommended_action: 'human_review',
});
const validate = (context, result) => validateQc(result, context.fixture, rules);

for (const context of prompts) {
  test(context.fixture.key, () => {
    const expected = qc(context);
    assert.deepEqual(validate(context, JSON.stringify(expected)).qc, expected);
  });
}

const invalidCases = [
  ['malformed JSON', voucher, '{"issue_number":', /not valid JSON/],
  ['unknown referenced rule', voucher, { referenced_rules: ['BR-CART-03', 'BR-UNKNOWN-99'] }, /schema/],
  ['unknown violated rule', voucher, { violated_rules: ['BR-UNKNOWN-99'] }, /schema/],
  ['mismatched issue number', voucher, { issue_number: 900000 }, /schema/],
  ['unsupported Critical', { ...voucher, fixture: { ...voucher.fixture, severityAssessment: { kind: 'unassessed' } } },
    { severity: 'critical' }, /independently reviewed/],
  ['limited voucher cannot be Critical', voucher, { severity: 'critical' }, /requires a High/],
  ['violations must appear in references', voucher, { referenced_rules: [] }, /schema/],
  ['expected behavior cannot assert a violation', lockout, { violated_rules: ['BR-AUTH-02'] }, /schema/],
];
for (const [name, context, changes, error] of invalidCases) {
  test(name, () => {
    const raw = typeof changes === 'string' ? changes : JSON.stringify({ ...qc(context), ...changes });
    assert.throws(() => validate(context, raw), error);
  });
}

test('Critical accepts matching independently reviewed matrix evidence', () => {
  const context = { ...voucher, fixture: { ...voucher.fixture,
    severityAssessment: { kind: 'critical_evidence', criterion: 'main_flow_http_500', evidenceReference: 'synthetic-evidence-1' },
  } };
  const result = { ...qc(context), severity: 'critical', analysis: 'Valid checkout repeatedly fails with HTTP 500 across the main flow.' };
  assert.equal(validate(context, JSON.stringify(result)).qc.severity, 'critical');
});

test('confirmed bug requires at least one violated rule', () => {
  const context = { ...voucher, fixture: { ...voucher.fixture, severityAssessment: { kind: 'unassessed' } } };
  const result = { ...qc(context), violated_rules: [] };
  assert.throws(() => validate(context, JSON.stringify(result)), /schema/);
});

test('Critical confirmed bug still requires a violated rule despite reviewed evidence', () => {
  const context = { ...voucher, fixture: { ...voucher.fixture,
    severityAssessment: { kind: 'critical_evidence', criterion: 'main_flow_http_500', evidenceReference: 'synthetic-evidence-1' },
  } };
  const result = { ...qc(context), severity: 'critical', referenced_rules: [], violated_rules: [] };
  assert.throws(() => validate(context, JSON.stringify(result)), /schema/);
});
