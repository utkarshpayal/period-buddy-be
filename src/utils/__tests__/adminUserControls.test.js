import test from 'node:test';
import assert from 'node:assert/strict';
import {
  entitlementState,
  grantWindow,
  parseGrantInput,
  parseReason,
  revokeBlockReason,
} from '../adminUserControls.js';

test('admin user controls: every action needs a real reason', () => {
  assert.ok(parseReason('').error);
  assert.ok(parseReason('   ok ').error);
  assert.ok(parseReason('x'.repeat(301)).error);
  assert.equal(parseReason('  Support   ticket #42 ').reason, 'Support ticket #42');
});

test('admin user controls: a grant is 1 to 365 whole days with a reason', () => {
  assert.deepEqual(parseGrantInput({ days: 30, reason: 'Beta tester thanks' }), {
    days: 30,
    reason: 'Beta tester thanks',
  });
  assert.ok(parseGrantInput({ days: 0, reason: 'Beta tester thanks' }).error);
  assert.ok(parseGrantInput({ days: 366, reason: 'Beta tester thanks' }).error);
  assert.ok(parseGrantInput({ days: 2.5, reason: 'Beta tester thanks' }).error);
  assert.ok(parseGrantInput({ days: 30 }).error);
  assert.ok(parseGrantInput().error);
});

test('admin user controls: a grant runs from its start for the given days', () => {
  const { startedAt, expiresAt } = grantWindow(new Date('2026-12-23T10:00:00Z'), 30);
  assert.equal(startedAt.toISOString(), '2026-12-23T10:00:00.000Z');
  assert.equal(expiresAt.toISOString(), '2027-01-22T10:00:00.000Z');
});

test('admin user controls: only an active staff grant can be taken back', () => {
  assert.equal(revokeBlockReason(null), 'Grant not found');
  assert.match(revokeBlockReason({ grantedByAdmin: false, status: 'active' }), /given by the team/);
  assert.match(
    revokeBlockReason({ grantedByAdmin: true, status: 'cancelled' }),
    /no longer active/,
  );
  assert.equal(revokeBlockReason({ grantedByAdmin: true, status: 'active' }), null);
});

test('admin user controls: entitlement state for the list', () => {
  const now = new Date('2026-12-23T00:00:00Z');
  assert.equal(
    entitlementState({ status: 'active', startedAt: '2026-12-01', expiresAt: '2027-01-01' }, now),
    'active',
  );
  assert.equal(
    entitlementState({ status: 'active', startedAt: '2027-01-01', expiresAt: '2027-02-01' }, now),
    'scheduled',
  );
  assert.equal(
    entitlementState({ status: 'active', startedAt: '2026-11-01', expiresAt: '2026-12-01' }, now),
    'ended',
  );
  assert.equal(entitlementState({ status: 'refunded' }, now), 'ended');
  assert.equal(
    entitlementState({ status: 'active', startedAt: '2026-01-01', expiresAt: null }, now),
    'active',
  );
});
