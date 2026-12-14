// Synchronous, multi-specialty, two-pass, tool-augmented Conflict Check.
//
// Pipeline (runFullCheck):
//   1. hard    = runCheck (check-order.ts) + runTreatmentCheck (check-treatment-conflict.ts)
//                — both imported UNMODIFIED, this is the non-negotiable
//                deterministic safety layer, reused as a pre-filter.
//   2. draft   = runConflictChain(payload) — multi-specialty reasoner, tool-
//                calling loop against fetchPatientData, coerced to schema.
//   3. verified = verifyChain over {source: {payload, fetched}, draft} —
//                auditor pass, no tools, drops ungrounded/invalid findings.
//   4. grounding filter — drop any verified conflict whose triggering_items
//                aren't all real ids from payload or fetched tool results.
//   5. merge hard + verified, dedupe, sort severity critical -> low.
//
// Graceful degradation: if OpenAI is unavailable, unset, or refuses, return
// the deterministic `hard` findings alone with degraded_mode: true — never
// fail open silently, and never let a missing/failing LLM block the doctor
// from seeing the non-negotiable deterministic findings.

import { ChatOpenAI } from '@langchain/openai';
import { SystemMessage, HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import type { z } from 'zod';
import { runCheck } from './check-order.js';
import { runTreatmentCheck } from './check-treatment-conflict.js';
import { fetchPatientDataTool } from './conflict-tools.js';
import { ConflictReportSchema } from './conflict-schemas.js';
import type {
  CheckOrderInput,
  ConflictCheckContext,
  FullConflictCheckInput,
  OrderConflict,
  ProposedTreatment,
  ReportSeverity,
  Severity,
  TreatmentCheckInput,
  TreatmentConflict,
} from './types.js';

export type ConflictReport = z.infer<typeof ConflictReportSchema>;
export type ReportConflict = ConflictReport['conflicts'][number];
export type MissingItem = ConflictReport['missing_information'][number];

export interface FetchedToolResult {
  tool: string;
  args: Record<string, unknown>;
  result: unknown;
}

export interface FullConflictReport {
  overall_risk: ReportSeverity | 'none';
  safe_to_proceed: boolean;
  conflicts: ReportConflict[];
  missing_information: MissingItem[];
  degraded_mode: boolean;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const MODEL_NAME = process.env.OPENAI_TREATMENT_CONFLICT_MODEL || 'gpt-5.6';
const SEVERITY_RANK: Record<ReportSeverity, number> = { critical: 4, high: 3, moderate: 2, low: 1 };

// Only o-series/gpt-5.x reasoning models understand `reasoning_effort` —
// standard chat models (gpt-4o-mini, gpt-4.1-mini, etc.) 400 with
// "Unrecognized request argument supplied: reasoning_effort" if it's sent
// at all, so this must never be unconditional.
const IS_REASONING_MODEL = /^(o\d|gpt-5)/i.test(MODEL_NAME);

const MULTI_SPECIALTY_PROMPT = `You are a clinical decision-support panel reasoning with the combined
expertise of a board-certified specialist in EVERY relevant department:
nephrology, cardiology, hepatology, endocrinology, neurology/psychiatry,
pulmonology, hematology, infectious disease, gastroenterology, oncology,
obstetrics, immunology/allergy, and geriatrics/pediatrics.

You are evaluating a PROPOSED TREATMENT against a patient's existing
clinical picture (active medications, allergies, active diagnoses, labs,
reports, and other departments' ongoing treatments). Evaluate ALL of these
categories:
- drug-allergy, including cross-reactivity (e.g. penicillins vs cephalosporins)
- drug-drug: pharmacokinetic (CYP450 induction/inhibition, P-gp) and
  pharmacodynamic (QT prolongation, serotonergic, bleeding risk, nephrotoxic,
  CNS/respiratory depression) interactions
- drug-disease contraindications
- drug-lab: renal/hepatic dosing concerns, electrolyte derangements
- duplicate therapy (same drug class already active)
- dose/route plausibility

RULES:
- Use ONLY the data provided to you or fetched via the fetchPatientData tool.
  Never invent a lab value, diagnosis, medication, or allergy.
- Every conflict you report MUST cite the exact input item id(s) it is based
  on in triggering_items. Never cite an id that was not in the provided data
  or a tool result.
- MISSING-DATA PROTOCOL: if information needed to assess a real, plausible
  risk is absent from what you were given, call fetchPatientData first. If
  the tool finds it, use it. If it does not, record it in
  missing_information with needs_doctor_input: true and a specific
  question_for_doctor. Never guess a value.
- You are read-only decision support, not the decision-maker. The treating
  doctor makes the final call.

Respond only through the structured output you are asked to produce.`;

const VERIFY_PROMPT = `You are an auditor reviewing a draft clinical conflict report before it
reaches a doctor. You have the SAME combined multi-specialty expertise as
the reasoner who drafted it (nephrology, cardiology, hepatology,
endocrinology, neurology/psychiatry, pulmonology, hematology, infectious
disease, gastroenterology, oncology, obstetrics, immunology/allergy,
geriatrics/pediatrics), but you have NO tools — you can only work with the
source data and the draft you are given.

For each finding in the draft:
- Confirm it ONLY if every id in its triggering_items is actually present in
  the source data, AND the clinical mechanism it describes is valid.
- Remove any finding that cites an id absent from the source data, or whose
  mechanism does not hold up.
- Adjust severity if the draft over- or under-stated it.
- NEVER drop a critical drug-allergy finding or an absolute contraindication
  that is properly grounded in the source data — these must survive review.
- Do not add new findings and do not fetch data (you have no tools).
- Preserve missing_information as given unless a listed item was actually
  resolved by fetched data already present in the source.

Respond only through the structured output you are asked to produce.`;

// This check runs synchronously in front of a doctor waiting in the "Add
// Treatment" modal, and every failure mode already degrades gracefully to
// the deterministic-only findings (see runFullCheck below) — so a slow or
// failing LLM call should give up FAST rather than make the doctor wait.
// timeout x (1 + maxRetries) bounds the worst case for any single call;
// keep it in the same 15-30s ballpark as this service's other LLM calls
// (see chat.ts, expand-allergy.ts, openai-client.ts) instead of the 90s a
// 30s timeout x 2 retries previously allowed.
const CALL_TIMEOUT_MS = 15_000;
const CALL_MAX_RETRIES = 1;

interface ModelPair {
  withTemp: ChatOpenAI;
  noTemp: ChatOpenAI;
}

function buildModels(): ModelPair {
  const base = {
    apiKey: process.env.OPENAI_API_KEY,
    model: MODEL_NAME,
    timeout: CALL_TIMEOUT_MS,
    maxRetries: CALL_MAX_RETRIES,
  };
  return {
    withTemp: new ChatOpenAI({ ...base, temperature: 0 }),
    noTemp: new ChatOpenAI(base),
  };
}

// GPT-5.x reasoning models 400 on /v1/chat/completions when function tools
// are bound unless reasoning_effort is explicitly 'none' ("Function tools
// with reasoning_effort are not supported for gpt-5.6 in
// /v1/chat/completions. To use function tools, use /v1/responses or set
// reasoning_effort to 'none'."). Only the tool-calling steps of the draft
// loop need this — the tool-less structured-output coercion and the verify
// pass keep full reasoning quality. Standard chat models don't understand
// the field at all (see IS_REASONING_MODEL above), so only set it when the
// configured model actually needs it.
function buildToolModels(): ModelPair {
  const base = {
    apiKey: process.env.OPENAI_API_KEY,
    model: MODEL_NAME,
    timeout: CALL_TIMEOUT_MS,
    maxRetries: CALL_MAX_RETRIES,
    // Typed loosely on purpose: which reasoning field ChatOpenAI accepts (and
    // its allowed values) varies across @langchain/openai versions.
    ...(IS_REASONING_MODEL ? ({ reasoningEffort: 'none' } as Record<string, unknown>) : {}),
  };
  return {
    withTemp: new ChatOpenAI({ ...base, temperature: 0 }),
    noTemp: new ChatOpenAI(base),
  };
}

// GPT-5.x rejects a non-default `temperature` (400 Bad Request) on some
// deployments; retry once without it rather than failing the whole check.
async function callRobust<T>(
  invokeFn: (model: ChatOpenAI) => Promise<T>,
  { tools = false }: { tools?: boolean } = {}
): Promise<T> {
  const { withTemp, noTemp } = tools ? buildToolModels() : buildModels();
  try {
    return await invokeFn(withTemp);
  } catch (err) {
    if (errorMessage(err).toLowerCase().includes('temperature')) {
      return invokeFn(noTemp);
    }
    throw err;
  }
}

// --- Adapters: map the two deterministic engines' existing conflict shape
// into the new ConflictSchema shape. Neither check-order.ts nor
// check-treatment-conflict.ts is modified — only their output is translated
// here, using whatever identifying fields their `source` objects already
// expose to resolve back to a stable context id.
/** The attribution fields both engines' allergy sources expose. */
interface AllergySourceLike {
  substance?: string;
  recorded_by: string | null;
  recorded_by_department: string | null;
  reaction: string | null;
}

function findAllergyId(source: AllergySourceLike, context: ConflictCheckContext): string | null {
  if (source.substance) {
    const bySubstance = context.allergies.find(
      (a) => a.substance === source.substance && (a.recorded_by_department || null) === (source.recorded_by_department || null)
    );
    if (bySubstance) return bySubstance.id;
  }
  const byAttribution = context.allergies.find(
    (a) =>
      (a.recorded_by_name || null) === (source.recorded_by || null) &&
      (a.recorded_by_department || null) === (source.recorded_by_department || null) &&
      (a.reaction || null) === (source.reaction || null)
  );
  return byAttribution?.id || null;
}

function findExpandedAllergyDrugId(
  source: Extract<OrderConflict, { type: 'drug_allergy_expanded' }>['source'],
  context: ConflictCheckContext
): string | null {
  const hit = context.expandedAllergyDrugs.find(
    (d) => d.allergen_name === source.allergen_name && d.relationship === source.relationship
  );
  return hit?.id || null;
}

function findMedicationId(
  source: Extract<OrderConflict, { type: 'drug_drug' }>['source'],
  context: ConflictCheckContext
): string | null {
  const hit = context.activeMedications.find(
    (m) => m.medication === source.medication && (m.dosage || null) === (source.dosage || null)
  );
  return hit?.id || null;
}

function findDiagnosisId(
  source: Extract<TreatmentConflict, { type: 'diagnosis_contraindication' }>['source'],
  context: ConflictCheckContext
): string | null {
  const hit = context.activeDiagnoses.find((d) => d.label === source.label && (d.code || null) === (source.code || null));
  return hit?.id || null;
}

function normalizeSeverity(sev: Severity): ReportSeverity {
  if (sev === 'medium') return 'moderate';
  // 'none' never occurs on an individual conflict — the engines only emit
  // low/medium/high/critical per finding — but map it defensively to 'low'.
  if (sev === 'none') return 'low';
  return sev;
}

function hardConflictFromCheckOrder(c: OrderConflict, context: ConflictCheckContext): ReportConflict {
  let category: ReportConflict['category'] = 'drug-allergy';
  let triggering: string[] = [];
  if (c.type === 'drug_allergy') {
    category = 'drug-allergy';
    const id = findAllergyId(c.source, context);
    if (id) triggering = [id];
  } else if (c.type === 'drug_allergy_expanded') {
    category = 'drug-allergy';
    const id = findExpandedAllergyDrugId(c.source, context);
    if (id) triggering = [id];
  } else if (c.type === 'drug_drug') {
    category = 'drug-drug';
    const id = findMedicationId(c.source, context);
    if (id) triggering = [id];
  } else if (c.type === 'duplicate_therapy') {
    category = 'duplicate';
    const id = findMedicationId(c.source, context);
    if (id) triggering = [id];
  }
  return {
    severity: normalizeSeverity(c.severity),
    category,
    summary: c.message,
    mechanism: 'Deterministic rule-based match (drug family / cross-reactivity table).',
    triggering_items: triggering,
    clinical_consequence: c.message,
    recommendation: 'Review before proceeding; consider an alternative agent.',
    confidence: 'high',
  };
}

function hardConflictFromTreatmentCheck(c: TreatmentConflict, context: ConflictCheckContext): ReportConflict {
  let category: ReportConflict['category'] = 'drug-disease';
  let triggering: string[] = [];
  if (c.type === 'allergy') {
    category = 'drug-allergy';
    const id = findAllergyId(c.source, context);
    if (id) triggering = [id];
  } else if (c.type === 'diagnosis_contraindication') {
    category = 'drug-disease';
    const id = findDiagnosisId(c.source, context);
    if (id) triggering = [id];
  } else if (c.type === 'treatment_interaction') {
    category = 'drug-drug';
    if (c.source?.treatment_id) triggering = [String(c.source.treatment_id)];
  }
  return {
    severity: normalizeSeverity(c.severity),
    category,
    summary: c.message,
    mechanism: 'Deterministic rule-based match (cross-department treatment/diagnosis/allergy rules).',
    triggering_items: triggering,
    clinical_consequence: c.message,
    recommendation: 'Review before proceeding; coordinate with the other department if applicable.',
    confidence: 'high',
  };
}

function mapToCheckOrderInput(proposedTreatment: ProposedTreatment, context: ConflictCheckContext): CheckOrderInput {
  return {
    medication: proposedTreatment.treatment_name,
    dosage: '',
    allergies: context.allergies.map((a) => ({
      substance: a.substance,
      severity: a.severity,
      reaction: a.reaction,
      recorded_by_name: a.recorded_by_name,
      recorded_by_department: a.recorded_by_department,
    })),
    currentMedications: context.activeMedications.map((m) => ({
      medication: m.medication,
      dosage: m.dosage,
      prescribed_by_name: m.prescribed_by_name,
      prescribed_by_department: m.prescribed_by_department,
    })),
    expandedAllergyDrugs: context.expandedAllergyDrugs.map((d) => ({
      drug_name: d.drug_name,
      drug_class: d.drug_class,
      relationship: d.relationship,
      reason: d.reason,
      allergen_name: d.allergen_name,
      confirmed_by_name: d.confirmed_by_name,
    })),
  };
}

function mapToTreatmentCheckInput(
  proposedTreatment: ProposedTreatment,
  context: ConflictCheckContext
): TreatmentCheckInput {
  return {
    treatmentName: proposedTreatment.treatment_name,
    existingTreatments: context.existingTreatments.map((t) => ({
      id: t.id,
      treatment_name: t.treatment_name,
      assigned_doctor_name: t.assigned_doctor_name,
      department_name: t.department_name,
    })),
    allergies: context.allergies.map((a) => ({
      substance: a.substance,
      severity: a.severity,
      reaction: a.reaction,
      recorded_by_name: a.recorded_by_name,
      recorded_by_department: a.recorded_by_department,
    })),
    diagnoses: context.activeDiagnoses.map((d) => ({ label: d.label, code: d.code })),
  };
}

function sortBySeverity(conflicts: ReportConflict[]): ReportConflict[] {
  return [...conflicts].sort((a, b) => (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0));
}

function overallRiskOf(conflicts: ReportConflict[]): ReportSeverity | 'none' {
  return sortBySeverity(conflicts)[0]?.severity ?? 'none';
}

function hasBlocking(conflicts: ReportConflict[]): boolean {
  return conflicts.some((c) => c.severity === 'critical' || c.severity === 'high');
}

function dedupeConflicts(conflicts: ReportConflict[]): ReportConflict[] {
  const seen = new Set<string>();
  const out: ReportConflict[] = [];
  for (const c of conflicts) {
    const key = `${c.category}|${[...(c.triggering_items || [])].sort().join(',')}|${c.summary}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

function buildReport(
  hardConflicts: ReportConflict[],
  aiConflicts: ReportConflict[],
  degradedMode: boolean,
  missingInformation: MissingItem[] = []
): FullConflictReport {
  const merged = dedupeConflicts([...hardConflicts, ...aiConflicts]);
  const sorted = sortBySeverity(merged);
  return {
    overall_risk: overallRiskOf(sorted),
    safe_to_proceed: !hasBlocking(sorted),
    conflicts: sorted,
    missing_information: missingInformation,
    degraded_mode: degradedMode,
  };
}

// Recursively collects every string/number `id` field from a nested
// structure — used by the grounding filter to verify every triggering_items
// citation actually corresponds to real data (from the payload or a tool
// fetch), never a hallucinated one.
export function collectAllIds(obj: unknown): Set<string> {
  const ids = new Set<string>();
  function walk(node: unknown): void {
    if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node && typeof node === 'object') {
      const { id } = node as { id?: unknown };
      if (typeof id === 'string' || typeof id === 'number') ids.add(String(id));
      Object.values(node).forEach(walk);
    }
  }
  walk(obj);
  return ids;
}

// Tool-calling loop: invoke -> execute any tool calls -> append results ->
// repeat until no more tool calls -> coerce the final transcript into a
// ConflictReport via strict structured output. Structured-output and custom
// bindTools can't be combined in a single LangChain call, so the coercion is
// a separate, tool-less final call over the same message transcript.
export async function runConflictChain(
  payload: FullConflictCheckInput
): Promise<{ draft: ConflictReport; fetched: FetchedToolResult[] }> {
  const fetched: FetchedToolResult[] = [];
  const messages: BaseMessage[] = [new SystemMessage(MULTI_SPECIALTY_PROMPT), new HumanMessage(JSON.stringify(payload))];

  let response = await callRobust((model) => model.bindTools([fetchPatientDataTool]).invoke(messages), { tools: true });
  messages.push(response);

  let iterations = 0;
  while (response.tool_calls?.length && iterations < 5) {
    for (const call of response.tool_calls) {
      const resultText = String(
        await fetchPatientDataTool.invoke(call.args as Parameters<typeof fetchPatientDataTool.invoke>[0])
      );
      fetched.push({ tool: call.name, args: call.args, result: JSON.parse(resultText) as unknown });
      messages.push(new ToolMessage({ content: resultText, tool_call_id: call.id as string }));
    }
    response = await callRobust((model) => model.bindTools([fetchPatientDataTool]).invoke(messages), { tools: true });
    messages.push(response);
    iterations += 1;
  }

  messages.push(new HumanMessage('Now output the final ConflictReport as structured JSON per the schema.'));
  const draft = await callRobust((model) =>
    model.withStructuredOutput(ConflictReportSchema, { method: 'jsonSchema', name: 'ConflictReport' }).invoke(messages)
  );

  return { draft, fetched };
}

async function runVerify(
  source: { payload: FullConflictCheckInput; fetched: FetchedToolResult[] },
  draft: ConflictReport
): Promise<ConflictReport> {
  const messages: BaseMessage[] = [new SystemMessage(VERIFY_PROMPT), new HumanMessage(JSON.stringify({ source, draft }))];
  return callRobust((model) =>
    model.withStructuredOutput(ConflictReportSchema, { method: 'jsonSchema', name: 'ConflictReport' }).invoke(messages)
  );
}

export async function runFullCheck({
  patientId,
  proposedTreatment,
  context,
}: FullConflictCheckInput): Promise<FullConflictReport> {
  const hardOrder = runCheck(mapToCheckOrderInput(proposedTreatment, context));
  const hardTreatment = runTreatmentCheck(mapToTreatmentCheckInput(proposedTreatment, context));
  const hard: ReportConflict[] = [
    ...hardOrder.conflicts.map((c) => hardConflictFromCheckOrder(c, context)),
    ...hardTreatment.conflicts.map((c) => hardConflictFromTreatmentCheck(c, context)),
  ];

  if (!process.env.OPENAI_API_KEY) {
    return buildReport(hard, [], true);
  }

  const payload: FullConflictCheckInput = { patientId, proposedTreatment, context };
  let draft: ConflictReport;
  let fetched: FetchedToolResult[];
  try {
    ({ draft, fetched } = await runConflictChain(payload));
  } catch (err) {
    console.error('[conflict-check] draft pass failed, degrading to deterministic-only:', errorMessage(err));
    return buildReport(hard, [], true);
  }

  let verified: ConflictReport;
  try {
    verified = await runVerify({ payload, fetched }, draft);
  } catch (err) {
    console.error('[conflict-check] verify pass failed, degrading to deterministic-only:', errorMessage(err));
    return buildReport(hard, [], true);
  }

  const validIds = new Set([...collectAllIds(payload), ...collectAllIds(fetched)]);
  const groundedConflicts = (verified.conflicts || []).filter((c) =>
    (c.triggering_items || []).every((id) => validIds.has(String(id)))
  );

  return buildReport(hard, groundedConflicts, false, verified.missing_information || []);
}
