import { findMatching, isOffsetProtected, tokenize, Token } from './lexer';
import { ProjectIndex } from './index';
import { AggregateDef, TypeShape } from './model';
import {
  isNonTypeKeyword,
  isTypeKeyword,
  skipAttributes,
} from './parser';
import {
  RenderOptions,
  RenderedInitializer,
  renderInitializer,
} from './renderer';

/** Render options without indentation; indentation is derived from the document. */
export type CompletionOptions = Omit<RenderOptions, 'baseIndent' | 'relativeSnippetIndent'>;

export interface AdditionalEdit {
  offset: number;
  newText: string;
}

export interface CompletionPlan {
  aggregate: AggregateDef;
  /** Type spelling the user wrote (typedef alias or `struct Tag`). */
  typeName: string;
  variableName: string;
  /** Offsets of the single-line edit range. */
  editStart: number;
  editEnd: number;
  /** Snippet text when placeholders are enabled, otherwise plain text. */
  insertText: string;
  /** Same edit without placeholders; useful for previews and tests. */
  plainText: string;
  /** Non-overlapping insertions outside the primary edit range. */
  additionalEdits: AdditionalEdit[];
  /** Whether insertText uses VS Code snippet placeholder syntax. */
  isSnippet: boolean;
  /** Leading whitespace of the line on which the declaration starts. */
  baseIndent: string;
  multiline: boolean;
  fieldCount: number;
  valueCount: number;
  detail: string;
  plainInitializer: string;
}

interface MatchedDeclaration {
  type: TypeShape;
  typeName: string;
}

const LEADING_SPECIFIERS = new Set([
  'static',
  'extern',
  'auto',
  'register',
  'const',
  'volatile',
  'restrict',
  '__restrict',
  '__restrict__',
  '__const',
  '__volatile',
  '__volatile__',
  '_Atomic',
  '_Thread_local',
  'thread_local',
  '__thread',
  '__extension__',
  'inline',
  '__inline',
  '__inline__',
]);

const INVALID_VARIABLE_NAMES = new Set([
  ...LEADING_SPECIFIERS,
  'typedef',
  'struct',
  'union',
  'enum',
  'return',
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'default',
]);

function isWhitespaceOnly(text: string): boolean {
  return /^\s*$/.test(text);
}

function lineIndentAt(text: string, offset: number): string {
  const lineStart = text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
  const match = /^[ \t]*/.exec(text.slice(lineStart));
  return match ? match[0] : '';
}

function buildRenderOptions(text: string, varOffset: number, options: CompletionOptions, snippet: boolean): RenderOptions {
  return {
    ...options,
    snippetPlaceholders: snippet,
    baseIndent: lineIndentAt(text, varOffset),
    relativeSnippetIndent: snippet,
  };
}

/**
 * Validate that tokens [start, varIndex) are declaration specifiers for a
 * single variable named at varIndex, with no pointer or array declarator.
 */
