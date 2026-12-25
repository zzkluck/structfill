import * as assert from 'node:assert/strict';
import { CompletionOptions, CompletionPlan, planCompletion } from '../src/completion';
import { ProjectIndex } from '../src/index';

export const DEFAULT_OPTIONS: CompletionOptions = {
  snippetPlaceholders: true,
  expandNestedAggregates: true,
  layout: 'auto',
  multilineThreshold: 4,
  integerDefault: '0',
  floatingDefault: 'NAN',
  pointerDefault: 'NULL',
  indentUnit: '    ',
};

export const CURSOR = '|';

export function makeIndex(files: Record<string, string>): ProjectIndex {
  const index = new ProjectIndex();
  for (const [path, text] of Object.entries(files)) {
    index.updateFile(path.startsWith('file://') ? path : `file:///project/${path}`, text);
  }
  return index;
}

/**
 * Plan a completion at the single `|` marker in `sourceWithCursor`.
 * Returns the marker-free source, cursor offset, and optional plan.
 */
export function planAt(
  index: ProjectIndex,
  sourceWithCursor: string,
  options: Partial<CompletionOptions> = {},
  uri = 'file:///project/main.c'
): { source: string; offset: number; plan: CompletionPlan | undefined } {
  const offset = sourceWithCursor.indexOf(CURSOR);
  assert.notEqual(offset, -1, 'test source must contain a cursor marker');
  assert.equal(sourceWithCursor.indexOf(CURSOR, offset + 1), -1, 'test source must contain exactly one cursor marker');
  const source = sourceWithCursor.slice(0, offset) + sourceWithCursor.slice(offset + 1);
  // Mirror the real provider: the active editor buffer is overlaid on the
  // project index before planning the completion.
  index.updateFile(uri, source);
  const plan = planCompletion(index, uri, source, offset, { ...DEFAULT_OPTIONS, ...options });
  return { source, offset, plan };
}

export function requirePlan(
  index: ProjectIndex,
  sourceWithCursor: string,
  options: Partial<CompletionOptions> = {},
  uri = 'file:///project/main.c'
): { source: string; offset: number; plan: CompletionPlan } {
  const result = planAt(index, sourceWithCursor, options, uri);
  assert.ok(result.plan, `expected a completion plan for: ${JSON.stringify(sourceWithCursor)}`);
  return { ...result, plan: result.plan };
}
