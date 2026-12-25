/**
 * A small, tolerant C lexer.
 *
 * It is deliberately not a preprocessor: comments, literals and preprocessor
 * directives are excluded so that braces or `struct` keywords inside them can
 * never be mistaken for declarations. Tokens retain UTF-16 offsets so the
 * completion provider can reason about the exact text around the cursor.
 */

export type TokenKind = 'ident' | 'number' | 'literal' | 'punct';

export interface Token {
  kind: TokenKind;
  text: string;
  start: number;
  end: number;
}

export interface NonCodeRange {
  start: number;
  end: number;
  kind: 'comment' | 'literal' | 'preprocessor';
}

export interface LexResult {
  tokens: Token[];
  nonCode: NonCodeRange[];
}

const MULTI_CHAR_PUNCT = [
  '...',
  '<<=',
  '>>=',
  '->',
  '++',
  '--',
  '<<',
  '>>',
  '<=',
  '>=',
  '==',
  '!=',
  '&&',
  '||',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
  '##',
];

function isAsciiDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isIdentStart(text: string, offset: number): boolean {
  const ch = text.charCodeAt(offset);
  if (
    (ch >= 65 && ch <= 90) ||
    (ch >= 97 && ch <= 122) ||
    ch === 95 ||
    ch === 36
  ) {
    return true;
  }
  if (ch < 128) {
    return false;
  }
  const cp = text.codePointAt(offset);
  if (cp === undefined) {
    return false;
  }
  return /[\p{ID_Start}]/u.test(String.fromCodePoint(cp));
}

function isIdentPart(text: string, offset: number): boolean {
  const ch = text.charCodeAt(offset);
  if (isAsciiDigit(text[offset] ?? '') || isIdentStart(text, offset)) {
    return true;
  }
  if (ch < 128) {
    return false;
  }
  const cp = text.codePointAt(offset);
  if (cp === undefined) {
    return false;
  }
  return /[\p{ID_Continue}\u200c\u200d]/u.test(String.fromCodePoint(cp));
}

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v';
}

