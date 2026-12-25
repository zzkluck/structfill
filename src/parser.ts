import { findMatching, Token, tokenize } from './lexer';
import {
  AggregateDef,
  AggregateKind,
  AliasDef,
  BaseRef,
  BuiltinCategory,
  Member,
  ParsedFile,
  TypeShape,
} from './model';

/**
 * Parser for the declaration subset a designated-initializer completion needs:
 * aggregate definitions, their members, and typedef aliases.
 *
 * It is intentionally tolerant. Real projects contain attributes, macros and
 * conditional branches; an unusual declaration should be skipped or treated as
 * an unknown type, never abort indexing of the rest of the file.
 */

const STORAGE_AND_QUALIFIERS = new Set([
  'const',
  'volatile',
  'restrict',
  '__restrict',
  '__restrict__',
  '__const',
  '__volatile',
  '__volatile__',
  'static',
  'extern',
  'auto',
  'register',
  'typedef',
  'inline',
  '__inline',
  '__inline__',
  '_Noreturn',
  '_Thread_local',
  'thread_local',
  '__thread',
  '__extension__',
]);

const INTEGER_KEYWORDS = new Set([
  'void',
  'char',
  'short',
  'int',
  'long',
  'signed',
  'unsigned',
  '_Bool',
  'bool',
  '__int128',
  '__int128_t',
  '__uint128_t',
  '_BitInt',
  '_Complex',
  '__complex__',
]);

const FLOATING_KEYWORDS = new Set([
  'float',
  'double',
  '_Float16',
  '_Float32',
  '_Float64',
  '_Float128',
  '_Float32x',
  '_Float64x',
  '__fp16',
  '__bf16',
]);

const ATTRIBUTE_MARKERS = new Set([
  '__attribute__',
  '__attribute',
  '__declspec',
  '_Alignas',
  'alignas',
  '__alignof__',
  '__asm__',
  '__asm',
  'asm',
]);

const NON_TYPE_KEYWORDS = new Set([
  'return',
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'default',
  'break',
  'continue',
  'goto',
  'sizeof',
  '_Alignof',
  'alignof',
  'offsetof',
  'typeof',
  '__typeof__',
  '__typeof',
  'typeof_unqual',
  '__auto_type',
  '_Generic',
  '_Static_assert',
  'static_assert',
]);

export function isTypeKeyword(text: string): boolean {
  return INTEGER_KEYWORDS.has(text) || FLOATING_KEYWORDS.has(text) || text === '_Atomic';
}

export function isAttributeMarker(text: string): boolean {
  return ATTRIBUTE_MARKERS.has(text);
}

export function isNonTypeKeyword(text: string): boolean {
  return NON_TYPE_KEYWORDS.has(text);
}

export function skipAttributes(tokens: Token[], pos: number, end = tokens.length): number {
  let i = pos;
  while (i < end) {
    const text = tokens[i]!.text;
    if (ATTRIBUTE_MARKERS.has(text)) {
      const next = tokens[i + 1];
      if (next?.text === '(') {
        const close = findMatching(tokens, i + 1);
        i = close === -1 ? i + 1 : close + 1;
      } else {
        i++;
      }
      continue;
    }
    // C23 / C++11 `[[attribute]]` groups.
    if (text === '[' && tokens[i + 1]?.text === '[') {
      let depth = 2;
      i += 2;
      while (i < end && depth > 0) {
        if (tokens[i]!.text === '[') {
          depth++;
        } else if (tokens[i]!.text === ']') {
          depth--;
        }
        i++;
      }
      continue;
    }
    break;
  }
  return i;
}

export interface AggregateHeaderInfo {
  tag?: string;
  openBraceIndex: number;
  closeBraceIndex: number;
}

export function inspectAggregateHeader(tokens: Token[], keywordIndex: number): AggregateHeaderInfo | undefined {
  const keyword = tokens[keywordIndex]?.text;
  if (keyword !== 'struct' && keyword !== 'union') {
    return undefined;
  }
  let i = skipAttributes(tokens, keywordIndex + 1);
  let tag: string | undefined;
  const tagToken = tokens[i];
  if (tagToken?.kind === 'ident' && !ATTRIBUTE_MARKERS.has(tagToken.text) && tagToken.text !== 'struct' && tagToken.text !== 'union') {
    tag = tagToken.text;
    i++;
  }
  i = skipAttributes(tokens, i);
  if (tokens[i]?.text !== '{') {
    return undefined;
  }
  const close = findMatching(tokens, i);
  if (close === -1) {
    return undefined;
  }
  return { tag, openBraceIndex: i, closeBraceIndex: close };
}