function matchDeclaration(tokens: Token[], varIndex: number): MatchedDeclaration | undefined {
  if (varIndex <= 0 || tokens[varIndex]?.kind !== 'ident') {
    return undefined;
  }
  const variableName = tokens[varIndex]!.text;
  if (
    INVALID_VARIABLE_NAMES.has(variableName) ||
    isTypeKeyword(variableName) ||
    isNonTypeKeyword(variableName)
  ) {
    return undefined;
  }

  let start = varIndex;
  while (start > 0) {
    const previous = tokens[start - 1]!.text;
    if (previous === ';' || previous === '{' || previous === '}') {
      break;
    }
    // A comma at the outermost level would mean another declarator. The
    // depth-tracking below stops at the first comma that is not inside
    // attributes/parentheses, leaving reject-on-comma behavior explicit.
    if (previous === ',') {
      return undefined;
    }
    start--;
  }
  let p = start;
  const end = varIndex;

  // Storage classes, qualifiers and attributes before the base type.
  let progressed = true;
  while (p < end && progressed) {
    progressed = false;
    const attrEnd = skipAttributes(tokens, p, end);
    if (attrEnd !== p) {
      p = attrEnd;
      progressed = true;
    }
    while (p < end && LEADING_SPECIFIERS.has(tokens[p]!.text)) {
      p++;
      progressed = true;
    }
  }
  if (p >= end) {
    return undefined;
  }

  let base: TypeShape | undefined;
  let typeName = '';
  const first = tokens[p]!;
  if (first.text === 'struct' || first.text === 'union') {
    const keyword = first.text;
    p++;
    p = skipAttributes(tokens, p, end);
    const tagToken = tokens[p];
    if (p >= end || tagToken?.kind !== 'ident' || isTypeKeyword(tagToken.text)) {
      return undefined;
    }
    typeName = `${keyword} ${tagToken.text}`;
    base = {
      base: { kind: 'aggregate', aggregateKind: keyword, tag: tagToken.text },
      pointer: false,
      array: false,
    };
    p++;
  } else if (first.kind === 'ident' && !isTypeKeyword(first.text) && !isNonTypeKeyword(first.text)) {
    // Builtin spellings are rejected above; a remaining identifier is a
    // typedef-name candidate resolved against the project index.
    typeName = first.text;
    base = { base: { kind: 'named', name: first.text }, pointer: false, array: false };
    p++;
  } else {
    return undefined;
  }

  // Only trailing qualifiers/attributes may follow the base type before the
  // variable name. A `*`, `(`, or second identifier means this is either a
  // pointer declaration, a function declaration, or not a declaration at all.
  while (p < end) {
    const attrEnd = skipAttributes(tokens, p, end);
    if (attrEnd !== p) {
      p = attrEnd;
      continue;
    }
    if (LEADING_SPECIFIERS.has(tokens[p]!.text)) {
      p++;
      continue;
    }
    return undefined;
  }
  return { type: base, typeName };
}

function resolveAggregate(
  index: ProjectIndex,
  uri: string,
  type: TypeShape
): { aggregate: AggregateDef } | undefined {
  const resolved = index.resolveType(type, uri);
  if (
    resolved.category !== 'aggregate' ||
    resolved.pointer ||
    resolved.array ||
    !resolved.aggregate
  ) {
    return undefined;
  }
  return { aggregate: resolved.aggregate };
}

function finishPlan(args: {
  aggregate: AggregateDef;
  typeName: string;
  variableName: string;
  editStart: number;
  editEnd: number;
  insertText: string;
  plainText: string;
  snippet: boolean;
  rendered: RenderedInitializer;
  plainRendered: RenderedInitializer;
  additionalEdits?: AdditionalEdit[];
  baseIndent: string;
}): CompletionPlan {
  const { aggregate, typeName, rendered, plainRendered, snippet } = args;
  return {
    aggregate,
    typeName,
    variableName: args.variableName,
    editStart: args.editStart,
    editEnd: args.editEnd,
    insertText: args.insertText,
    plainText: args.plainText,
    additionalEdits: args.additionalEdits ?? [],
    isSnippet: snippet,
    baseIndent: args.baseIndent,
    multiline: rendered.multiline,
    fieldCount: rendered.fieldCount,
    valueCount: rendered.valueCount,
    detail: `StructFill 指定初始化 · ${typeName} · ${rendered.fieldCount} 个成员`,
    plainInitializer: plainRendered.text,
  };
}

/**
 * Insert members between an already typed `{` and its (optional) closing `}`.
 * Both snippet and plain rendering share the same structure.
 */