export function tokenize(source: string): LexResult {
  // A UTF-8 BOM is whitespace to a C compiler. Replace it with a space rather
  // than dropping it so every offset remains aligned with the VS Code document.
  const text = source.charCodeAt(0) === 0xfeff ? ' ' + source.slice(1) : source;
  const tokens: Token[] = [];
  const nonCode: NonCodeRange[] = [];
  const length = text.length;
  let i = 0;
  let atLineStart = true;

  const addToken = (kind: TokenKind, start: number, end: number): void => {
    tokens.push({ kind, text: text.slice(start, end), start, end });
  };

  while (i < length) {
    const ch = text[i]!;

    if (ch === '\\' && text[i + 1] === '\n') {
      // Explicit line splice; treated as whitespace between tokens.
      i += 2;
      atLineStart = false;
      continue;
    }
    if (ch === '\\' && text[i + 1] === '\r' && text[i + 2] === '\n') {
      i += 3;
      atLineStart = false;
      continue;
    }
    if (isWhitespace(ch)) {
      if (ch === '\n' || ch === '\r') {
        atLineStart = true;
      }
      i++;
      continue;
    }

    // Preprocessor directive. A '#' is only a directive when it is the first
    // non-whitespace token on a logical line.
    if (ch === '#' && atLineStart) {
      const start = i;
      while (i < length) {
        if (text[i] === '\\') {
          if (text[i + 1] === '\n') {
            i += 2;
            continue;
          }
          if (text[i + 1] === '\r' && text[i + 2] === '\n') {
            i += 3;
            continue;
          }
        }
        if (text[i] === '\n' || text[i] === '\r') {
          break;
        }
        // Comments inside directives: keep scanning to the physical end of
        // line. A backslash-newline inside a line comment still splices.
        if (text[i] === '/' && text[i + 1] === '*') {
          const close = text.indexOf('*/', i + 2);
          i = close === -1 ? length : close + 2;
          continue;
        }
        if (text[i] === '/' && text[i + 1] === '/') {
          const newline = text.indexOf('\n', i + 2);
          if (newline === -1) {
            i = length;
            break;
          }
          if (text[newline - 1] === '\\') {
            i = newline + 1;
            continue;
          }
          i = newline;
          break;
        }
        i++;
      }
      nonCode.push({ start, end: i, kind: 'preprocessor' });
      continue;
    }

    // Line comment.
    if (ch === '/' && text[i + 1] === '/') {
      const start = i;
      i += 2;
      while (i < length && text[i] !== '\n' && text[i] !== '\r') {
        if (text[i] === '\\' && (text[i + 1] === '\n' || (text[i + 1] === '\r' && text[i + 2] === '\n'))) {
          i += text[i + 1] === '\r' ? 3 : 2;
          continue;
        }
        i++;
      }
      nonCode.push({ start, end: i, kind: 'comment' });
      atLineStart = false;
      continue;
    }

    // Block comment.
    if (ch === '/' && text[i + 1] === '*') {
      const start = i;
      i += 2;
      while (i < length && !(text[i] === '*' && text[i + 1] === '/')) {
        i++;
      }
      i = Math.min(length, i + 2);
      nonCode.push({ start, end: i, kind: 'comment' });
      atLineStart = false;
      continue;
    }

    // String or character literal.
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      while (i < length) {
        const c = text[i]!;
        if (c === '\\') {
          // Handle CRLF after a backslash as one escaped line break.
          if (text[i + 1] === '\r' && text[i + 2] === '\n') {
            i += 3;
          } else {
            i += 2;
          }
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        // Unterminated literal at a raw newline: stop before that newline so
        // one stray quote in broken code cannot swallow the rest of the file.
        if (c === '\n' || c === '\r') {
          break;
        }
        i++;
      }
      i = Math.min(i, length);
      addToken('literal', start, i);
      nonCode.push({ start, end: i, kind: 'literal' });
      atLineStart = false;
      continue;
    }

    // Numbers (including floating constants, hex, suffixes and digit separators).
    if (isAsciiDigit(ch) || (ch === '.' && isAsciiDigit(text[i + 1] ?? ''))) {
      const start = i;
      i++;
      while (i < length) {
        const c = text[i]!;
        if (/[0-9A-Za-z_.]/.test(c)) {
          i++;
          continue;
        }
        if ((c === '+' || c === '-') && /[eEpP]/.test(text[i - 1] ?? '')) {
          i++;
          continue;
        }
        if (c === "'" && /[0-9A-Fa-f]/.test(text[i + 1] ?? '')) {
          i++;
          continue;
        }
        break;
      }
      addToken('number', start, i);
      atLineStart = false;
      continue;
    }

    // Identifier / keyword.
    if (isIdentStart(text, i)) {
      const start = i;
      i++;
      while (i < length && isIdentPart(text, i)) {
        i++;
      }
      addToken('ident', start, i);
      atLineStart = false;
      continue;
    }

    // Punctuators.
    const three = text.slice(i, i + 3);
    const two = text.slice(i, i + 2);
    let punct = ch;
    if (MULTI_CHAR_PUNCT.includes(three)) {
      punct = three;
    } else if (MULTI_CHAR_PUNCT.includes(two)) {
      punct = two;
    }
    addToken('punct', i, i + punct.length);
    i += punct.length;
    atLineStart = false;
  }

  return { tokens, nonCode };
}

/** True when offset lies inside a comment, literal, or preprocessor directive. */
export function isOffsetProtected(lex: LexResult, offset: number): boolean {
  for (const range of lex.nonCode) {
    if (range.start >= offset) {
      break;
    }
    if (offset < range.end) {
      return true;
    }
  }
  return false;
}

/** Index of the matching closing token, or -1 when unbalanced. */
export function findMatching(tokens: Token[], openIndex: number): number {
  const open = tokens[openIndex]?.text;
  if (open !== '{' && open !== '(' && open !== '[') {
    return -1;
  }
  const close = open === '{' ? '}' : open === '(' ? ')' : ']';
  let depth = 0;
  for (let i = openIndex; i < tokens.length; i++) {
    if (tokens[i]!.text === open) {
      depth++;
    } else if (tokens[i]!.text === close) {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

/** Index of the matching opening token, or -1 when unbalanced. */
export function findMatchingBackward(tokens: Token[], closeIndex: number): number {
  const close = tokens[closeIndex]?.text;
  if (close !== '}' && close !== ')' && close !== ']') {
    return -1;
  }
  const open = close === '}' ? '{' : close === ')' ? '(' : '[';
  let depth = 0;
  for (let i = closeIndex; i >= 0; i--) {
    if (tokens[i]!.text === close) {
      depth++;
    } else if (tokens[i]!.text === open) {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}