interface BaseParseResult {
  base: BaseRef;
  /** Next token index after the declaration specifiers. */
  pos: number;
  consumed: boolean;
}

class FileParser {
  private readonly aggregates = new Map<string, AggregateDef>();
  private readonly byKeyword = new Map<number, string>();
  private readonly aliases: AliasDef[] = [];
  private nextAggregate = 1;

  constructor(
    private readonly uri: string,
    private readonly tokens: Token[]
  ) {}

  parse(): ParsedFile {
    // Pass 1: all inline aggregate definitions, including nested ones reached
    // recursively while parsing members.
    for (let i = 0; i < this.tokens.length; i++) {
      const text = this.tokens[i]!.text;
      if (text !== 'struct' && text !== 'union') {
        continue;
      }
      const header = inspectAggregateHeader(this.tokens, i);
      if (header) {
        this.parseAggregateAt(i);
      }
    }

    // Pass 2: typedef declarations. Inline aggregates are already cached by
    // keyword index, so typedef parsing never creates duplicate definitions.
    for (let i = 0; i < this.tokens.length; i++) {
      if (this.tokens[i]!.text !== 'typedef') {
        continue;
      }
      let j = i + 1;
      let parens = 0;
      let brackets = 0;
      let braces = 0;
      for (; j < this.tokens.length; j++) {
        const t = this.tokens[j]!.text;
        if (t === '(') parens++;
        else if (t === ')') parens = Math.max(0, parens - 1);
        else if (t === '[') brackets++;
        else if (t === ']') brackets = Math.max(0, brackets - 1);
        else if (t === '{') braces++;
        else if (t === '}') braces = Math.max(0, braces - 1);
        else if (t === ';' && parens === 0 && brackets === 0 && braces === 0) {
          break;
        }
      }
      if (j >= this.tokens.length) {
        break;
      }
      this.parseTypedef(i + 1, j);
      i = j;
    }

    return {
      uri: this.uri,
      aggregates: Array.from(this.aggregates.values()),
      aliases: this.aliases,
    };
  }

  private parseAggregateAt(keywordIndex: number): string | undefined {
    const cached = this.byKeyword.get(keywordIndex);
    if (cached) {
      return cached;
    }
    const header = inspectAggregateHeader(this.tokens, keywordIndex);
    if (!header) {
      return undefined;
    }
    const localId = `a${this.nextAggregate++}`;
    const def: AggregateDef = {
      localId,
      kind: this.tokens[keywordIndex]!.text as AggregateKind,
      tag: header.tag,
      members: [],
      fileUri: this.uri,
      bodyStart: this.tokens[header.openBraceIndex]!.start,
      bodyEnd: this.tokens[header.closeBraceIndex]!.end,
    };
    // Register before descending so nested parsing can always resolve this ID.
    this.byKeyword.set(keywordIndex, localId);
    this.aggregates.set(localId, def);
    this.parseMembers(def, header.openBraceIndex + 1, header.closeBraceIndex);
    return localId;
  }

  private parseMembers(def: AggregateDef, start: number, end: number): void {
    let segmentStart = start;
    let parens = 0;
    let brackets = 0;
    let braces = 0;
    for (let i = start; i <= end; i++) {
      const text = i === end ? ';' : this.tokens[i]!.text;
      if (text === '(') {
        parens++;
      } else if (text === ')') {
        parens = Math.max(0, parens - 1);
      } else if (text === '[') {
        brackets++;
      } else if (text === ']') {
        brackets = Math.max(0, brackets - 1);
      } else if (text === '{') {
        braces++;
      } else if (text === '}') {
        if (braces > 0) {
          braces--;
        }
      } else if (text === ';' && parens === 0 && brackets === 0 && braces === 0) {
        if (segmentStart < i) {
          this.parseMemberDeclaration(def, segmentStart, i);
        }
        segmentStart = i + 1;
      }
    }
  }

