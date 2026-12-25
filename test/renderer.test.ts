import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { getEffectiveFieldNames, renderInitializer, RenderedInitializer, RenderOptions } from '../src/renderer';
import { AggregateDef } from '../src/model';
import { DEFAULT_OPTIONS, makeIndex } from './helpers';

const URI = 'file:///project/include/types.h';
const HEADER = `
#include <stdbool.h>

typedef enum { IDLE, BUSY } Status;
typedef struct { int x, y; } Point;
typedef float Real;
typedef struct {
    float f;
    double d;
    long double ld;
    Real alias;
    float arr[3];
    union { float af; int ai; } choice;
} FloatingDefaults;
typedef struct {
    int a;
    double longer_name;
    char *z;
    float mid;
} AlignedNames;
typedef struct {
    int 宽;
    double width_value;
    int 高度;
    int x;
} MixedNames;
typedef struct { int width; int height; } Size;
typedef struct { Size size; Point origin; int depth; } Rect;

typedef struct {
    bool ready;
    char grade;
    float ratio;
    double weight;
    unsigned long long count;
    int *ptr;
    const char *name;
    Point *point_ptr;
    int (*callback)(int, int);
    int values[4];
    double samples[2];
    int *pointers[2];
    Point points[2];
    Status status;
} Basics;

typedef union {
    int i;
    float f;
    char bytes[4];
} Value;

typedef struct {
    int kind;
    Value value;
} Variant;

typedef struct {
    int tag;
    union { int i; float f; };
    struct { short x; short y; };
} Msg;

typedef struct {
    int count;
    int items[];
} IntArray;

typedef struct {
    int data[];
} OnlyFlexible;

typedef struct Node {
    struct Node *next;
    int value;
} Node;

typedef struct Loop {
    struct Loop self;
    int tail;
} Loop;

typedef struct { } Empty;
`;

const index = makeIndex({ 'include/types.h': HEADER });

function def(name: string): AggregateDef {
  const alias = index.resolveAlias(name, URI);
  const aggregate = alias ? index.resolveType(alias.type, alias.fileUri).aggregate : index.resolveTag(name, URI);
  assert.ok(aggregate, `expected aggregate ${name}`);
  return aggregate;
}

function opts(overrides: Partial<RenderOptions> = {}): RenderOptions {
  return { ...DEFAULT_OPTIONS, baseIndent: '    ', ...overrides };
}

function rendered(defName: string, overrides: Partial<RenderOptions> = {}): RenderedInitializer {
  const result = renderInitializer(def(defName), index, opts(overrides));
  assert.ok(result, `expected rendered initializer for ${defName}`);
  return result;
}

test('renders a simple struct as concrete defaults and as editable placeholders', () => {
  const plain = rendered('Point', { snippetPlaceholders: false });
  assert.equal(plain.text, '{ .x = 0, .y = 0, }');
  assert.equal(plain.multiline, false);
  assert.equal(plain.fieldCount, 2);
  assert.equal(plain.valueCount, 2);
  assert.deepEqual(plain.assignments, ['.x = 0', '.y = 0']);

  const snippet = rendered('Point');
  assert.equal(snippet.text, '{ .x = ${1:0}, .y = ${2:0}, }');
  assert.equal(snippet.interiorSingleLine, '.x = ${1:0}, .y = ${2:0},');
});

test('wraps every brace on its own line in multiline mode and places a comma after the final member', () => {
  const plain = rendered('Point', { snippetPlaceholders: false, layout: 'multiline' });
  assert.equal(plain.text, '{\n        .x = 0,\n        .y = 0,\n    }');
  assert.equal(plain.interiorMultiline, '        .x = 0,\n        .y = 0,');
  assert.ok(plain.text.startsWith('{\n'), 'the opening brace is followed by a newline');
  assert.ok(plain.text.endsWith(',\n    }'), 'the last member has a comma and the closing brace is on its own line');

  const snippet = rendered('Point', { layout: 'multiline' });
  assert.equal(snippet.text, '{\n        .x = ${1:0},\n        .y = ${2:0},\n    }');

  // Nested inline lists follow the same rule, and their outer assignment is
  // comma-terminated as well.
  const nested = rendered('Rect', { snippetPlaceholders: false, layout: 'multiline' });
  assert.equal(
    nested.text,
    ['{', '        .size   = { .width  = 0, .height = 0, },', '        .origin = { .x = 0, .y = 0, },', '        .depth  = 0,', '    }'].join('\n')
  );
});

