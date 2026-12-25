import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { applyPlainPlan, applySnippetDefaults } from '../src/completion';
import { planAt, requirePlan } from './helpers';

const HEADER = `
#include <stdbool.h>
typedef enum { IDLE, BUSY } Status;
typedef struct Point { int x; int y; } Point;
typedef Point Coord;
typedef Point *PointPtr;
typedef int Number;
typedef struct Tri { int a; int b; int c; } Tri;
typedef struct Size { int width; int height; } Size;
typedef struct Rect { Size size; Point origin; int depth; } Rect;
typedef struct Large {
    int alpha;
    int beta;
    int gamma;
    double delta;
    int *epsilon;
} Large;
typedef struct { int count; int items[]; } IntArray;
typedef union { int i; float f; } Value;
`;

const index = (() => {
  const { makeIndex } = require('./helpers') as typeof import('./helpers');
  return makeIndex({ 'include/types.h': HEADER });
})();

test('completes a full initializer after a struct variable name and respects an existing semicolon', () => {
  const a = requirePlan(index, '    Point p|;');
  assert.equal(a.plan.typeName, 'Point');
  assert.equal(a.plan.variableName, 'p');
  assert.equal(a.plan.editStart, a.offset);
  assert.equal(a.plan.editEnd, a.offset);
  assert.equal(a.plan.insertText, ' = { .x = ${1:0}, .y = ${2:0}, }$0');
  assert.equal(a.plan.plainText, ' = { .x = 0, .y = 0, }');
  assert.equal(applyPlainPlan(a.source, a.plan), '    Point p = { .x = 0, .y = 0, };');
  assert.equal(applySnippetDefaults(a.source, a.plan), applyPlainPlan(a.source, a.plan));
  assert.match(a.plan.detail, /StructFill/);
  assert.match(a.plan.detail, /Point/);
  assert.equal(a.plan.valueCount, 2);

  const b = requirePlan(index, '    Point p|\n}');
  assert.equal(b.plan.insertText, ' = { .x = ${1:0}, .y = ${2:0}, };$0');
  assert.equal(applyPlainPlan(b.source, b.plan), '    Point p = { .x = 0, .y = 0, };\n}');

  const c = requirePlan(index, '    Point p |;');
  assert.equal(c.plan.editStart, c.offset - 1, 'the space between name and cursor is replaced');
  assert.equal(applyPlainPlan(c.source, c.plan), '    Point p = { .x = 0, .y = 0, };');

  const d = requirePlan(index, '    Point p|, q;');
  assert.equal(d.plan.plainText, ' = { .x = 0, .y = 0, }');
  assert.equal(applyPlainPlan(d.source, d.plan), '    Point p = { .x = 0, .y = 0, }, q;');

  const e = requirePlan(index, '    Point p|');
  assert.equal(applyPlainPlan(e.source, e.plan), '    Point p = { .x = 0, .y = 0, };');
});

test('supports struct tags, qualifiers, storage classes, and typedef alias chains', () => {
  const cases: Array<[string, string, string]> = [
    ['    struct Point p|;', 'struct Point', '    struct Point p = { .x = 0, .y = 0, };'],
    ['    const struct Point p|;', 'struct Point', '    const struct Point p = { .x = 0, .y = 0, };'],
    ['    struct Point const p|;', 'struct Point', '    struct Point const p = { .x = 0, .y = 0, };'],
    ['    static Point p|;', 'Point', '    static Point p = { .x = 0, .y = 0, };'],
    ['    Point const p|;', 'Point', '    Point const p = { .x = 0, .y = 0, };'],
    ['    Coord c|;', 'Coord', '    Coord c = { .x = 0, .y = 0, };'],
    ['    Tri t|;', 'Tri', '    Tri t = { .a = 0, .b = 0, .c = 0, };'],
    ['    Large value|;', 'Large', '    Large value = {\n        .alpha   = 0,\n        .beta    = 0,\n        .gamma   = 0,\n        .delta   = NAN,\n        .epsilon = NULL,\n    };'],
    ['    Rect r|;', 'Rect', '    Rect r = {\n        .size   = { .width  = 0, .height = 0, },\n        .origin = { .x = 0, .y = 0, },\n        .depth  = 0,\n    };'],
  ];
  for (const [input, typeName, expected] of cases) {
    const { source, plan } = requirePlan(index, input);
    assert.equal(plan.typeName, typeName);
    assert.equal(applyPlainPlan(source, plan), expected);
    assert.equal(applySnippetDefaults(source, plan), expected);
  }
});