function buildBraceInterior(args: {
  rendered: RenderedInitializer;
  baseIndent: string;
  gapHasNewline: boolean;
  existingClose: boolean;
  suffixGap: string;
  appendFinalTabstop: boolean;
}): string {
  const { rendered, baseIndent, gapHasNewline, existingClose, suffixGap } = args;
  // Renderer interior strings already carry the trailing comma after every
  // assignment, including the last. Snippet renderings use relative indent;
  // plain renderings carry absolute indentation.
  const single = rendered.interiorSingleLine;
  const multi = rendered.interiorMultiline;
  let out: string;

  if (gapHasNewline) {
    // The newline and indentation before the cursor already exist in the
    // document. Keep them and continue on the current line: this is safe for
    // both snippet insertion (which would otherwise add the line indent a
    // second time) and plain insertion.
    out = single;
    if (existingClose) {
      if (suffixGap.length === 0) {
        out += ' ';
      }
    } else {
      out += ' };';
    }
  } else if (rendered.multiline) {
    if (args.appendFinalTabstop) {
      // Emit continuation lines with relative indentation only. VS Code's
      // snippet engine prefixes them with the declaration line's indent.
      const relativeMulti = rendered.interiorMultiline;
      if (existingClose) {
        out = '\n' + relativeMulti;
        if (/[\r\n]/.test(suffixGap)) {
          out += '$0';
        } else {
          // The engine indents the line holding the final tabstop, which
          // aligns the pre-existing closing brace with this declaration.
          out += '\n$0';
        }
      } else {
        out = '\n' + relativeMulti + '\n};$0';
      }
      return out;
    }
    if (existingClose) {
      out = '\n' + multi;
      if (!/[\r\n]/.test(suffixGap)) {
        out += '\n' + baseIndent;
      }
    } else {
      out = '\n' + multi + '\n' + baseIndent + '};';
    }
  } else if (existingClose) {
    out = ' ' + single;
    if (suffixGap.length === 0) {
      out += ' ';
    }
  } else {
    out = ' ' + single + ' };';
  }
  if (args.appendFinalTabstop) {
    out += '$0';
  }
  return out;
}

/**
 * Compute the completion edit for the cursor position, if the position is a
 * supported struct variable declaration:
 *
 *   Point p|                  -> ` = { ... };`
 *   Point p = |               -> `{ ... };`
 *   Point p = {|}             -> members inserted between the braces
 *
 * Returns undefined everywhere else so other C completions remain untouched.
 */
