// Tests for the treatment-commit gate: a treatment cannot be committed to
// the timeline without either safe_to_proceed or a logged override reason.
// Pure-function unit tests — no live Postgres/Express instance needed, same
// convention ai-service uses for its rule-based engines.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCommitGate } from '../src/treatment-commit-gate.js';
import type { ConflictReport } from '../src/types.js';

const SAFE_REPORT: ConflictReport = { safe_to_proceed: true, overall_risk: 'none', conflicts: [], missing_information: [] };
// Only safe_to_proceed matters to the gate; the conflict body is a stand-in.
const BLOCKING_REPORT = { safe_to_proceed: false, overall_risk: 'critical', conflicts: [{ severity: 'critical' }] };

describe('evaluateCommitGate', () => {
  test('a safe report never requires an override, regardless of override_reason', () => {
    assert.deepEqual(evaluateCommitGate(SAFE_REPORT, null), {
      hasBlocking: false,
      isOverride: false,
      requiresOverride: false,
    });
    assert.deepEqual(evaluateCommitGate(SAFE_REPORT, 'not needed but provided'), {
      hasBlocking: false,
      isOverride: false,
      requiresOverride: false,
    });
  });

  test('a blocking report with no override_reason requires an override — commit must be rejected', () => {
    const gate = evaluateCommitGate(BLOCKING_REPORT, null);
    assert.equal(gate.hasBlocking, true);
    assert.equal(gate.requiresOverride, true);
    assert.equal(gate.isOverride, false);
  });

  test('a blocking report with only whitespace as the override_reason still requires an override', () => {
    const gate = evaluateCommitGate(BLOCKING_REPORT, '   ');
    assert.equal(gate.requiresOverride, true);
    assert.equal(gate.isOverride, false);
  });

  test('a blocking report with a real override_reason is accepted as an override, not rejected', () => {
    const gate = evaluateCommitGate(BLOCKING_REPORT, 'Discussed with cardiology; short course only.');
    assert.equal(gate.hasBlocking, true);
    assert.equal(gate.requiresOverride, false);
    assert.equal(gate.isOverride, true);
  });

  test('treats a missing/undefined report as blocking (fail closed, never fail open)', () => {
    const gate = evaluateCommitGate(undefined, null);
    assert.equal(gate.hasBlocking, true);
    assert.equal(gate.requiresOverride, true);
  });
});