test('completes after an equals sign with or without whitespace and avoids duplicate semicolons', () => {
  const a = requirePlan(index, '    Point p = |;');
  assert.equal(a.plan.insertText, '{ .x = ${1:0}, .y = ${2:0}, }$0');
  assert.equal(a.plan.plainText, '{ .x = 0, .y = 0, }');
  assert.equal(applyPlainPlan(a.source, a.plan), '    Point p = { .x = 0, .y = 0, };');
  assert.equal(applySnippetDefaults(a.source, a.plan), applyPlainPlan(a.source, a.plan));

  const b = requirePlan(index, '    Point p = |\n}');
  assert.equal(b.plan.plainText, '{ .x = 0, .y = 0, };');
  assert.equal(applyPlainPlan(b.source, b.plan), '    Point p = { .x = 0, .y = 0, };\n}');

  const c = requirePlan(index, '    Point p=|;');
  assert.equal(c.plan.plainText, ' { .x = 0, .y = 0, }');
  assert.equal(applyPlainPlan(c.source, c.plan), '    Point p= { .x = 0, .y = 0, };');

  const d = requirePlan(index, '    struct Point p = |');
  assert.equal(applyPlainPlan(d.source, d.plan), '    struct Point p = { .x = 0, .y = 0, };');

  const e = requirePlan(index, '    Point p =|;');
  assert.equal(applyPlainPlan(e.source, e.plan), '    Point p = { .x = 0, .y = 0, };');
});

test('fills an empty brace pair, keeps existing braces, and adds a missing semicolon after the closing brace', () => {
  const closed = requirePlan(index, '    Point p = {|};');
  assert.equal(closed.plan.insertText, ' .x = ${1:0}, .y = ${2:0}, $0');
  assert.equal(closed.plan.plainText, ' .x = 0, .y = 0, ');
  assert.deepEqual(closed.plan.additionalEdits, []);
  assert.equal(applyPlainPlan(closed.source, closed.plan), '    Point p = { .x = 0, .y = 0, };');
  assert.equal(applySnippetDefaults(closed.source, closed.plan), '    Point p = { .x = 0, .y = 0, };');

  const autoClosed = requirePlan(index, '    Point p = {|}\n}');
  assert.equal(autoClosed.plan.editStart, autoClosed.offset);
  assert.deepEqual(autoClosed.plan.additionalEdits, [{ offset: autoClosed.offset + 1, newText: ';' }]);
  assert.equal(applyPlainPlan(autoClosed.source, autoClosed.plan), '    Point p = { .x = 0, .y = 0, };\n}');
  assert.equal(applySnippetDefaults(autoClosed.source, autoClosed.plan), '    Point p = { .x = 0, .y = 0, };\n}');
  assert.ok(!applySnippetDefaults(autoClosed.source, autoClosed.plan).includes('$'));

  const noClose = requirePlan(index, '    Point p = {|');
  assert.equal(noClose.plan.insertText, ' .x = ${1:0}, .y = ${2:0}, };$0');
  assert.equal(noClose.plan.plainText, ' .x = 0, .y = 0, };');
  assert.equal(applyPlainPlan(noClose.source, noClose.plan), '    Point p = { .x = 0, .y = 0, };');

  const singleAlready = requirePlan(index, '    Tri t = {|};');
  assert.equal(singleAlready.plan.insertText, ' .a = ${1:0}, .b = ${2:0}, .c = ${3:0}, $0');
  assert.equal(applyPlainPlan(singleAlready.source, singleAlready.plan), '    Tri t = { .a = 0, .b = 0, .c = 0, };');

  const multilineExisting = requirePlan(index, '    Rect r = {|};\n}');
  assert.equal(
    multilineExisting.plan.insertText,
    '\n    .size   = { .width  = ${1:0}, .height = ${2:0}, },\n    .origin = { .x = ${3:0}, .y = ${4:0}, },\n    .depth  = ${5:0},\n$0'
  );
  // The snippet carries relative indentation; VS Code indents continuation
  // lines using the declaration line. applySnippetDefaults models that pass.
  assert.deepEqual(multilineExisting.plan.additionalEdits, [], 'the existing semicolon after the auto-closed brace is reused');
  const expectedRect = [
    '    Rect r = {',
    '        .size   = { .width  = 0, .height = 0, },',
    '        .origin = { .x = 0, .y = 0, },',
    '        .depth  = 0,',
    '    };',
    '}',
  ].join('\n');
  assert.equal(applyPlainPlan(multilineExisting.source, multilineExisting.plan), expectedRect);
  assert.equal(applySnippetDefaults(multilineExisting.source, multilineExisting.plan), expectedRect);

  const multilineNoClose = requirePlan(index, '    Rect r = {|');
  assert.deepEqual(multilineNoClose.plan.additionalEdits, []);
  assert.ok(multilineNoClose.plan.insertText.endsWith('\n};$0'));
  assert.equal(
    applyPlainPlan(multilineNoClose.source, multilineNoClose.plan),
    [
      '    Rect r = {',
      '        .size   = { .width  = 0, .height = 0, },',
      '        .origin = { .x = 0, .y = 0, },',
      '        .depth  = 0,',
      '    };',
    ].join('\n')
  );
});