  private parseMemberDeclaration(def: AggregateDef, start: number, end: number): void {
    try {
      const parsed = this.parseBaseSpecifiers(start, end);
      if (!parsed?.consumed) {
        return;
      }
      const base = parsed.base;
      if (parsed.pos >= end) {
        // `struct { ... };` / `union { ... };` is an anonymous member whose
        // fields are promoted into the enclosing aggregate (C11 6.7.2.1p13).
        if (base.kind === 'aggregate' && base.localId) {
          def.members.push({ type: { base, pointer: false, array: false } });
        }
        return;
      }

      const pieces = splitTopLevel(this.tokens, parsed.pos, end, ',');
      for (const [pieceStart, pieceEnd] of pieces) {
        if (pieceStart >= pieceEnd) {
          continue;
        }
        const info = parseDeclarator(this.tokens, pieceStart, pieceEnd);
        if (!info) {
          continue;
        }
        if (!info.name) {
          if (info.bitfield || info.function) {
            continue;
          }
          if (base.kind === 'aggregate' && base.localId) {
            def.members.push({ type: { base, pointer: false, array: false } });
          }
          continue;
        }
        const type: TypeShape = {
          base,
          pointer: info.pointer,
          array: info.array,
        };
        if (info.function && !info.pointer) type.function = true;
        if (info.flexible) type.flexible = true;
        def.members.push({ name: info.name, type, bitfield: info.bitfield || undefined });
      }
    } catch {
      // A malformed or macro-heavy member must not prevent the rest of the
      // aggregate from being indexed.
    }
  }

  private parseTypedef(start: number, end: number): void {
    try {
      const parsed = this.parseBaseSpecifiers(start, end);
      if (!parsed?.consumed || parsed.pos >= end) {
        return;
      }
      for (const [pieceStart, pieceEnd] of splitTopLevel(this.tokens, parsed.pos, end, ',')) {
        if (pieceStart >= pieceEnd) {
          continue;
        }
        const info = parseDeclarator(this.tokens, pieceStart, pieceEnd);
        if (!info?.name || info.bitfield || (info.function && !info.pointer)) {
          continue;
        }
        const type: TypeShape = {
          base: parsed.base,
          pointer: info.pointer,
          array: info.array,
        };
        if (info.flexible) type.flexible = true;
        this.aliases.push({ name: info.name, type, fileUri: this.uri });
      }
    } catch {
      // Ignore this typedef only.
    }
  }

