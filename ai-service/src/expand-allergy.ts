// Allergy-expansion chain (patient intake). Separate AI subsystem from the
// check-order / treatment-conflict pipelines — those run at PRESCRIBE time
// and are pure rule-based lookups with no LLM in the loop. This one runs
// ONLY at INTAKE time, when a doctor records an allergen, and its entire
// output is a SUGGESTION: nothing it returns is trusted by the deterministic
// engine until a doctor explicitly confirms it (see backend/src/routes/intake.ts
// POST /allergies/:id/confirm).
//
// Grounding: the model may only select drugs from the candidate list loaded
// from the `drugs` table (populated by backend/drug_class_seed.sql) — it is
// instructed never to invent a name, and anything it returns that doesn't
// match a real row is dropped by groundAgainstCandidates() below, not just
// asked-for-nicely in the prompt.

import { ChatOpenAI } from '@langchain/openai';
import { ChatPromptTemplate } from '@langchain/core/prompts';
import { StringOutputParser } from '@langchain/core/output_parsers';
import { z } from 'zod';
import { queryReadonly } from './db.js';
import type { ExpandAllergyInput, ExpandAllergyResult, GroundedExpandedDrug } from './types.js';

/** A row of the read-only `drugs` grounding table. */
interface CandidateDrug {
  id: number | string;
  name: string;
  drug_class: string;
}

const API_KEY = process.env.OPENAI_API_KEY || '';
// Same config/fallback-chain convention as conflict-check.ts.
const MODEL =
  process.env.OPENAI_ALLERGY_MODEL ||
  process.env.OPENAI_MODEL ||
  'gpt-5.6-terra';

const ExpandedDrugSchema = z.object({
  drug_name: z.string().min(1),
  drug_class: z.string().min(1),
  relationship: z.enum(['contains', 'cross_reactive']),
  reason: z.string().min(1),
  confidence: z.number().min(0).max(1),
});
const ExpandAllergyLLMSchema = z.object({ drugs: z.array(ExpandedDrugSchema) });
type ExpandedDrug = z.infer<typeof ExpandedDrugSchema>;
type ExpandAllergyLLMResult = z.infer<typeof ExpandAllergyLLMSchema>;

const SYSTEM_PROMPT =
  'You are a clinical allergy-expansion assistant. Given an allergen and a ' +
  'CANDIDATE DRUG LIST, select every candidate drug that either (a) contains ' +
  'the allergen\'s active class — relationship "contains" — or (b) is a ' +
  'well-known cross-reactive drug for that allergen — relationship ' +
  '"cross_reactive". You MUST choose drug_name and drug_class values EXACTLY ' +
  'as they appear in the candidate list. NEVER invent a drug that is not in ' +
  'the candidate list. If nothing in the list is related, return an empty ' +
  'drugs array. Respond with a single JSON object matching exactly this ' +
  'shape and NOTHING else — no prose, no code fences:\n' +
  // Doubled braces are LangChain's f-string escape for a literal `{`/`}` —
  // ChatPromptTemplate would otherwise parse this embedded JSON example as
  // template variables and throw "Single '}' in template".
  '{{"drugs":[{{"drug_name": string, "drug_class": string, ' +
  '"relationship": "contains"|"cross_reactive", "reason": string, ' +
  '"confidence": number between 0 and 1}}]}}';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function buildModel(): ChatOpenAI {
  // No `temperature` override — GPT-5.x models reject a non-default
  // temperature (400 Bad Request), unlike the free-tier OpenRouter model
  // this used to default to.
  return new ChatOpenAI({
    apiKey: API_KEY,
    model: MODEL,
    modelKwargs: { response_format: { type: 'json_object' } },
    timeout: 15_000,
  });
}

