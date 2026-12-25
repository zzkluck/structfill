import { ProjectIndex } from './index';
import { AggregateDef, Member, ResolvedType, TypeShape } from './model';

export type LayoutMode = 'auto' | 'singleLine' | 'multiline';

export interface RenderOptions {
  /**
   * When true, each default value becomes an editable snippet placeholder.
   * When false, the returned text is plain C with concrete default values.
   */
  snippetPlaceholders: boolean;
  expandNestedAggregates: boolean;
  layout: LayoutMode;
  multilineThreshold: number;
  integerDefault: string;
  floatingDefault: string;
  pointerDefault: string;
  /** Whitespace inserted before each member line at the declaration's level. */
  baseIndent: string;
  /** One indentation step (spaces or a tab). */
  indentUnit: string;
  /**
   * VS Code's snippet engine prefixes each line after the first with the
   * current line's indentation. When this flag is set, continuation lines are
   * emitted relative to that indentation so they are not indented twice.
   * Plain-text insertions leave this false and carry absolute indentation.
   */
  relativeSnippetIndent?: boolean;
}

export interface RenderedInitializer {
  /** Complete `{ ... }` initializer, without a trailing semicolon. */
  text: string;
  multiline: boolean;
  /** Number of top-level effective fields (anonymous members are flattened). */
  fieldCount: number;
  /** Number of scalar default values / snippet placeholders generated. */
  valueCount: number;
  /** Top-level rendered assignments such as `.x     = 0`; `=` columns align. */
  assignments: string[];
  /** Comma-terminated assignments on one line, without outer braces. */
  interiorSingleLine: string;
  /** One indented, comma-terminated assignment per line, without outer braces. */
  interiorMultiline: string;
}

interface EffectiveField {
  name: string;
  type: TypeShape;
  resolved: ResolvedType;
}

interface RenderState {
  snippet: boolean;
  nextPlaceholder: number;
  /** Number of scalar values generated, whether or not snippets are enabled. */
  valueCount: number;
  options: RenderOptions;
}

function escapeSnippetLiteral(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\$/g, '\\$').replace(/\}/g, '\\}');
}

function aggregateKey(def: AggregateDef): string {
  return `${def.fileUri}#${def.localId}`;
}

/**
 * Approximate terminal column width of a C identifier. CJK and other East
 * Asian wide characters occupy two columns in the editor's monospace font;
 * combining marks occupy none. Padding by UTF-16 length alone would visibly
 * misalign `=` for Unicode member names.
 */
function codePointWidth(cp: number): number {
  if (cp === 0) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    cp === 0x200b ||
    cp === 0x200c ||
    cp === 0x200d ||
    cp === 0xfeff ||
    (cp >= 0xe0100 && cp <= 0xe01ef)
  ) {
    return 0;
  }
  if (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0x303e) ||
      (cp >= 0x3041 && cp <= 0x33ff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0xa000 && cp <= 0xa4cf) ||
      (cp >= 0xa960 && cp <= 0xa97f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  ) {
    return 2;
  }
  return 1;
}

function displayWidth(text: string): number {
  let width = 0;
  for (const character of text) {
    width += codePointWidth(character.codePointAt(0) ?? 0);
  }
  return width;
}

/**
 * Determine which fields a designated initializer should contain.
 *
 * - Direct members stay in declaration order.
 * - Flexible array members are omitted; C forbids initializing them.
 * - Anonymous struct members are promoted/flattened into the parent.
 * - A union contributes only its first initializable alternative, since all
 *   union members share storage and cannot hold meaningful values at once.
 */
function effectiveFields(
  def: AggregateDef,
  index: ProjectIndex,
  anonymousSeen = new Set<string>()
): EffectiveField[] {
  const result: EffectiveField[] = [];
  const key = aggregateKey(def);
  if (anonymousSeen.has(key)) {
    return result;
  }
  anonymousSeen.add(key);
  try {
    for (const member of def.members) {
      if (member.type.flexible) {
        continue;
      }
      const resolved = index.resolveType(member.type, def.fileUri);
      if (!member.name) {
        // Anonymous struct/union: only meaningful if it resolves to an
        // aggregate embedded by value. Its promoted fields become ours.
        if (
          resolved.category === 'aggregate' &&
          resolved.aggregate &&
          !resolved.pointer &&
          !resolved.array
        ) {
          const promoted = effectiveFields(resolved.aggregate, index, anonymousSeen);
          if (def.kind === 'union') {
            if (promoted.length > 0) {
              result.push(promoted[0]!);
              break;
            }
          } else {
            result.push(...promoted);
          }
        }
        continue;
      }
      result.push({ name: member.name, type: member.type, resolved });
      if (def.kind === 'union') {
        break;
      }
    }
  } finally {
    anonymousSeen.delete(key);
  }
  return result;
}

function placeholder(state: RenderState, literal: string): string {
  state.valueCount++;
  if (!state.snippet) {
    return literal;
  }
  if (!state.options.snippetPlaceholders) {
    return escapeSnippetLiteral(literal);
  }
  return `\${${state.nextPlaceholder++}:${escapeSnippetLiteral(literal)}}`;
}

