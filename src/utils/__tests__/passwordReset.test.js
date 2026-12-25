import test from 'node:test';
import assert from 'node:assert/strict';
import { canResetPassword } from '../passwordReset.js';

test('app users and partners can reset their password', () => {
  assert.equal(canResetPassword({ role: 'user', isActive: true }), true);
  assert.equal(canResetPassword({ role: 'partner', isActive: true }), true);
});

test('unknown, suspended and deleted accounts cannot', () => {
  assert.equal(canResetPassword(null), false);
  assert.equal(canResetPassword({ role: 'user', isActive: false }), false);
  assert.equal(canResetPassword({ role: 'user', isActive: true, deletedAt: new Date() }), false);
});

test('an inbox alone never opens a staff or doctor account', () => {
  assert.equal(canResetPassword({ role: 'doctor', isActive: true }), false);
  assert.equal(canResetPassword({ role: 'app_super_admin', isActive: true }), false);
});