function tryParse(content: unknown): unknown {
  if (typeof content !== 'string') return null;
  let s = content.trim();
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) s = (fence[1] ?? '').trim();
  try {
    return JSON.parse(s);
  } catch {
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(s.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function loadCandidateDrugs(drugClassHint: string | null): Promise<CandidateDrug[]> {
  return queryReadonly<CandidateDrug>(
    `SELECT id, name, drug_class FROM drugs WHERE ($1::text IS NULL OR drug_class = $1) ORDER BY name`,
    [drugClassHint || null]
  );
}

// LCEL chain: prompt -> chat model -> string parser. Structured shape is
// enforced afterwards via ExpandAllergyLLMSchema.safeParse, matching the
// manual-parse-then-validate pattern used elsewhere in this service
// (response_format:'json_object' + Zod validation, rather than native
// tool-calling structured output, to keep both LLM call sites in this
// service on one consistent, tested reliability pattern).
async function invokeChain({
  allergenName,
  candidates,
}: {
  allergenName: string;
  candidates: CandidateDrug[];
}): Promise<ExpandAllergyLLMResult> {
  const model = buildModel();
  const prompt = ChatPromptTemplate.fromMessages([
    ['system', SYSTEM_PROMPT],
    [
      'human',
      'Allergen: {allergen}\n\nCANDIDATE DRUG LIST (JSON — you may only select from this list):\n{candidates}',
    ],
  ]);
  const chain = prompt.pipe(model).pipe(new StringOutputParser());
  const content = await chain.invoke({
    allergen: allergenName,
    candidates: JSON.stringify(candidates.map((c) => ({ name: c.name, drug_class: c.drug_class }))),
  });
  const parsed = tryParse(content);
  const result = ExpandAllergyLLMSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`LLM output failed schema validation: ${result.error.message}`);
  }
  return result.data;
}

// GROUNDING FILTER — the step that actually enforces "never invent a drug
// name". Runs after the LLM call, independent of anything the prompt asked
// for. Any drug_name that doesn't case-insensitively match a real row from
// the candidate list (loaded straight from the `drugs` table) is dropped.
function groundAgainstCandidates(llmDrugs: ExpandedDrug[], candidates: CandidateDrug[]): GroundedExpandedDrug[] {
  const byName = new Map(candidates.map((c) => [c.name.toLowerCase(), c] as const));
  const grounded: GroundedExpandedDrug[] = [];
  for (const d of llmDrugs) {
    const match = byName.get((d.drug_name || '').toLowerCase());
    if (!match) continue; // not a real `drugs` row — dropped, never trusted
    grounded.push({
      drug_id: match.id,
      drug_name: match.name,
      drug_class: match.drug_class,
      relationship: d.relationship,
      reason: d.reason,
      confidence: d.confidence,
    });
  }
  return grounded;
}

/**
 * Expand an allergen into a candidate list of related drugs, grounded in the
 * `drugs` table and Zod-validated. Always resolves — on any failure returns
 * `{ drugs: [], degraded: true, reason }` rather than throwing, so the
 * backend's "expansion unavailable — add related drugs manually" fallback
 * can kick in without its own try/catch. Writes nothing; read-only.
 */
export async function expandAllergy({
  allergen_name,
  drug_class_hint,
}: ExpandAllergyInput): Promise<ExpandAllergyResult> {
  if (!API_KEY) {
    return { drugs: [], degraded: true, reason: 'ai not configured' };
  }

  let candidates: CandidateDrug[];
  try {
    candidates = await loadCandidateDrugs(drug_class_hint || null);
  } catch (err) {
    console.error('[expand-allergy] grounding source read failed:', errorMessage(err));
    return { drugs: [], degraded: true, reason: 'grounding source unavailable' };
  }
  if (candidates.length === 0) {
    return { drugs: [], degraded: false, reason: 'no candidate drugs for this class' };
  }

  try {
    const llmResult = await invokeChain({ allergenName: allergen_name, candidates });
    return { drugs: groundAgainstCandidates(llmResult.drugs, candidates), degraded: false, reason: null };
  } catch (err) {
    console.error('[expand-allergy] LLM call failed, retrying once:', errorMessage(err));
    try {
      const llmResult = await invokeChain({
        allergenName: `${allergen_name}\n\nReminder: reply with a single JSON object only, matching the schema exactly, selecting only from the candidate list.`,
        candidates,
      });
      return { drugs: groundAgainstCandidates(llmResult.drugs, candidates), degraded: false, reason: null };
    } catch (err2) {
      console.error('[expand-allergy] LLM call failed after retry:', errorMessage(err2));
      return { drugs: [], degraded: true, reason: 'expansion unavailable' };
    }
  }
}
