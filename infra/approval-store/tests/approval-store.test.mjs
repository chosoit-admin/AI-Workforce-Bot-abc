import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

const repository = 'chosoit-admin/AI-Workforce-Bot-abc';
const reviewer = 'U0CPMJP8G5N';
const channel = 'C0CP31WCRB3';
const revision = '2000-01-01T00:00:00Z';
const issueDigest = 'a'.repeat(64);
const qcDigest = 'b'.repeat(64);

if (process.env.PGDATABASE !== 'aiwf_approval_test' || !process.env.PGHOST) {
  throw new Error('Set an explicit host and select the disposable aiwf_approval_test database.');
}
const passwordPath = process.env.AIWF_TEST_PASSWORD_FILE;
const config = passwordPath ? { password: readFileSync(passwordPath, 'utf8').trimEnd() } : {};
const clients = [];
async function connect(role, application_name) {
  const client = new pg.Client({ ...config, application_name, statement_timeout: 12000 });
  await client.connect();
  clients.push(client);
  const { rows: [db] } = await client.query('SELECT current_database() AS name, current_user AS username');
  assert.equal(db.name, 'aiwf_approval_test');
  assert.equal(db.username, 'aiwf_bootstrap');
  if (role) await client.query('SET ROLE ' + role);
  return client;
}
let admin, runtime, callback;
before(async () => {
  admin = await connect(null, 'aiwf-regression-admin');
  const { rows: [row] } = await admin.query('SELECT count(*)::int AS count FROM aiwf.approval_request');
  assert.equal(row.count, 0, 'Use a fresh disposable regression database.');
  runtime = await connect('aiwf_runtime', 'aiwf-regression-runtime');
  callback = await connect('aiwf_callback', 'aiwf-regression-callback');
});
after(async () => {
  await Promise.all(clients.map(client => client.end()));
});

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const message = n => '1000000000.' + String(n).padStart(6, '0');
const digest = n => n.toString(16).padStart(64, '0');
const sqlstate = code => error => error.code === code;
const register = (n, overrides = {}) => {
  const p = { id: id(n), repository, issue: n, revision, issueDigest, qcDigest,
    classification: 'needs_information', channel, message: message(n), reviewer, execution: '100', ...overrides };
  return runtime.query(
    'SELECT aiwf.register_request($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS request',
    [p.id,p.repository,p.issue,p.revision,p.issueDigest,p.qcDigest,p.classification,p.channel,p.message,p.reviewer,p.execution],
  );
};
const decide = (n, overrides = {}, client = callback) => {
  const p = { decision: 'approved', reviewer, callback: digest(n), channel, message: message(n),
    repository, issue: n, revision, issueDigest, qcDigest, execution: '101', ...overrides };
  return client.query(
    'SELECT aiwf.decide_request($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS state',
    [id(n),p.decision,p.reviewer,p.callback,p.channel,p.message,p.repository,p.issue,
      p.revision,p.issueDigest,p.qcDigest,p.execution],
  );
};
const state = async n => (await admin.query(
  'SELECT r.state, r.qc_classification, e.state AS audited, e.reviewer_id, (r.expires_at - r.created_at = interval \'12 hours\') AS expiry_correct FROM aiwf.approval_request r LEFT JOIN aiwf.approval_event e USING(request_id) WHERE r.request_id=$1',
  [id(n)],
)).rows[0];

test('authorized approval has a bound audit event and no dispatch entry point', async () => {
  await register(1);
  assert.equal((await decide(1)).rows[0].state, 'approved');
  assert.deepEqual(await state(1), { state: 'approved', qc_classification: 'needs_information',
    audited: 'approved', reviewer_id: reviewer, expiry_correct: true });
  const functions = await admin.query(
    "SELECT proname FROM pg_proc WHERE pronamespace='aiwf'::regnamespace ORDER BY proname");
  assert.deepEqual(functions.rows.map(row => row.proname),
    ['decide_request', 'expire_request', 'finish_request', 'register_request']);
});

test('creation is idempotent and changed bindings are rejected', async () => {
  assert.equal((await register(2)).rows[0].request, id(2));
  assert.equal((await register(2)).rows[0].request, id(2));
  await assert.rejects(register(2, { qcDigest: digest(100) }), sqlstate('23505'));
});

test('unauthorized and missing reviewers leave the request pending', async () => {
  await register(3);
  await assert.rejects(decide(3, { reviewer: 'UUNAUTHORIZED' }), sqlstate('42501'));
  await assert.rejects(decide(3, { reviewer: null }), sqlstate('22023'));
  assert.equal((await state(3)).audited, null);
});

test('Slack and QC bindings reject a wrong channel, message, or QC digest', async () => {
  await register(4);
  for (const overrides of [{ channel: 'COTHER' }, { message: message(99) }, { qcDigest: digest(100) }]) {
    await assert.rejects(decide(4, overrides), sqlstate('42501'));
  }
  assert.equal((await state(4)).state, 'pending');
});

