import test from 'node:test';
import assert from 'node:assert/strict';
import { validateVoucher } from './voucher-validation.mjs';

const NOW = 1_700_000_000_000;
const EXPIRED = NOW - 1;
const FUTURE = NOW + 1;

const EXPIRED_RESPONSE = {
  status: 400,
  error_code: 'VOUCHER_EXPIRED',
  message: 'Voucher expired',
};

test('should return VOUCHER_EXPIRED when expiresAt is before now', () => {
  const result = validateVoucher(EXPIRED, NOW);
  assert.deepEqual(result, EXPIRED_RESPONSE);
});

test('should return VOUCHER_EXPIRED at the boundary when expiresAt equals now', () => {
  const result = validateVoucher(NOW, NOW);
  assert.deepEqual(result, EXPIRED_RESPONSE);
});

test('should return HTTP 200 when expiresAt is after now', () => {
  const result = validateVoucher(FUTURE, NOW);
  assert.deepEqual(result, { status: 200 });
});

test('should return HTTP 400 with invalid timestamp error for non-finite expiresAt', () => {
  const invalidValues = [NaN, Infinity, -Infinity];

  for (const invalidValue of invalidValues) {
    const result = validateVoucher(invalidValue, NOW);
    assert.equal(result.status, 400);
    assert.equal(result.error_code, 'INVALID_TIMESTAMP');
    assert.equal(typeof result.message, 'string');
  }
});

test('should return HTTP 400 with invalid timestamp error for non-finite now', () => {
  const invalidValues = [NaN, Infinity, -Infinity];

  for (const invalidValue of invalidValues) {
    const result = validateVoucher(NOW, invalidValue);
    assert.equal(result.status, 400);
    assert.equal(result.error_code, 'INVALID_TIMESTAMP');
    assert.equal(typeof result.message, 'string');
  }
});

test('should return HTTP 400 with invalid timestamp error for non-number inputs', () => {
  const invalidValues = [undefined, null, '1700000000000', {}, []];

  for (const invalidValue of invalidValues) {
    const result = validateVoucher(invalidValue, NOW);
    assert.equal(result.status, 400);
    assert.equal(result.error_code, 'INVALID_TIMESTAMP');
    assert.equal(typeof result.message, 'string');
  }
});

test('should not classify HTTP 429 as a validator outcome', () => {
  const result = validateVoucher(FUTURE, NOW);
  assert.equal(result.status, 200);
  assert.notEqual(result.status, 429);
});

const INVALID_TIMESTAMP_RESPONSE = {
  status: 400,
  error_code: 'INVALID_TIMESTAMP',
  message: 'Invalid timestamp',
};

test('should reject fractional timestamps in either argument', () => {
  assert.deepEqual(validateVoucher(FUTURE + 0.5, NOW), INVALID_TIMESTAMP_RESPONSE);
  assert.deepEqual(validateVoucher(FUTURE, NOW + 0.5), INVALID_TIMESTAMP_RESPONSE);
});

test('should reject unsafe integer timestamps in either argument', () => {
  for (const invalidValue of [Number.MAX_SAFE_INTEGER + 1, Number.MIN_SAFE_INTEGER - 1]) {
    assert.deepEqual(validateVoucher(invalidValue, NOW), INVALID_TIMESTAMP_RESPONSE);
    assert.deepEqual(validateVoucher(FUTURE, invalidValue), INVALID_TIMESTAMP_RESPONSE);
  }
});

test('should reject non-number now inputs', () => {
  for (const invalidValue of [undefined, null, '1700000000000', {}, []]) {
    assert.deepEqual(validateVoucher(FUTURE, invalidValue), INVALID_TIMESTAMP_RESPONSE);
  }
});

test('should accept zero and negative integral epochs', () => {
  assert.deepEqual(validateVoucher(0, -1), { status: 200 });
  assert.deepEqual(validateVoucher(-1, -2), { status: 200 });
  assert.deepEqual(validateVoucher(1, 0), { status: 200 });
  assert.deepEqual(validateVoucher(0, 0), EXPIRED_RESPONSE);
});
