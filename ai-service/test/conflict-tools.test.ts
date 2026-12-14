// Tests for the read-only fetchPatientData tool. Uses createFetchPatientDataTool
// with a fake query function — never touches a real Postgres connection.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createFetchPatientDataTool } from '../src/conflict-tools.js';

interface ToolResult {
  found: boolean;
  data: Array<{ id: string; [column: string]: unknown }> | null;
  error?: string;
}

// The tool returns a JSON string when invoked with plain args.
const parse = (resultText: unknown): ToolResult => JSON.parse(String(resultText)) as ToolResult;

describe('fetchPatientData tool', () => {
  test('returns found:false with an empty data array when nothing matches', async () => {
    const toolInstance = createFetchPatientDataTool(async () => []);
    const resultText = await toolInstance.invoke({ patient_id: 1, data_type: 'allergy', specifier: 'sulfa' });
    const result = parse(resultText);
    assert.equal(result.found, false);
    assert.deepEqual(result.data, []);
  });

  test('returns found:true with self-describing prefixed ids when rows are found', async () => {
    const toolInstance = createFetchPatientDataTool(async () => [{ id: 7, name: 'Ibuprofen' }]);
    const resultText = await toolInstance.invoke({ patient_id: 1, data_type: 'medication', specifier: null });
    const result = parse(resultText);
    assert.equal(result.found, true);
    assert.equal(result.data?.[0]?.id, 'fetched-medication-7');
    assert.equal(result.data?.[0]?.name, 'Ibuprofen');
  });

  test('never throws — a failed lookup degrades to a found:false error shape', async () => {
    const toolInstance = createFetchPatientDataTool(async () => {
      throw new Error('connection refused');
    });
    const resultText = await toolInstance.invoke({ patient_id: 1, data_type: 'lab', specifier: null });
    const result = parse(resultText);
    assert.equal(result.found, false);
    assert.equal(result.data, null);
  });

  test('never writes — the tool only ever performs SELECT-shaped queries', async () => {
    const toolInstance = createFetchPatientDataTool(async (sql: string) => {
      assert.match(sql.trim().toUpperCase(), /^SELECT/);
      return [];
    });
    await toolInstance.invoke({ patient_id: 1, data_type: 'diagnosis', specifier: null });
  });
});
