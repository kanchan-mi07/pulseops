import { parse } from '@babel/parser';
import { z } from 'zod';
import { redact } from './assistant.js';
import { fail } from '../utils/http.js';

export const maxSourceLength = 18000;
export const sourceInput = z.strictObject({
  filename: z.string().max(180).regex(/^[^\/\\:\x00-\x1f]+\.(?:[cm]?js|jsx|ts|tsx)$/i, 'Choose a JavaScript or TypeScript source file.'),
  source: z.string().min(1).max(maxSourceLength),
});
const proposalSchema = z.strictObject({
  summary: z.string().trim().min(1).max(1500),
  search: z.string().max(3000),
  replacement: z.string().max(4000),
});

function framePath(value) {
  if (/^(?:https?|file):\/\//i.test(value)) {
    try { value = new URL(value).pathname; } catch { return null; }
  }
  try { value = decodeURIComponent(value); } catch {}
  return value.replace(/\\/g, '/').replace(/^\/(?=[A-Za-z]:\/)/, '');
}

export function stackLocations(logs) {
  const locations = [];
  const seen = new Set();
  for (const line of String(logs ?? '').split(/\r?\n/)) {
    let value = line.trim();
    if (value.endsWith(')') && value.includes('(')) value = value.slice(value.lastIndexOf('(') + 1, -1);
    else value = value.replace(/^at\s+(?:async\s+)?/, '').replace(/^[^@/\\:]+@(?=(?:https?|file):\/\/)/, '');
    const match = /^(.+?\.(?:[cm]?js|jsx|tsx?))(?:[?#]\S*?)?:(\d+)(?::(\d+))?$/i.exec(value);
    if (!match) continue;
    const file = framePath(match[1]);
    const at = Number(match[2]);
    const column = match[3] ? Number(match[3]) : null;
    if (!file || !Number.isSafeInteger(at) || at < 1 || (column !== null && (!Number.isSafeInteger(column) || column < 1))) continue;
    const key = JSON.stringify([file, at, column]);
    if (seen.has(key)) continue;
    seen.add(key);
    locations.push({ file, line: at, column });
    if (locations.length >= 8) break;
  }
  return locations;
}

export function inspectSource({ filename, source }, logs) {
  const extension = filename.split('.').at(-1).toLowerCase();
  const plugins = [];
  if (extension === 'ts' || extension === 'tsx') plugins.push('typescript');
  if (extension === 'js' || extension === 'jsx' || extension === 'tsx') plugins.push('jsx');
  let syntaxError = null;
  try {
    parse(source, { sourceType: extension === 'cjs' ? 'commonjs' : extension === 'mjs' ? 'module' : 'unambiguous',
      attachComment: false, plugins });
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    syntaxError = {
      message: error.message.replace(/ \(\d+:\d+\)$/, '').slice(0, 250),
      line: error.loc?.line ?? 1,
      column: (error.loc?.column ?? 0) + 1,
    };
  }
  const lines = source.split(/\r?\n/);
  const frames = stackLocations(logs).filter(item => item.file.split('/').at(-1)?.toLowerCase() === filename.toLowerCase());
  const location = syntaxError ?? frames.find(frame => frame.line <= lines.length);
  const start = Math.max(1, (location?.line ?? 1) - 2);
  return {
    syntaxError, frames, lineCount: lines.length,
    excerpt: location ? lines.slice(start - 1, location.line + 2).map((text, index) => ({
      line: start + index, text: text.slice(0, 260),
    })) : [],
  };
}

export async function proposeSourceFix(assistant, input, incident) {
  const diagnosis = inspectSource(input, incident.errorLogs);
  const { text } = await assistant('propose_source_fix', {
    title: redact(incident.title),
    description: redact(incident.description).slice(0, 2000),
    logs: redact(incident.errorLogs).slice(-8000),
    filename: input.filename,
    syntaxError: diagnosis.syntaxError && { ...diagnosis.syntaxError, message: redact(diagnosis.syntaxError.message) },
    source: redact(input.source),
  });
  let proposal;
  try {
    proposal = proposalSchema.parse(JSON.parse(text));
  } catch {
    fail(422, 'NO_SOURCE_FIX', 'Gemini did not return a usable edit. You can edit the draft manually.');
  }
  const { summary, search, replacement } = proposal;
  if (!search || search === replacement) return { summary: redact(summary), patch: null };
  const start = input.source.indexOf(search);
  if (start < 0 || input.source.indexOf(search, start + 1) >= 0 ||
      [search, replacement].some(value => /\[redacted\b/i.test(value))) {
    return { summary: redact(summary), patch: null };
  }
  const candidate = input.source.slice(0, start) + replacement + input.source.slice(start + search.length);
  if (candidate.length > maxSourceLength || inspectSource({ ...input, source: candidate }, '').syntaxError) {
    return { summary: redact(summary), patch: null };
  }
  return { summary: redact(summary), patch: { search, replacement, start } };
}
