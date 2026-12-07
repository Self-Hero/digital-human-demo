import assert from 'node:assert/strict';
import { test } from 'node:test';
import { userFacingError } from './userFacingError.ts';

test('internal error details never reach the public banner', () => {
  for (const raw of ['HTTP 502', 'WebSocket failed', 'token=secret /data/backend/.env', '<html>upstream error</html>']) {
    assert.equal(userFacingError(raw), '暂时无法连接，请稍后重试');
  }
});
test('actionable device errors remain visible, absent errors stay absent', () => {
  assert.equal(userFacingError('请允许麦克风权限后重试'), '请允许麦克风权限后重试');
  assert.equal(userFacingError(null), null);
  assert.equal(userFacingError(''), null);
});
