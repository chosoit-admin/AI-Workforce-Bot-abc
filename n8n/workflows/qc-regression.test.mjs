import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const load = name => JSON.parse(readFileSync(new URL(name + '.json', import.meta.url)));
const main = load('AIWF-ABC-01-Bug-Triage');
const harness = load('AIWF-ABC-TEST-QC');
const run = (workflow, name, inputs, previous = {}) => {
  const code = workflow.nodes.find(node => node.name === name).parameters.jsCode;
  const first = json => ({ first: () => ({ json }) });
  return new Function('$input', '$', code)(
    { ...first(inputs[0]), all: () => inputs.map(json => ({ json })) },
    node => ({ ...first(previous[node]?.[0]), all: () => previous[node].map(json => ({ json })) }),
  ).map(item => item.json);
};

const prompts = run(harness, 'Build Prompts from Pinned Synthetic Inputs', []);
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
test('harness controls and valid Slack preview use the exported node logic', () => {
  const checked = run(harness, 'Assert Invalid Responses Rejected', prompts);
  assert.equal(checked[0].negative_checks.length, 5);
  assert.ok(checked[0].negative_checks.every(result =>
    result.result === 'pass' && !result.preview_reached && !result.approval_reached));
  const outcomes = run(harness, 'Validate and Compare Live QC Results',
    prompts.map(context => ({ text: JSON.stringify(qc(context)) })),
    { 'Assert Invalid Responses Rejected': checked });
  const results = run(harness, 'Verify Slack Preview and Pending Approval', outcomes);
  assert.ok(results.every(result => result.status === 'pass' && result.slack_preview.channel === 'C0CP31WCRB3'));
  assert.ok(results.every(result => result.approval_status === 'pending_human_approval' && result.slack_preview.mrkdwn === false));
  assert.match(results[1].slack_preview.text, /Rules referenced: BR-AUTH-02\nRules violated: None/);
});

test('invalid responses never reach preview or approval output', () => {
  const inputs = [
    { text: JSON.stringify(qc(voucher)) },
    { text: '{' },
    { text: JSON.stringify({ ...qc(vague), referenced_rules: ['BR-UNKNOWN-99'] }) },
  ];
  const outcomes = run(harness, 'Validate and Compare Live QC Results', inputs,
    { 'Assert Invalid Responses Rejected': prompts });
  const outputs = run(harness, 'Verify Slack Preview and Pending Approval', outcomes);
  for (const invalid of outputs.slice(1)) {
    assert.equal(invalid.status, 'fail');
    assert.equal(invalid.preview_reached, false);
    assert.equal(invalid.approval_reached, false);
    assert.equal(invalid.slack_preview, undefined);
    assert.equal(invalid.approval_status, undefined);
  }
  assert.equal(main.connections['Validate QC JSON'].main[0][0].node, 'Render Slack Preview');
  assert.equal(main.nodes.find(node => node.name === 'Validate QC JSON').onError, undefined);
});

test('harness detects a schema-valid but wrong severity', () => {
  const contexts = prompts.map(context => ({
    ...context, fixture: { ...context.fixture, severityAssessment: { kind: 'unassessed' } },
  }));
  const inputs = prompts.map(context => ({ text: JSON.stringify(qc(context)) }));
  inputs[0].text = JSON.stringify({ ...qc(voucher), severity: 'medium' });
  const results = run(harness, 'Validate and Compare Live QC Results', inputs,
    { 'Assert Invalid Responses Rejected': contexts });
  assert.equal(results[0].status, 'fail');
  assert.equal(results[0].actual.severity, 'medium');
});

test('manual intake binds the sanitized field map to the reviewed revision', () => {
  const issue = {
    number: 111,
    updated_at: '2000-01-01T00:00:00Z',
    body: '### Module / Thành phần liên quan\n\nFrontend / UI\n\n' +
      '### Hành vi mong đợi (Expected Behavior)\n\n_No response_\n\n' +
      '### Error Logs / Stack Trace / Payload\n\nSYNTHETIC RAW LOG',
  };
  const review = {
    issueNumber: issue.number,
    reviewedRevision: issue.updated_at,
    reviewedFields: { component: 'Frontend / UI' },
  };
  const sanitize = input => run(main, 'Sanitize Reviewed Issue', [input], { 'Configure Manual Test': [review] })[0];
  assert.deepEqual(sanitize(issue).fields, review.reviewedFields);
  assert.throws(() => sanitize({ ...issue, updated_at: '2000-01-02T00:00:00Z' }), /reviewed issue revision/);
  assert.throws(() => sanitize({ ...issue, body: issue.body.replace('Frontend / UI', 'Backend') }), /reviewed payload/);
});