test('changed revision or digest records stale instead of approval', async () => {
  await register(5);
  await register(6);
  assert.equal((await decide(5, { revision: '2000-01-02T00:00:00Z' })).rows[0].state, 'stale');
  assert.equal((await decide(6, { issueDigest: digest(101) })).rows[0].state, 'stale');
  assert.equal((await state(5)).audited, 'stale');
  assert.equal((await state(6)).audited, 'stale');
});

test('a repeated decision and a reused callback across requests are rejected', async () => {
  await assert.rejects(decide(1, { decision: 'declined' }), sqlstate('55000'));
  await register(7);
  await assert.rejects(decide(7, { callback: digest(1) }), sqlstate('23505'));
  assert.equal((await state(1)).state, 'approved');
  assert.equal((await state(7)).state, 'pending');
});

test('an audit insertion failure rolls back the terminal update', async () => {
  await register(8);
  await assert.rejects(decide(8, { execution: 'invalid' }), sqlstate('23514'));
  assert.equal((await state(8)).state, 'pending');
  assert.equal((await state(8)).audited, null);
  assert.equal((await decide(8, { decision: 'declined' })).rows[0].state, 'declined');
  assert.equal((await state(8)).audited, 'declined');
});

test('bound SQL-like input remains data', async () => {
  await register(9);
  await assert.rejects(decide(9, { message: "'; DROP TABLE aiwf.approval_request; --" }), sqlstate('42501'));
  assert.equal((await state(9)).state, 'pending');
});

test('runtime permissions exclude DDL, direct audit writes, and callback decisions', async () => {
  await register(10);
  await assert.rejects(decide(10, {}, runtime), sqlstate('42501'));
  for (const sql of ['UPDATE aiwf.approval_request SET state = \'approved\'',
    'DELETE FROM aiwf.approval_event', 'UPDATE aiwf.approval_event SET state = \'declined\'',
    'CREATE TABLE aiwf.forbidden (id int)', 'CREATE TABLE public.forbidden (id int)',
    'SELECT aiwf.finish_request(NULL,NULL,NULL,NULL,NULL,NULL)']) {
    await assert.rejects(runtime.query(sql), sqlstate('42501'));
  }
  const { rows } = await admin.query("SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname IN ('aiwf_runtime','aiwf_callback','aiwf_migrator','aiwf_owner')");
  assert.equal(rows.length, 4);
  assert.ok(rows.every(({ rolname, ...flags }) => Object.values(flags).every(flag => flag === false)), JSON.stringify(rows));
});

test('expiry worker respects the due time and records one terminal event', async () => {
  await register(11);
  const expire = () => runtime.query('SELECT aiwf.expire_request($1,$2) AS state', [id(11), '101']);
  assert.equal((await expire()).rows[0].state, 'pending');
  await admin.query("UPDATE aiwf.approval_request SET created_at=now()-interval '13 hours', expires_at=now()-interval '1 hour' WHERE request_id=$1", [id(11)]);
  assert.equal((await expire()).rows[0].state, 'expired');
  await assert.rejects(expire(), sqlstate('55000'));
  assert.equal((await state(11)).audited, 'expired');
});

async function waitForLock(applicationName) {
  for (let i = 0; i < 200; i++) {
    const { rows } = await admin.query(
      "SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock'", [applicationName]);
    if (rows.length) return;
    await sleep(20);
  }
  throw new Error('The contender did not reach its row lock.');
}

test('concurrent opposite decisions commit exactly one terminal audit', async () => {
  await register(12);
  const contender = await connect('aiwf_callback', 'aiwf-concurrent-contender');
  await callback.query('BEGIN');
  let completion;
  try {
    assert.equal((await decide(12)).rows[0].state, 'approved');
    completion = decide(12, { decision: 'declined', callback: digest(120) }, contender)
      .then(result => ({ result }), error => ({ error }));
    await waitForLock('aiwf-concurrent-contender');
    await callback.query('COMMIT');
  } finally {
    await callback.query('ROLLBACK');
  }
  assert.equal((await completion).error?.code, '55000');
  assert.equal((await state(12)).audited, 'approved');
});

test('expiry is evaluated after a waiting decision acquires the row lock', async () => {
  await register(13);
  const contender = await connect('aiwf_callback', 'aiwf-expiry-contender');
  await admin.query('BEGIN');
  let completion;
  try {
    await admin.query("UPDATE aiwf.approval_request SET expires_at=now()+interval '1 second', created_at=now()+interval '1 second'-interval '12 hours' WHERE request_id=$1", [id(13)]);
    completion = decide(13, {}, contender).then(result => ({ result }), error => ({ error }));
    await waitForLock('aiwf-expiry-contender');
    await sleep(1100);
    await admin.query('COMMIT');
  } finally {
    await admin.query('ROLLBACK');
  }
  assert.equal((await completion).result?.rows[0].state, 'expired');
  assert.equal((await state(13)).audited, 'expired');
});
