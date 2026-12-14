// Tests for the synchronous, multi-specialty conflict check orchestrator.
// The OpenAI/LangChain calls are mocked at the ChatOpenAI.prototype level
// (bindTools, withStructuredOutput) and the shared fetchPatientDataTool
// instance is mocked directly — the real OpenAI API and the real
// ai_readonly Postgres connection are never touched.
import { test, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ChatOpenAI } from '@langchain/openai';
import { AIMessage } from '@langchain/core/messages';
import { fetchPatientDataTool } from '../src/conflict-tools.js';
import type { ConflictReport } from '../src/conflict-check.js';
import type { ConflictCheckContext } from '../src/types.js';

process.env.OPENAI_API_KEY = 'test-key';
process.env.OPENAI_TREATMENT_CONFLICT_MODEL = 'test-model';

const { runFullCheck } = await import('../src/conflict-check.js');

// A patient with a documented, critical Penicillin allergy — the deterministic
// centerpiece scenario (matches ai-service/test/check-order.test.ts).
const PENICILLIN_CONTEXT: ConflictCheckContext = {
  allergies: [
    {
      id: 'alg-1',
      substance: 'Penicillin',
      severity: 'critical',
      reaction: 'Anaphylaxis, hives',
      recorded_by_name: 'Dr. Wilson',
      recorded_by_department: 'Internal Medicine',
    },
  ],
  activeMedications: [],
  activeDiagnoses: [],
  labs: [],
  reports: [],
  existingTreatments: [],
  expandedAllergyDrugs: [],
};

const EMPTY_REPORT: ConflictReport = { overall_risk: 'none', safe_to_proceed: true, conflicts: [], missing_information: [] };

interface MockModelOptions {
  bindToolsInvoke?: () => Promise<AIMessage>;
  structuredInvoke?: () => Promise<ConflictReport>;
}

function mockModel({ bindToolsInvoke, structuredInvoke }: MockModelOptions = {}): () => void {
  const bindToolsMock = mock.method(ChatOpenAI.prototype, 'bindTools', function () {
    return { invoke: bindToolsInvoke || (async () => new AIMessage({ content: 'no conflicts' })) };
  });
  const structuredMock = mock.method(ChatOpenAI.prototype, 'withStructuredOutput', function () {
    return { invoke: structuredInvoke || (async () => EMPTY_REPORT) };
  });
  return () => {
    bindToolsMock.mock.restore();
    structuredMock.mock.restore();
  };
}

describe('runFullCheck', () => {
  test('documented penicillin allergy vs. proposed amoxicillin is flagged critical by the deterministic layer alone, even when the LLM chain throws', async () => {
    const restore = mockModel({
      bindToolsInvoke: async () => {
        throw new Error('network unreachable');
      },
    });
    try {
      const report = await runFullCheck({
        patientId: 1,
        proposedTreatment: { treatment_name: 'Amoxicillin' },
        context: PENICILLIN_CONTEXT,
      });
      assert.equal(report.degraded_mode, true);
      assert.equal(report.overall_risk, 'critical');
      assert.equal(report.safe_to_proceed, false);
      assert.ok(
        report.conflicts.some((c) => c.category === 'drug-allergy' && c.severity === 'critical'),
        'expected a critical drug-allergy conflict to survive in degraded mode'
      );
    } finally {
      restore();
    }
  });

  test('a simulated OpenAI refusal / failure during the verify pass degrades to deterministic-only findings', async () => {
    let structuredCallCount = 0;
    const restore = mockModel({
      bindToolsInvoke: async () => new AIMessage({ content: 'no tool calls needed' }),
      structuredInvoke: async () => {
        structuredCallCount += 1;
        if (structuredCallCount === 1) return EMPTY_REPORT; // draft pass succeeds
        throw new Error('refused: content policy'); // verify pass fails
      },
    });
    try {
      const report = await runFullCheck({
        patientId: 1,
        proposedTreatment: { treatment_name: 'Amoxicillin' },
        context: PENICILLIN_CONTEXT,
      });
      assert.equal(report.degraded_mode, true);
      // The deterministic finding must still be present — LLM outage never
      // suppresses the non-negotiable safety layer.
      assert.ok(report.conflicts.some((c) => c.category === 'drug-allergy' && c.severity === 'critical'));
    } finally {
      restore();
    }
  });

  test('grounding filter drops a conflict citing an id absent from the payload or fetched data, keeps a grounded one, and preserves missing_information', async () => {
    const toolInvokeMock = mock.method(fetchPatientDataTool, 'invoke', async () =>
      JSON.stringify({ found: false, data: [] })
    );
    let bindToolsCallCount = 0;
    const verifiedReport: ConflictReport = {
      overall_risk: 'high',
      safe_to_proceed: false,
      conflicts: [
        {
          severity: 'high',
          category: 'drug-lab',
          summary: 'Grounded finding citing a real payload item',
          mechanism: 'm',
          triggering_items: ['alg-1'],
          clinical_consequence: 'c',
          recommendation: 'r',
          confidence: 'high',
        },
        {
          severity: 'critical',
          category: 'drug-drug',
          summary: 'Hallucinated finding citing a made-up id',
          mechanism: 'm',
          triggering_items: ['does-not-exist-999'],
          clinical_consequence: 'c',
          recommendation: 'r',
          confidence: 'high',
        },
      ],
      missing_information: [
        {
          item: 'Renal function',
          why_needed: 'dosing adjustment',
          fetch_attempted: true,
          needs_doctor_input: true,
          question_for_doctor: 'What is the most recent eGFR?',
        },
      ],
    };
    const restore = mockModel({
      bindToolsInvoke: async () => {
        bindToolsCallCount += 1;
        if (bindToolsCallCount === 1) {
          return new AIMessage({
            content: '',
            tool_calls: [
              { id: 'call-1', name: 'fetchPatientData', args: { patient_id: 1, data_type: 'lab', specifier: 'egfr' } },
            ],
          });
        }
        return new AIMessage({ content: 'done gathering data' });
      },
      structuredInvoke: async () => verifiedReport,
    });
    try {
      const report = await runFullCheck({
        patientId: 1,
        proposedTreatment: { treatment_name: 'SomeDrug' },
        context: PENICILLIN_CONTEXT,
      });
      assert.ok(
        !report.conflicts.some((c) => c.summary === 'Hallucinated finding citing a made-up id'),
        'grounding filter should have dropped the conflict citing a non-existent id'
      );
      assert.ok(
        report.conflicts.some((c) => c.summary === 'Grounded finding citing a real payload item'),
        'the conflict citing a real payload id should survive'
      );
      assert.equal(report.missing_information.length, 1);
      assert.equal(report.missing_information[0].needs_doctor_input, true);
      assert.ok(report.missing_information[0].question_for_doctor);
    } finally {
      toolInvokeMock.mock.restore();
      restore();
    }
  });

  test('deterministic-only path (no OPENAI_API_KEY) still returns the critical allergy conflict in degraded_mode', async () => {
    const original = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const report = await runFullCheck({
        patientId: 1,
        proposedTreatment: { treatment_name: 'Amoxicillin' },
        context: PENICILLIN_CONTEXT,
      });
      assert.equal(report.degraded_mode, true);
      assert.equal(report.safe_to_proceed, false);
      assert.ok(report.conflicts.some((c) => c.category === 'drug-allergy' && c.severity === 'critical'));
    } finally {
      process.env.OPENAI_API_KEY = original;
    }
  });
});