test('handles newlines and indentation around an already opened initializer synchronously and safely', () => {
  const inside = requirePlan(index, '    Point p = {\n        |}');
  assert.equal(inside.plan.editStart, inside.offset, 'existing cursor-line indentation is reused');
  assert.equal(inside.plan.plainText, '.x = 0, .y = 0, ');
  assert.deepEqual(inside.plan.additionalEdits, [{ offset: inside.offset + 1, newText: ';' }]);
  assert.equal(applyPlainPlan(inside.source, inside.plan), '    Point p = {\n        .x = 0, .y = 0, };');

  const noClose = requirePlan(index, '    Tri t = {\n        |');
  assert.equal(applyPlainPlan(noClose.source, noClose.plan), '    Tri t = {\n        .a = 0, .b = 0, .c = 0, };');

  const autoClosedNextLine = requirePlan(index, 'void f(void) {\n    Point p = {\n        |}\n}\n');
  assert.equal(autoClosedNextLine.plan.editStart, autoClosedNextLine.offset, 'cursor-line indentation stays in the document');
  assert.equal(autoClosedNextLine.plan.insertText, '.x = ${1:0}, .y = ${2:0}, $0');
  assert.deepEqual(autoClosedNextLine.plan.additionalEdits, [{ offset: autoClosedNextLine.offset + 1, newText: ';' }]);
  assert.equal(
    applyPlainPlan(autoClosedNextLine.source, autoClosedNextLine.plan),
    'void f(void) {\n    Point p = {\n        .x = 0, .y = 0, };\n}\n'
  );
  assert.equal(
    applySnippetDefaults(autoClosedNextLine.source, autoClosedNextLine.plan),
    applyPlainPlan(autoClosedNextLine.source, autoClosedNextLine.plan)
  );

  const autoClosedIndented = requirePlan(index, 'void f(void) {\n    Point p = {\n        |\n    }\n}\n');
  assert.equal(
    applyPlainPlan(autoClosedIndented.source, autoClosedIndented.plan),
    'void f(void) {\n    Point p = {\n        .x = 0, .y = 0,\n    };\n}\n'
  );
  assert.equal(
    applySnippetDefaults(autoClosedIndented.source, autoClosedIndented.plan),
    applyPlainPlan(autoClosedIndented.source, autoClosedIndented.plan)
  );

  // Without a matching auto-closed brace, a closing brace on a later line is
  // ambiguous with the enclosing block. Refuse to guess rather than corrupt
  // outer scopes.
  const ambiguous = planAt(index, 'void f(void) {\n    Point p = {\n        |\n}\n');
  assert.equal(ambiguous.plan, undefined);
  const ordinaryFunction = planAt(index, 'void f(void) {\n    Point p = {|\n}\n');
  assert.equal(ordinaryFunction.plan, undefined);
});

test('disabling placeholders produces plain text with concrete defaults', () => {
  const { source, plan } = requirePlan(index, '    Rect r|;', { snippetPlaceholders: false });
  assert.equal(plan.isSnippet, false);
  assert.equal(plan.insertText, plan.plainText);
  assert.ok(!plan.insertText.includes('${'));
  assert.equal(applyPlainPlan(source, plan), '    Rect r = {\n        .size   = { .width  = 0, .height = 0, },\n        .origin = { .x = 0, .y = 0, },\n        .depth  = 0,\n    };');
});

