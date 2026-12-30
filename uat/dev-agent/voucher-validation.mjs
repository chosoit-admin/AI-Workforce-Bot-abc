const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;

const VOUCHER_EXPIRED_ERROR_CODE = 'VOUCHER_EXPIRED';
const VOUCHER_EXPIRED_MESSAGE = 'Voucher expired';

const INVALID_TIMESTAMP_ERROR_CODE = 'INVALID_TIMESTAMP';
const INVALID_TIMESTAMP_MESSAGE = 'Invalid timestamp';

/**
 * Validate a voucher expiry timestamp.
 *
 * @param {number} expiresAt Epoch milliseconds when the voucher expires.
 * @param {number} now Epoch milliseconds for the current time.
 * @returns {{ status: number, error_code?: string, message?: string }}
 */
export function validateVoucher(expiresAt, now) {
  if (!isFiniteEpochMilliseconds(expiresAt) || !isFiniteEpochMilliseconds(now)) {
    return {
      status: HTTP_BAD_REQUEST,
      error_code: INVALID_TIMESTAMP_ERROR_CODE,
      message: INVALID_TIMESTAMP_MESSAGE,
    };
  }

  if (expiresAt <= now) {
    return {
      status: HTTP_BAD_REQUEST,
      error_code: VOUCHER_EXPIRED_ERROR_CODE,
      message: VOUCHER_EXPIRED_MESSAGE,
    };
  }

  return { status: HTTP_OK };
}

function isFiniteEpochMilliseconds(value) {
  return typeof value === 'number' && Number.isFinite(value);
}