export function planCompletion(
  index: ProjectIndex,
  uri: string,
  text: string,
  offset: number,
  options: CompletionOptions
): CompletionPlan | undefined {
  if (offset < 0 || offset > text.length) {
    return undefined;
  }
  const lex = tokenize(text);
  if (isOffsetProtected(lex, offset)) {
    return undefined;
  }
  const tokens = lex.tokens;
  // The cursor may not sit in the middle of a token.
  for (const token of tokens) {
    if (token.start >= offset) {
      break;
    }
    if (token.start < offset && offset < token.end) {
      return undefined;
    }
  }
  let leftCount = 0;
  while (leftCount < tokens.length && tokens[leftCount]!.end <= offset) {
    leftCount++;
  }
  if (leftCount === 0) {
    return undefined;
  }
  if (index.isInsideAggregateBody(uri, offset)) {
    return undefined;
  }
  const after = tokens.slice(leftCount);
  const last = tokens[leftCount - 1]!;

  // ---------------------------------------------------------------------
  // 1. `Point p|` / `Point p |` — append a complete initializer.
  // ---------------------------------------------------------------------
  if (last.kind === 'ident' && /^[ \t]*$/.test(text.slice(last.end, offset))) {
    const matched = matchDeclaration(tokens, leftCount - 1);
    const target = matched && resolveAggregate(index, uri, matched.type);
    if (matched && target) {
      const next = after[0];
      if (next && next.text !== ';' && next.text !== ',' && next.text !== '}') {
        return undefined;
      }
      // An existing semicolon or a following declarator means our inserted
      // initializer must not add another semicolon.
      const suppressSemicolon = next?.text === ';' || next?.text === ',';
      const rendered = renderInitializer(
        target.aggregate,
        index,
        buildRenderOptions(text, last.start, options, options.snippetPlaceholders)
      );
      if (!rendered) {
        return undefined;
      }
      const plainRendered = renderInitializer(
        target.aggregate,
        index,
        buildRenderOptions(text, last.start, options, false)
      );
      if (!plainRendered) {
        return undefined;
      }
      const tail = suppressSemicolon ? '' : ';';
      const snippetText = ` = ${rendered.text}${tail}${options.snippetPlaceholders ? '$0' : ''}`;
      const plainText = ` = ${plainRendered.text}${tail}`;
      return finishPlan({
        aggregate: target.aggregate,
        typeName: matched.typeName,
        variableName: last.text,
        editStart: last.end,
        editEnd: offset,
        insertText: options.snippetPlaceholders ? snippetText : plainText,
        plainText,
        snippet: options.snippetPlaceholders,
        rendered,
        plainRendered,
        baseIndent: lineIndentAt(text, last.start),
      });
    }
  }

  // ---------------------------------------------------------------------
  // 2. `Point p = |` — insert a complete initializer after the equals sign.
  // ---------------------------------------------------------------------
  if (last.text === '=') {
    const eqIndex = leftCount - 1;
    const varIndex = eqIndex - 1;
    if (varIndex >= 0 && tokens[varIndex]!.kind === 'ident') {
      const matched = matchDeclaration(tokens, varIndex);
      const target = matched && resolveAggregate(index, uri, matched.type);
      const next = after[0];
      if (matched && target && (!next || next.text === ';' || next.text === '}')) {
        const varToken = tokens[varIndex]!;
        const rendered = renderInitializer(
          target.aggregate,
          index,
          buildRenderOptions(text, varToken.start, options, options.snippetPlaceholders)
        );
        if (!rendered) {
          return undefined;
        }
        const plainRendered = renderInitializer(
          target.aggregate,
          index,
          buildRenderOptions(text, varToken.start, options, false)
        );
        if (!plainRendered) {
          return undefined;
        }
        const hasSemicolon = next?.text === ';';
        const lead = /\s/.test(text[offset - 1] ?? '') ? '' : ' ';
        const tail = hasSemicolon ? '' : ';';
        const snippetText = `${lead}${rendered.text}${tail}${options.snippetPlaceholders ? '$0' : ''}`;
        const plainText = `${lead}${plainRendered.text}${tail}`;
        return finishPlan({
          aggregate: target.aggregate,
          typeName: matched.typeName,
          variableName: varToken.text,
          editStart: offset,
          editEnd: offset,
          insertText: options.snippetPlaceholders ? snippetText : plainText,
          plainText,
          snippet: options.snippetPlaceholders,
          rendered,
          plainRendered,
          baseIndent: lineIndentAt(text, varToken.start),
        });
      }
    }
  }

  // ---------------------------------------------------------------------
  // 3. `Point p = {|` (optionally with an auto-closed `}`) — fill braces.
  // ---------------------------------------------------------------------
  if (last.text === '{' && leftCount >= 3) {
    const openIndex = leftCount - 1;
    const eqIndex = openIndex - 1;
    const varIndex = openIndex - 2;
    if (tokens[eqIndex]!.text === '=' && tokens[varIndex]!.kind === 'ident') {
      const rawGap = text.slice(last.end, offset);
      if (isWhitespaceOnly(rawGap)) {
        const matched = matchDeclaration(tokens, varIndex);
        const target = matched && resolveAggregate(index, uri, matched.type);
        if (matched && target) {
          const next = after[0];
          let existingClose = false;
          if (next?.text === '}') {
            // Decide whether this `}` closes the initializer (auto-closed by
            // the editor or typed manually) or is an enclosing block's brace.
            // Adding `{` to otherwise balanced source makes the whole-file
            // brace balance zero exactly when a matching `}` was also added.
            let braceBalance = 0;
            for (const token of tokens) {
              if (token.text === '{') braceBalance++;
              else if (token.text === '}') braceBalance--;
            }
            if (braceBalance <= 0) {
              existingClose = findMatching(tokens, openIndex) === leftCount;
            } else if (/[\r\n]/.test(text.slice(offset, next.start))) {
              // Ambiguous with an enclosing brace on a later line and the
              // document is not balanced. Refuse to guess rather than corrupt
              // the surrounding scopes.
              return undefined;
            }
            // On the same line with an unbalanced document, the brace is
            // treated as an outer closing brace and our own `}` is inserted.
          }
          if (!next || next.text === '}' || next.text === ';') {
            const varToken = tokens[varIndex]!;
            const snippet = options.snippetPlaceholders;
            const rendered = renderInitializer(
              target.aggregate,
              index,
              buildRenderOptions(text, varToken.start, options, snippet)
            );
            const plainRendered = renderInitializer(
              target.aggregate,
              index,
              buildRenderOptions(text, varToken.start, options, false)
            );
            if (rendered && plainRendered) {
              const gapHasNewline = /[\r\n]/.test(rawGap);
              // On a new line, keep both the newline and the already existing
              // indentation; the snippet is appended at the cursor and stays
              // on one line. On the opening-brace line, replace any spaces
              // between `{` and the cursor.
              const editStart = gapHasNewline ? offset : last.end;
              const suffixGap = existingClose && next ? text.slice(offset, next.start) : '';
              const baseIndent = lineIndentAt(text, varToken.start);
              const insertText = buildBraceInterior({
                rendered,
                baseIndent,
                gapHasNewline,
                existingClose: Boolean(existingClose),
                suffixGap,
                appendFinalTabstop: snippet,
              });
              const plainText = buildBraceInterior({
                rendered: plainRendered,
                baseIndent,
                gapHasNewline,
                existingClose: Boolean(existingClose),
                suffixGap,
                appendFinalTabstop: false,
              });
              return finishPlan({
                aggregate: target.aggregate,
                typeName: matched.typeName,
                variableName: varToken.text,
                editStart,
                editEnd: offset,
                insertText,
                plainText,
                snippet,
                rendered,
                plainRendered,
                baseIndent,
                additionalEdits:
                  existingClose && next && tokens[leftCount + 1]?.text !== ';'
                    ? [{ offset: next.end, newText: ';' }]
                    : [],
              });
            }
          }
        }
      }
    }
  }

  return undefined;
}