test('honors layout, expansion, threshold, and default value settings', () => {
  const forced = requirePlan(index, '    Tri t|;', { layout: 'multiline' });
  assert.equal(forced.plan.multiline, true);
  assert.equal(
    applyPlainPlan(forced.source, forced.plan),
    '    Tri t = {\n        .a = 0,\n        .b = 0,\n        .c = 0,\n    };'
  );

  const single = requirePlan(index, '    Large value|;', { layout: 'singleLine' });
  assert.equal(single.plan.multiline, false);
  assert.equal(
    applyPlainPlan(single.source, single.plan),
    '    Large value = { .alpha   = 0, .beta    = 0, .gamma   = 0, .delta   = NAN, .epsilon = NULL, };'
  );

  const flat = requirePlan(index, '    Rect r|;', { expandNestedAggregates: false });
  assert.equal(
    applyPlainPlan(flat.source, flat.plan),
    '    Rect r = { .size   = { 0 }, .origin = { 0 }, .depth  = 0, };'
  );

  const threshold = requirePlan(index, '    Tri t|;', { multilineThreshold: 3 });
  assert.equal(threshold.plan.multiline, true);
  const below = requirePlan(index, '    Tri t|;', { multilineThreshold: 4 });
  assert.equal(below.plan.multiline, false);

  const custom = requirePlan(index, '    Large value|;', {
    integerDefault: '1',
    floatingDefault: '2.5f',
    pointerDefault: 'nullptr',
    indentUnit: '  ',
  });
  assert.equal(
    applyPlainPlan(custom.source, custom.plan),
    '    Large value = {\n      .alpha   = 1,\n      .beta    = 1,\n      .gamma   = 1,\n      .delta   = 2.5f,\n      .epsilon = nullptr,\n    };'
  );
});

test('returns no completion for pointers, arrays, functions, parameters, struct members, expressions, or partial initializers', () => {
  const negatives = [
    '    Point *p|;',
    '    Point *p = |;',
    '    PointPtr p|;',
    '    PointPtr p = |;',
    '    Point arr[2]|;',
    '    Point arr[2] = |;',
    '    void f(Point p|);',
    '    Point p(|);',
    '    Point p = 1|;',
    '    Point p == |;',
    '    Number n|;',
    '    Number n = |;',
    '    Status s|;',
    '    int x = |;',
    '    Unknown u|;',
    '    Unknown u = |;',
    '    typedef Point Alias|;',
    '    p = |;',
    '    obj.field = |;',
    '    call(p = |);',
    '    if (p == |) {}',
    '    Point p = { .x = 1, | };',
    '    Point p = { .x = | };',
    '    Point p = { .x = 1, .y = 2 }|;',
    '    return p|;',
    '    for (Point p = |; ; ) {}',
    '    for (Point p|; ; ) {}',
  ];
  for (const input of negatives) {
    const result = planAt(index, input);
    assert.equal(result.plan, undefined, `expected no completion for ${JSON.stringify(input)}`);
  }
});

test('ignores comments, strings, preprocessor directives, aggregate bodies, and duplicate declarations', () => {
  const source = index;
  const cases = [
    '    // Point p|\n',
    '    /* Point p| */\n',
    '    const char *s = "Point p|";\n',
    '    char c = \'|\';\n',
    '#define DECL Point p|\n    int x;\n',
    'struct Holder {\n    Point p|\n};\n',
    'struct Holder2 {\n    Point p = |;\n};\n',
    'typedef struct {\n    Point p|\n} Wrapper;\n',
    '    Point p.x|;\n',
    '    Point p->x|;\n',
  ];
  for (const input of cases) {
    const result = planAt(source, input);
    assert.equal(result.plan, undefined, `expected no completion for ${JSON.stringify(input)}`);
  }
});

test('works with CRLF documents and declarations split over lines', () => {
  const crlf = requirePlan(index, '    Point p|\r\n}');
  assert.equal(applyPlainPlan(crlf.source, crlf.plan), '    Point p = { .x = 0, .y = 0, };\r\n}');

  const split = requirePlan(index, '    Point\r\n        p = |;');
  assert.equal(applyPlainPlan(split.source, split.plan), '    Point\r\n        p = { .x = 0, .y = 0, };');
});

test('uses a freshly updated in-memory definition without rescanning disk', () => {
  const { makeIndex } = require('./helpers') as typeof import('./helpers');
  const dynamic = makeIndex({ 'include/new.h': 'typedef struct { int old_name; } Fresh;' });
  const before = requirePlan(dynamic, '    Fresh f|;', {}, 'file:///project/main.c');
  assert.equal(applyPlainPlan(before.source, before.plan), '    Fresh f = { .old_name = 0, };');
  dynamic.updateFile('file:///project/include/new.h', 'typedef struct { int renamed_one; double renamed_two; } Fresh;');
  const after = requirePlan(dynamic, '    Fresh f|;', {}, 'file:///project/main.c');
  assert.equal(applyPlainPlan(after.source, after.plan), '    Fresh f = { .renamed_one = 0, .renamed_two = NAN, };');
});
