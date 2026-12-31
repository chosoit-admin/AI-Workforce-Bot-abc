export function validateQc(raw, issue, rules) {
  if (typeof raw !== 'string' || raw.length > 16000) throw new Error('Unexpected QC response.');
  let qc;
  try {
    qc = JSON.parse(raw);
  } catch {
    throw new Error('QC response is not valid JSON.');
  }
  const expected = ['issue_number', 'classification', 'severity', 'referenced_rules', 'violated_rules',
    'analysis', 'missing_information', 'recommended_action'];
  const member = (value, options) => options.includes(value);
  const text = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 2000;
  const stringArray = value => Array.isArray(value) && value.length <= 20 && value.every(text);
  const ruleArray = value => stringArray(value) && new Set(value).size === value.length &&
    value.every(rule => rules.includes(rule));
  if (!qc || typeof qc !== 'object' || Array.isArray(qc) ||
      Object.keys(qc).length !== expected.length || !expected.every(key => Object.hasOwn(qc, key)) ||
      !Number.isSafeInteger(qc.issue_number) || qc.issue_number !== issue.issueNumber ||
      !member(qc.classification, ['confirmed_bug', 'expected_behavior', 'needs_information']) ||
      !member(qc.severity, ['critical', 'high', 'medium', 'low', 'unknown']) ||
      !member(qc.recommended_action, ['request_developer_review', 'request_information', 'human_review']) ||
      !text(qc.analysis) || !stringArray(qc.missing_information) ||
      !ruleArray(qc.referenced_rules) || !ruleArray(qc.violated_rules) ||
      !qc.violated_rules.every(rule => qc.referenced_rules.includes(rule)) ||
      (qc.classification === 'confirmed_bug' && qc.violated_rules.length === 0) ||
      (qc.classification !== 'confirmed_bug' && (qc.violated_rules.length > 0 || qc.severity !== 'unknown'))) {
    throw new Error('QC response does not match the expected schema or context.');
  }
  // Severity evidence is set by the reviewer for the same issue revision, outside model output.
  const assessment = issue.severityAssessment;
  if (assessment?.kind === 'limited_voucher_http_500' &&
      (qc.classification !== 'confirmed_bug' || qc.severity !== 'high' || !qc.violated_rules.includes('BR-CART-03'))) {
    throw new Error('Reviewed limited voucher HTTP 500 requires a High BR-CART-03 bug.');
  }
  const criticalCriteria = ['system_outage', 'payment_failure', 'data_exposure', 'widespread_login_failure', 'main_flow_http_500'];
  if (qc.severity === 'critical' && (
      assessment?.kind !== 'critical_evidence' || !criticalCriteria.includes(assessment.criterion) ||
      typeof assessment.evidenceReference !== 'string' || !assessment.evidenceReference.trim())) {
    throw new Error('Critical severity requires independently reviewed matrix evidence.');
  }
  return { qc, revision: issue.revision };
}