  parseBaseSpecifiers(start: number, end: number): BaseParseResult | undefined {
    let pos = start;
    const builtinWords: string[] = [];
    let explicitBase: BaseRef | undefined;
    let consumed = false;

    while (pos < end) {
      const attrEnd = skipAttributes(this.tokens, pos, end);
      if (attrEnd !== pos) {
        pos = attrEnd;
        consumed = true;
        continue;
      }
      const token = this.tokens[pos]!;
      const text = token.text;

      if (STORAGE_AND_QUALIFIERS.has(text)) {
        pos++;
        consumed = true;
        continue;
      }

      if (text === 'struct' || text === 'union') {
        if (explicitBase || builtinWords.length > 0) {
          break;
        }
        const keywordIndex = pos;
        pos++;
        pos = skipAttributes(this.tokens, pos, end);
        let tag: string | undefined;
        const maybeTag = this.tokens[pos];
        if (maybeTag?.kind === 'ident' && maybeTag.text !== 'struct' && maybeTag.text !== 'union') {
          tag = maybeTag.text;
          pos++;
        }
        pos = skipAttributes(this.tokens, pos, end);
        let localId: string | undefined;
        if (this.tokens[pos]?.text === '{') {
          localId = this.parseAggregateAt(keywordIndex);
          const close = findMatching(this.tokens, pos);
          pos = close === -1 ? end : close + 1;
        }
        explicitBase = {
          kind: 'aggregate',
          aggregateKind: text,
          tag,
          localId,
        };
        consumed = true;
        continue;
      }

      if (text === 'enum') {
        if (explicitBase || builtinWords.length > 0) {
          break;
        }
        pos++;
        pos = skipAttributes(this.tokens, pos, end);
        let tag: string | undefined;
        const maybeTag = this.tokens[pos];
        if (maybeTag?.kind === 'ident') {
          tag = maybeTag.text;
          pos++;
        }
        pos = skipAttributes(this.tokens, pos, end);
        if (this.tokens[pos]?.text === '{') {
          const close = findMatching(this.tokens, pos);
          pos = close === -1 ? end : close + 1;
        }
        explicitBase = { kind: 'enum', tag };
        consumed = true;
        continue;
      }

      if (text === 'typeof' || text === '__typeof__' || text === '__typeof') {
        if (explicitBase || builtinWords.length > 0) {
          break;
        }
        pos++;
        if (this.tokens[pos]?.text === '(') {
          const close = findMatching(this.tokens, pos);
          pos = close === -1 ? end : close + 1;
        }
        explicitBase = { kind: 'unknown' };
        consumed = true;
        continue;
      }

      if (text === '_Atomic') {
        if (this.tokens[pos + 1]?.text === '(') {
          if (explicitBase || builtinWords.length > 0) {
            break;
          }
          const close = findMatching(this.tokens, pos + 1);
          pos = close === -1 ? end : close + 1;
          explicitBase = { kind: 'unknown' };
          consumed = true;
          continue;
        }
        // `_Atomic` as a qualifier is handled by STORAGE_AND_QUALIFIERS in the
        // next iteration; advancing here avoids treating it as a base type.
        pos++;
        consumed = true;
        continue;
      }

      if (INTEGER_KEYWORDS.has(text) || FLOATING_KEYWORDS.has(text)) {
        if (explicitBase) {
          break;
        }
        // `_BitInt(N)` carries its width in parentheses.
        builtinWords.push(text);
        pos++;
        if (text === '_BitInt' && this.tokens[pos]?.text === '(') {
          const close = findMatching(this.tokens, pos);
          pos = close === -1 ? end : close + 1;
        }
        consumed = true;
        continue;
      }

      if (token.kind === 'ident') {
        if (explicitBase || builtinWords.length > 0) {
          break;
        }
        if (NON_TYPE_KEYWORDS.has(text)) {
          return undefined;
        }
        // A sole identifier before the declarator is a typedef name (or a
        // macro that expands to a type). Resolution happens later.
        explicitBase = { kind: 'named', name: text };
        pos++;
        consumed = true;
        continue;
      }
      break;
    }

    if (explicitBase) {
      return { base: explicitBase, pos, consumed };
    }
    if (builtinWords.length > 0) {
      return { base: builtinBaseFromWords(builtinWords), pos, consumed };
    }
    return undefined;
  }
}

function builtinBaseFromWords(words: string[]): BaseRef {
  let category: BuiltinCategory = 'integer';
  if (words.some((w) => FLOATING_KEYWORDS.has(w) || w === '_Complex' || w === '__complex__')) {
    category = 'floating';
  } else if (words.some((w) => w === 'char')) {
    category = 'char';
  } else if (words.some((w) => w === '_Bool' || w === 'bool')) {
    category = 'bool';
  } else if (words.length === 1 && words[0] === 'void') {
    category = 'void';
  }
  return { kind: 'builtin', category, spelling: words.join(' ') };
}

export interface DeclaratorInfo {
  name?: string;
  pointer: boolean;
  array: boolean;
  function: boolean;
  flexible: boolean;
  bitfield: boolean;
}

/** Split a token range on a separator that appears at the outermost nesting. */
export function splitTopLevel(tokens: Token[], start: number, end: number, separator: string): Array<[number, number]> {
  const result: Array<[number, number]> = [];
  let pieceStart = start;
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  for (let i = start; i < end; i++) {
    const text = tokens[i]!.text;
    if (text === '(') parens++;
    else if (text === ')') parens = Math.max(0, parens - 1);
    else if (text === '[') brackets++;
    else if (text === ']') brackets = Math.max(0, brackets - 1);
    else if (text === '{') braces++;
    else if (text === '}') braces = Math.max(0, braces - 1);
    else if (text === separator && parens === 0 && brackets === 0 && braces === 0) {
      result.push([pieceStart, i]);
      pieceStart = i + 1;
    }
  }
  result.push([pieceStart, end]);
  return result;
}

const DECLARATOR_QUALIFIERS = new Set([
  'const',
  'volatile',
  'restrict',
  '__restrict',
  '__restrict__',
  '_Atomic',
  '__const',
  '__volatile',
]);