function renderArrayValue(field: EffectiveField, state: RenderState): string {
  const { resolved } = field;
  let element: string;
  if (resolved.pointer) {
    element = placeholder(state, state.options.pointerDefault);
  } else if (resolved.category === 'aggregate' || resolved.category === 'unknown') {
    // An array of aggregates is initialized with one brace-enclosed element;
    // remaining elements are zero-initialized by C.
    element = `{ ${placeholder(state, state.options.integerDefault)} }`;
  } else if (resolved.category === 'floating') {
    element = placeholder(state, state.options.floatingDefault);
  } else {
    element = placeholder(state, state.options.integerDefault);
  }
  return `{ ${element} }`;
}

function renderFieldValue(
  field: EffectiveField,
  index: ProjectIndex,
  state: RenderState,
  ancestors: Set<string>
): string {
  const { resolved, type } = field;
  const options = state.options;

  if (type.flexible) {
    // Callers exclude flexible members; this is only a defensive fallback.
    return `{ ${placeholder(state, options.integerDefault)} }`;
  }
  if (resolved.array) {
    return renderArrayValue(field, state);
  }
  if (resolved.pointer) {
    return placeholder(state, options.pointerDefault);
  }
  if (resolved.category === 'aggregate' && resolved.aggregate) {
    const key = aggregateKey(resolved.aggregate);
    if (options.expandNestedAggregates && !ancestors.has(key)) {
      const nested = effectiveFields(resolved.aggregate, index);
      if (nested.length > 0) {
        ancestors.add(key);
        try {
          const assignments = renderAssignmentList(nested, index, state, ancestors);
          return `{ ${assignments.map((assignment) => `${assignment},`).join(' ')} }`;
        } finally {
          ancestors.delete(key);
        }
      }
    }
    // Non-expanded aggregate or a recursive value cycle.
    return `{ ${placeholder(state, options.integerDefault)} }`;
  }
  if (resolved.category === 'floating') {
    return placeholder(state, options.floatingDefault);
  }
  if (resolved.category === 'unknown') {
    // `{0}` is valid for both arithmetic and aggregate objects in C, so it is
    // the safest literal when a type comes from an unindexed macro/typedef.
    return `{ ${placeholder(state, options.integerDefault)} }`;
  }
  return placeholder(state, options.integerDefault);
}

/**
 * Render one aggregate level's assignments with their `=` signs in one column.
 *
 * Every sibling group is aligned independently, including nested aggregates
 * rendered inline and the single-line layout. Width is measured in display
 * columns so mixed-width Unicode identifiers line up as well.
 */
function renderAssignmentList(
  fields: EffectiveField[],
  index: ProjectIndex,
  state: RenderState,
  ancestors: Set<string>
): string[] {
  let widestName = 0;
  for (const field of fields) {
    widestName = Math.max(widestName, displayWidth(field.name));
  }
  return fields.map((field) => {
    const padding = ' '.repeat(Math.max(0, widestName - displayWidth(field.name)));
    const renderedName = state.snippet ? escapeSnippetLiteral(field.name) : field.name;
    return `.${renderedName}${padding} = ${renderFieldValue(field, index, state, ancestors)}`;
  });
}

/**
 * Render the complete designated initializer for an aggregate definition.
 * Returns `undefined` when there is nothing legal to initialize.
 */
export function renderInitializer(
  def: AggregateDef,
  index: ProjectIndex,
  options: RenderOptions
): RenderedInitializer | undefined {
  const fields = effectiveFields(def, index);
  if (fields.length === 0) {
    return undefined;
  }
  const state: RenderState = {
    snippet: options.snippetPlaceholders,
    nextPlaceholder: 1,
    valueCount: 0,
    options,
  };
  const ancestors = new Set<string>([aggregateKey(def)]);
  const assignments = renderAssignmentList(fields, index, state, ancestors);
  const threshold = Math.max(2, Math.floor(options.multilineThreshold));
  const multiline =
    options.layout === 'multiline' || (options.layout === 'auto' && state.valueCount >= threshold);
  // Every generated designated-initializer list ends with a trailing comma,
  // including nested inline lists and the explicitly requested single-line
  // layout. C99 and later permit it before the closing brace.
  const interiorSingleLine = assignments.map((assignment) => `${assignment},`).join(' ');
  // The snippet engine supplies the declaration line's indentation for every
  // continuation line. For snippet text we therefore emit only relative
  // indentation here; concrete/plain rendering keeps absolute indentation.
  const continuationBase =
    state.snippet && options.relativeSnippetIndent ? '' : options.baseIndent;
  const interiorMultiline = assignments
    .map((assignment) => `${continuationBase}${options.indentUnit}${assignment},`)
    .join('\n');
  const text = multiline
    ? `{\n${interiorMultiline}\n${continuationBase}}`
    : `{ ${interiorSingleLine} }`;

  return {
    text,
    multiline,
    fieldCount: fields.length,
    valueCount: state.valueCount,
    assignments,
    interiorSingleLine,
    interiorMultiline,
  };
}

/** Convert a rendered initializer to a concrete (placeholder-free) preview. */
export function renderPlainPreview(
  def: AggregateDef,
  index: ProjectIndex,
  options: RenderOptions
): RenderedInitializer | undefined {
  return renderInitializer(def, index, { ...options, snippetPlaceholders: false });
}

/** Exposed for tests and for documentation: direct effective fields of a def. */
export function getEffectiveFieldNames(def: AggregateDef, index: ProjectIndex): string[] {
  return effectiveFields(def, index).map((f) => f.name);
}

/** Human-readable member detail used in completion documentation. */
export function describeMember(member: Member, index: ProjectIndex, contextUri: string): string {
  const resolved = index.resolveType(member.type, contextUri);
  return resolved.spelling;
}
