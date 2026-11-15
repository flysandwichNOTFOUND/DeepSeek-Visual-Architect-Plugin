import { parseAiOutput, type AiOutput, type ValidationIssue } from '../graph/index';

/** Where the app looks for AI output. Python writes public/ai-output/latest.json. */
export const AI_OUTPUT_URL = '/ai-output/latest.json';

export type AiOutputRead =
  | { status: 'empty' } // no file yet, or an empty one
  | { status: 'unreachable'; message: string } // network / server problem
  | { status: 'invalid'; issues: ValidationIssue[] } // file exists but breaks the contract
  | { status: 'ok'; output: AiOutput };

/** Fetches and validates the AI output file. Never throws. */
export async function readAiOutput(url: string = AI_OUTPUT_URL): Promise<AiOutputRead> {
  let response: Response;
  try {
    response = await fetch(url, { cache: 'no-store' });
  } catch (error) {
    return { status: 'unreachable', message: (error as Error).message };
  }

  if (response.status === 404) return { status: 'empty' };
  if (!response.ok) return { status: 'unreachable', message: `Server answered ${response.status}` };
  // A dev server may answer a missing file with the app's index.html.
  if (response.headers.get('content-type')?.includes('text/html')) return { status: 'empty' };

  const text = await response.text();
  if (!text.trim()) return { status: 'empty' };

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { status: 'invalid', issues: [{ path: [], message: `Not valid JSON: ${(error as Error).message}` }] };
  }

  const parsed = parseAiOutput(data);
  return parsed.ok ? { status: 'ok', output: parsed.value } : { status: 'invalid', issues: parsed.issues };
}