test('exports are inactive, connected and free of runtime bindings', () => {
  const allowed = new Set([
    'n8n-nodes-base.manualTrigger', 'n8n-nodes-base.code', 'n8n-nodes-base.github',
    '@n8n/n8n-nodes-langchain.chainLlm', '@n8n/n8n-nodes-langchain.lmChatOpenAi',
  ]);
  for (const [workflow, count] of [[main, 12], [harness, 7]]) {
    assert.equal(workflow.active, false);
    assert.equal(workflow.nodes.length, count);
    assert.equal(workflow.nodes.filter(node => /trigger/i.test(node.type)).length, 1);
    assert.equal(workflow.nodes[0].type, 'n8n-nodes-base.manualTrigger');
    const names = new Set(workflow.nodes.map(node => node.name));
    assert.equal(names.size, count);
    for (const [source, outputs] of Object.entries(workflow.connections)) {
      assert.ok(names.has(source));
      for (const edge of Object.values(outputs).flat(2)) assert.ok(names.has(edge.node));
    }
    assert.ok(workflow.nodes.every(node => !node.credentials && allowed.has(node.type)));
    assert.ok(workflow.nodes.filter(node => node.type === 'n8n-nodes-base.github').every(node =>
      workflow === main && ['issue', 'file'].includes(node.parameters.resource) && node.parameters.operation === 'get'));
    assert.equal(workflow.pinData, undefined);
    assert.equal(workflow.activeVersionId, undefined);
    for (const node of workflow.nodes.filter(node => node.parameters.jsCode)) {
      assert.doesNotThrow(() => new Function(node.parameters.jsCode));
    }
  }
  assert.ok(prompts[0].system.includes(readFileSync(new URL('../../agents/qc-agent.md', import.meta.url), 'utf8')));
  assert.ok(prompts[0].system.includes(readFileSync(new URL('../../docs/PRODUCT_SPEC.md', import.meta.url), 'utf8')));
  assert.throws(() => run(main, 'Configure Manual Test', []), /reviewed GitHub/);
  const params = (workflow, name) => workflow.nodes.find(node => node.name === name).parameters;
  const code = (workflow, name) => params(workflow, name).jsCode;
  const config = code(main, 'Configure Manual Test');
  const pin = /^const policyCommit = '([a-f0-9]{40})';$/m.exec(config)?.[1];
  assert.ok(pin);
  assert.match(config, /^const issueNumber = 0;$/m);
  assert.match(config, /^const reviewedRevision = '';$/m);
  assert.match(config, /^const reviewedFields = null;$/m);
  for (const name of ['Load Product Spec', 'Load QC Agent Prompt']) {
    assert.equal(params(main, name).additionalParameters.reference,
      "={{ $('Configure Manual Test').first().json.policyCommit }}");
  }
  const pinnedFile = path => execFileSync('git', ['show', pin + ':' + path], { encoding: 'utf8' });
  const build = code(harness, 'Build Prompts from Pinned Synthetic Inputs');
  assert.ok(build.includes(code(main, 'Build ModelArk Prompt')));
  for (const [key, path] of [['spec', 'docs/PRODUCT_SPEC.md'], ['qc', 'agents/qc-agent.md']]) {
    assert.ok(build.includes('const ' + key + ' = ' + JSON.stringify(pinnedFile(path)) + ';'));
  }
  const validator = code(main, 'Validate QC JSON');
  assert.ok(validator.includes(pinnedFile('n8n/workflows/qc-policy.mjs').trimEnd().replace(/^export /, '')));
  for (const name of ['Assert Invalid Responses Rejected', 'Validate and Compare Live QC Results']) {
    assert.ok(code(harness, name).includes(validator));
  }
  const review = code(harness, 'Verify Slack Preview and Pending Approval');
  assert.ok(review.includes(code(main, 'Render Slack Preview')));
  assert.ok(review.includes("rules_commit: '" + pin + "'"));
  assert.ok(code(main, 'Set Approval Pending').includes("rules_commit: $('Configure Manual Test').first().json.policyCommit"));
  assert.ok(!JSON.stringify([main, harness]).includes('QC_PHASE_2C_COMMIT_REQUIRED'));
});