/** Apply a plan's plain edit; primarily used by tests and documentation. */
export function applyPlainPlan(text: string, plan: CompletionPlan): string {
  return applyEditsWithInsertion(text, plan, plan.plainText);
}

/** Apply an accepted snippet plan without placeholder navigation (defaults kept). */
export function applySnippetDefaults(text: string, plan: CompletionPlan): string {
  let withoutTabstops = plan.insertText
    .replace(/\$0/g, '')
    .replace(/\$\{\d+:((?:\\.|[^}])*)\}/g, (_m, value: string) =>
      value.replace(/\\\$/g, '$').replace(/\\\}/g, '}').replace(/\\\\/g, '\\')
    );
  if (plan.isSnippet) {
    // VS Code's snippet engine prefixes every continuation line with the
    // declaration line's indentation (its "adjust indentation" pass).
    withoutTabstops = withoutTabstops.replace(/\n/g, '\n' + plan.baseIndent);
  }
  return applyEditsWithInsertion(text, plan, withoutTabstops);
}

function applyEditsWithInsertion(text: string, plan: CompletionPlan, insertion: string): string {
  const edits = [
    { start: plan.editStart, end: plan.editEnd, text: insertion },
    ...plan.additionalEdits.map((edit) => ({ start: edit.offset, end: edit.offset, text: edit.newText })),
  ].sort((a, b) => b.start - a.start);
  let result = text;
  for (const edit of edits) {
    // Edits are in original-document coordinates and applied right-to-left,
    // so each earlier range remains valid after later insertions.
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }
  return result;
}