export function parseDeclarator(tokens: Token[], start: number, end: number): DeclaratorInfo | undefined {
  let s = skipAttributes(tokens, start, end);
  let e = end;
  let bitfield = false;
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  for (let i = s; i < e; i++) {
    const text = tokens[i]!.text;
    if (text === '(') parens++;
    else if (text === ')') parens = Math.max(0, parens - 1);
    else if (text === '[') brackets++;
    else if (text === ']') brackets = Math.max(0, brackets - 1);
    else if (text === '{') braces++;
    else if (text === '}') braces = Math.max(0, braces - 1);
    else if ((text === ':' || text === '=') && parens === 0 && brackets === 0 && braces === 0) {
      if (text === ':') {
        bitfield = true;
      }
      e = i;
      break;
    }
  }
  if (s >= e) {
    return undefined;
  }

  let p = s;
  let pointer = false;
  while (p < e) {
    const attrEnd = skipAttributes(tokens, p, e);
    if (attrEnd !== p) {
      p = attrEnd;
      continue;
    }
    const text = tokens[p]!.text;
    if (text === '*') {
      pointer = true;
      p++;
      continue;
    }
    if (DECLARATOR_QUALIFIERS.has(text)) {
      p++;
      continue;
    }
    break;
  }
  if (p >= e) {
    return { pointer, array: false, function: false, flexible: false, bitfield };
  }

  let name: string | undefined;
  let nameIndex = -1;
  if (tokens[p]!.kind === 'ident' && !isAttributeMarker(tokens[p]!.text)) {
    name = tokens[p]!.text;
    nameIndex = p;
  } else if (tokens[p]!.text === '(') {
    const close = findMatching(tokens, p);
    if (close !== -1 && close < e) {
      // Walk the parenthesized declarator (e.g. `(*callback)` or
      // `(*handlers[4])`) and skip attributes/qualifiers.
      let q = p + 1;
      while (q < close) {
        const attrEnd = skipAttributes(tokens, q, close);
        if (attrEnd !== q) {
          q = attrEnd;
          continue;
        }
        const text = tokens[q]!.text;
        if (text === '*') {
          pointer = true;
          q++;
          continue;
        }
        if (DECLARATOR_QUALIFIERS.has(text)) {
          q++;
          continue;
        }
        if (
          tokens[q]!.kind === 'ident' &&
          !isTypeKeyword(tokens[q]!.text) &&
          !isNonTypeKeyword(tokens[q]!.text) &&
          !DECLARATOR_QUALIFIERS.has(tokens[q]!.text)
        ) {
          name = tokens[q]!.text;
          nameIndex = q;
          break;
        }
        // Nested grouping.
        if (text === '(') {
          q++;
          continue;
        }
        break;
      }
    }
  }

  if (!name || nameIndex === -1) {
    return { pointer, array: false, function: false, flexible: false, bitfield };
  }

  let array = false;
  let flexible = false;
  let isFunction = false;
  let q = nameIndex + 1;
  // Skip only whitespace-equivalent attributes between name and suffix.
  while (q < e) {
    const attrEnd = skipAttributes(tokens, q, e);
    if (attrEnd !== q) {
      q = attrEnd;
      continue;
    }
    break;
  }
  // Only brackets directly after the declared identifier make an array
  // object. For `int (*p)[4]` the immediate next token is `)`: p is a pointer
  // to an array and its correct default is NULL, not an array initializer.
  if (q < e && tokens[q]!.text === '[') {
    // Only brackets directly attached to the declared identifier make an array
    // object. Brackets after a function parameter list belong to parameters.
    array = true;
    let first = true;
    while (q < e && tokens[q]!.text === '[') {
      const close = findMatching(tokens, q);
      if (close === -1 || close > e) {
        break;
      }
      if (close === q + 1) {
        if (first) {
          flexible = true;
        }
      } else {
        first = false;
      }
      q = close + 1;
    }
  } else if (q < e && tokens[q]!.text === '(') {
    isFunction = true;
  }

  return { name, pointer, array, function: isFunction, flexible, bitfield };
}

export function parseCFile(uri: string, source: string): ParsedFile {
  const { tokens } = tokenize(source);
  return new FileParser(uri, tokens).parse();
}