test('chooses defaults by resolved type, including pointers, function pointers, arrays, enums, and alias chains', () => {
  const plain = rendered('Basics', { snippetPlaceholders: false });
  assert.equal(plain.fieldCount, 14);
  assert.equal(plain.valueCount, 14);
  assert.deepEqual(plain.assignments, [
    '.ready     = 0',
    '.grade     = 0',
    '.ratio     = NAN',
    '.weight    = NAN',
    '.count     = 0',
    '.ptr       = NULL',
    '.name      = NULL',
    '.point_ptr = NULL',
    '.callback  = NULL',
    '.values    = { 0 }',
    '.samples   = { NAN }',
    '.pointers  = { NULL }',
    '.points    = { { 0 } }',
    '.status    = 0',
  ]);
  assert.equal(plain.multiline, true, '14 values reach the default auto threshold of 4');
  assert.ok(plain.text.startsWith('{\n        .ready     = 0,'));
  assert.ok(plain.text.endsWith('\n    }'));
  assert.ok(!/\$\{|\$0/.test(plain.text));

  const snippet = rendered('Basics');
  assert.equal(snippet.valueCount, 14);
  assert.equal(snippet.assignments[0], '.ready     = ${1:0}');
  assert.equal(snippet.assignments[8], '.callback  = ${9:NULL}');
  assert.equal(snippet.assignments[9], '.values    = { ${10:0} }');
  assert.equal(snippet.assignments[12], '.points    = { { ${13:0} } }');
  assert.equal(snippet.assignments[13], '.status    = ${14:0}');
  const numbers = Array.from(snippet.text.matchAll(/\$\{(\d+):/g), (m) => Number(m[1]));
  assert.deepEqual(numbers, Array.from({ length: 14 }, (_, i) => i + 1), 'placeholders are sequential and unique');
});

test('uses NAN for every floating category: float, double, long double, aliases, arrays, and a union first member', () => {
  const gap = (columns: number): string => ' '.repeat(columns);
  const plain = rendered('FloatingDefaults', { snippetPlaceholders: false });
  assert.equal(plain.multiline, true);
  assert.equal(
    plain.text,
    [
      '{',
      `        .f${gap(6)}= NAN,`,
      `        .d${gap(6)}= NAN,`,
      `        .ld${gap(5)}= NAN,`,
      `        .alias${gap(2)}= NAN,`,
      `        .arr${gap(4)}= { NAN },`,
      '        .choice = { .af = NAN, },',
      '    }',
    ].join('\n')
  );
  assert.equal(plain.valueCount, 6);

  const snippet = rendered('FloatingDefaults');
  assert.deepEqual(snippet.assignments, [
    `.f${gap(6)}= \${1:NAN}`,
    `.d${gap(6)}= \${2:NAN}`,
    `.ld${gap(5)}= \${3:NAN}`,
    `.alias${gap(2)}= \${4:NAN}`,
    `.arr${gap(4)}= { \${5:NAN} }`,
    '.choice = { .af = ${6:NAN}, }',
  ]);
  assert.ok(!snippet.text.includes('0.0'));
});

test('aligns every equal sign in single-line, multi-line, and snippet output by member name width', () => {
  const gap = (columns: number): string => ' '.repeat(columns);
  const multiline = rendered('AlignedNames', { snippetPlaceholders: false });
  assert.equal(multiline.multiline, true);
  assert.equal(
    multiline.text,
    [
      '{',
      `        .a${gap(11)}= 0,`,
      '        .longer_name = NAN,',
      `        .z${gap(11)}= NULL,`,
      `        .mid${gap(9)}= NAN,`,
      '    }',
    ].join('\n')
  );
  const topLevelColumns = multiline.text
    .split('\n')
    .slice(1, -1)
    .map((line) => line.indexOf('='));
  assert.deepEqual(topLevelColumns, [21, 21, 21, 21], 'all top-level equals share one column');

  const single = rendered('AlignedNames', { snippetPlaceholders: false, layout: 'singleLine' });
  assert.equal(single.multiline, false);
  assert.equal(
    single.text,
    `{ .a${gap(11)}= 0, .longer_name = NAN, .z${gap(11)}= NULL, .mid${gap(9)}= NAN, }`
  );

  const snippet = rendered('AlignedNames');
  assert.deepEqual(snippet.assignments, [
    `.a${gap(11)}= \${1:0}`,
    '.longer_name = ${2:NAN}',
    `.z${gap(11)}= \${3:NULL}`,
    `.mid${gap(9)}= \${4:NAN}`,
  ]);
});

test('measures Unicode member names by display columns so CJK and ASCII equals signs line up', () => {
  const gap = (columns: number): string => ' '.repeat(columns);
  const mixed = rendered('MixedNames', { snippetPlaceholders: false });
  assert.equal(mixed.multiline, true);
  assert.equal(
    mixed.text,
    [
      '{',
      `        .宽${gap(10)}= 0,`,
      '        .width_value = NAN,',
      `        .高度${gap(8)}= 0,`,
      `        .x${gap(11)}= 0,`,
      '    }',
    ].join('\n')
  );
  // Display widths: 宽=2, width_value=11, 高度=4, x=1. Padding plus one space
  // before '=' puts every equal sign in the same editor column.
  const plainSnippet = rendered('MixedNames');
  assert.deepEqual(plainSnippet.assignments, [
    `.宽${gap(10)}= \${1:0}`,
    '.width_value = ${2:NAN}',
    `.高度${gap(8)}= \${3:0}`,
    `.x${gap(11)}= \${4:0}`,
  ]);
});

test('expands nested structs by value, respects the switch, and lays out by value count', () => {
  const auto = rendered('Rect', { snippetPlaceholders: false });
  assert.equal(auto.fieldCount, 3);
  assert.equal(auto.valueCount, 5);
  assert.equal(auto.multiline, true);
  assert.equal(
    auto.text,
    ['{', '        .size   = { .width  = 0, .height = 0, },', '        .origin = { .x = 0, .y = 0, },', '        .depth  = 0,', '    }'].join('\n')
  );

  const single = rendered('Rect', { snippetPlaceholders: false, layout: 'singleLine' });
  assert.equal(single.multiline, false);
  assert.equal(single.text, '{ .size   = { .width  = 0, .height = 0, }, .origin = { .x = 0, .y = 0, }, .depth  = 0, }');

  const forced = rendered('Point', { snippetPlaceholders: false, layout: 'multiline' });
  assert.equal(forced.multiline, true);
  assert.equal(forced.text, '{\n        .x = 0,\n        .y = 0,\n    }');

  const noExpand = rendered('Rect', { snippetPlaceholders: false, expandNestedAggregates: false });
  assert.equal(noExpand.valueCount, 3);
  assert.equal(noExpand.multiline, false);
  assert.equal(noExpand.text, '{ .size   = { 0 }, .origin = { 0 }, .depth  = 0, }');

  const noExpandSnippet = rendered('Rect', { expandNestedAggregates: false });
  assert.equal(noExpandSnippet.text, '{ .size   = { ${1:0} }, .origin = { ${2:0} }, .depth  = ${3:0}, }');

  assert.equal(rendered('Rect', { snippetPlaceholders: false, multilineThreshold: 6 }).multiline, false);
  assert.equal(rendered('Rect', { snippetPlaceholders: false, multilineThreshold: 5 }).multiline, true);
});

test('unions initialize only their first alternative, including named and nested unions', () => {
  const union = rendered('Value', { snippetPlaceholders: false });
  assert.equal(union.text, '{ .i = 0, }');
  assert.equal(union.fieldCount, 1);

  const variant = rendered('Variant', { snippetPlaceholders: false });
  assert.equal(variant.text, '{ .kind  = 0, .value = { .i = 0, }, }');
  assert.equal(variant.valueCount, 2);
  assert.deepEqual(getEffectiveFieldNames(def('Msg'), index), ['tag', 'i', 'x', 'y']);
  const msg = rendered('Msg', { snippetPlaceholders: false, layout: 'singleLine' });
  assert.equal(msg.text, '{ .tag = 0, .i   = 0, .x   = 0, .y   = 0, }');
  assert.equal(msg.assignments.length, 4);
  const msgAuto = rendered('Msg', { snippetPlaceholders: false });
  assert.equal(msgAuto.multiline, true);
});

test('omits flexible array members while keeping ordinary arrays and other members', () => {
  const array = rendered('IntArray', { snippetPlaceholders: false });
  assert.equal(array.text, '{ .count = 0, }');
  assert.equal(array.fieldCount, 1);
  const only = renderInitializer(def('OnlyFlexible'), index, opts({ snippetPlaceholders: false }));
  assert.equal(only, undefined);
});

test('handles self-referential pointer members and guards recursive value cycles', () => {
  const node = rendered('Node', { snippetPlaceholders: false });
  assert.equal(node.text, '{ .next  = NULL, .value = 0, }');
  const loop = rendered('Loop', { snippetPlaceholders: false });
  assert.equal(loop.text, '{ .self = { 0 }, .tail = 0, }');
  assert.equal(loop.valueCount, 2);
});

test('returns undefined for aggregates with no initializable members', () => {
  assert.equal(renderInitializer(def('Empty'), index, opts({ snippetPlaceholders: false })), undefined);
});

test('honors custom defaults and indentation settings', () => {
  const custom = rendered('Rect', {
    snippetPlaceholders: false,
    integerDefault: '42',
    floatingDefault: '1.5f',
    pointerDefault: 'nullptr',
    indentUnit: '\t',
    baseIndent: '',
    multilineThreshold: 5,
  });
  assert.equal(custom.multiline, true);
  assert.equal(
    custom.text,
    ['{', '\t.size   = { .width  = 42, .height = 42, },', '\t.origin = { .x = 42, .y = 42, },', '\t.depth  = 42,', '}'].join('\n')
  );
  assert.equal(custom.assignments[0], '.size   = { .width  = 42, .height = 42, }');

  const pointer = rendered('Variant', {
    snippetPlaceholders: false,
    expandNestedAggregates: false,
    pointerDefault: 'nullptr',
    floatingDefault: '1.5f',
  });
  assert.equal(pointer.text, '{ .kind  = 0, .value = { 0 }, }');
});

test('escapes snippet metacharacters in literal defaults and member names', () => {
  const escaped = rendered('Point', { integerDefault: 'a$b}c\\d' });
  assert.equal(escaped.text, '{ .x = ${1:a\\$b\\}c\\\\d}, .y = ${2:a\\$b\\}c\\\\d}, }');
  const plain = rendered('Point', { snippetPlaceholders: false, integerDefault: 'a$b}c\\d' });
  assert.equal(plain.text, '{ .x = a$b}c\\d, .y = a$b}c\\d, }');
});
