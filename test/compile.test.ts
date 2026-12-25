import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { applyPlainPlan, applySnippetDefaults, CompletionOptions } from '../src/completion';
import { makeIndex, planAt } from './helpers';

const EXTERNAL_HEADER = `
#ifndef STRUCTFILL_EXTERNAL_H
#define STRUCTFILL_EXTERNAL_H
typedef struct { int from_other_header; } ExternalType;
#endif
`;

const TYPES_HEADER = `
#ifndef STRUCTFILL_TYPES_H
#define STRUCTFILL_TYPES_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <math.h>
#include <stdio.h>
#include "external.h"

typedef enum { TASK_IDLE, TASK_RUNNING } TaskState;
typedef struct Point { int x; int y; } Point;
typedef Point Coord;
typedef Point *PointPtr;
typedef int (*Reducer)(int accum, int value);
typedef void (*Callback)(int code, void *context);
typedef struct Opaque Opaque;
typedef Opaque *OpaqueHandle;

typedef struct Size { int width; int height; } Size;
typedef struct Rect { Size size; Point origin; int depth; } Rect;

typedef struct Basics {
    bool ready;
    char grade;
    unsigned char ubyte;
    short small;
    unsigned int count;
    long long big;
    float ratio;
    double weight;
    long double precise;
    int *ptr;
    const char *name;
    Point *point_ptr;
    int (*callback)(int, int);
    Callback callback_alias;
    int values[4];
    double samples[2];
    int *pointers[2];
    Point points[2];
    Coord coords[2];
    TaskState state;
    size_t length;
    uint64_t mask;
    wchar_t wname[4];
    uint32_t bytes[4];
    Reducer reducer;
} Basics;

typedef union Value { int i; float f; char bytes[4]; } Value;
typedef struct Variant { int kind; Value value; } Variant;

typedef struct {
    int tag;
    union { int i; float f; };
    struct { short x; short y; };
} Msg;

typedef struct IntArray {
    int count;
    int items[];
} IntArray;

typedef struct Node {
    struct Node *next;
    int value;
} Node;

typedef struct NamedBox NamedBox;
struct NamedBox { Point corner; };

typedef int Int4[4];
typedef Point PointPair[2];
typedef struct Collections {
    Int4 ids;
    PointPair points;
    Basics nested_basics;
} Collections;

typedef struct Record {
    unsigned int version : 3;
    unsigned int : 5;
    unsigned char payload[8];
    const char *tag;
} Record;

typedef struct Compound {
    ExternalType external;
    Rect rect;
    Value choice;
    int (*handler)(int, void *);
} Compound;

typedef struct RawPointers {
    FILE *stream;
    OpaqueHandle handle;
    Opaque *raw;
    PointPtr typed;
    void (*free_cb)(void *);
} RawPointers;

#endif
`;

const index = makeIndex({
  'include/external.h': EXTERNAL_HEADER,
  'include/types.h': TYPES_HEADER,
});

const DECLARATIONS: Array<{ line: string; options?: Partial<CompletionOptions> }> = [
  { line: '    Point p|;' },
  { line: '    struct Point tagged|;' },
  { line: '    Coord coord|;' },
  { line: '    Rect rect|;' },
  { line: '    Basics basics|;' },
  { line: '    Value value|;' },
  { line: '    Variant variant|;' },
  { line: '    Msg msg|;' },
  { line: '    IntArray ints|;' },
  { line: '    Node node|;' },
  { line: '    NamedBox box|;' },
  { line: '    Collections collections|;' },
  { line: '    Record record|;' },
  { line: '    Compound compound|;' },
  { line: '    RawPointers raw|;' },
  { line: '    LargeValue large|;' },
  { line: '    Rect flat = |;', options: { expandNestedAggregates: false } },
  { line: '    Rect opened = {|};', options: { layout: 'multiline' } },
  { line: '    Point assigned = |', options: { snippetPlaceholders: false } },
];

const EXTRA_AGGREGATE = 'typedef struct LargeValue { int alpha; int beta; int gamma; double delta; int *epsilon; } LargeValue;';
// The raw header above is compiled as-is; the parser index is given one extra
// aggregate appended to a separate document to keep the fixture readable.
const indexWithLarge = makeIndex({
  'include/external.h': EXTERNAL_HEADER,
  'include/types.h': TYPES_HEADER,
  'include/large.h': EXTRA_AGGREGATE,
});

function generate(mode: 'plain' | 'snippet'): string {
  const lines: string[] = [];
  const functionName = `exercise_${mode}`;
  for (const decl of DECLARATIONS) {
    const { source, plan } = planAt(indexWithLarge, decl.line, decl.options ?? {});
    assert.ok(plan, `expected plan for ${decl.line}`);
    const result = mode === 'plain' ? applyPlainPlan(source, plan) : applySnippetDefaults(source, plan);
    assert.ok(!result.includes('$'), `no snippet syntax may remain in ${decl.line}`);
    lines.push(result);
  }
  return [
    '#include "types.h"',
    'typedef struct LargeValue { int alpha; int beta; int gamma; double delta; int *epsilon; } LargeValue;',
    '',
    `void exercise_${mode}(void) {`,
    ...lines,
    '    (void)p; (void)tagged; (void)coord; (void)rect; (void)basics; (void)value;',
    '    (void)variant; (void)msg; (void)ints; (void)node; (void)box; (void)collections;',
    '    (void)record; (void)compound; (void)raw; (void)large; (void)flat;',
    '    (void)opened; (void)assigned;',
    '}',
    '',
    'int main(void) {',
    `    ${functionName}();`,
    '    return 0;',
    '}',
    '',
  ].join('\n');
}

test('generated initializers with defaults kept from snippets are valid ISO C11 and warning-free', (t) => {
  const probe = spawnSync('clang', ['--version'], { encoding: 'utf8' });
  if (probe.error) {
    t.skip('clang is not available in this environment');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'structfill-compile-'));
  try {
    fs.writeFileSync(path.join(dir, 'external.h'), EXTERNAL_HEADER);
    fs.writeFileSync(path.join(dir, 'types.h'), TYPES_HEADER);
    const plain = generate('plain');
    const snippet = generate('snippet');
    assert.match(plain, /\.ratio\s+= NAN,/, 'float members default to NAN');
    assert.match(plain, /\.precise\s+= NAN,/, 'long double members default to NAN');
    assert.match(plain, /\.samples\s+= \{ NAN \},/, 'floating array first elements default to NAN');
    assert.ok(!plain.includes('0.0'), 'no floating default silently falls back to zero');
    const basicsFloatColumns = plain
      .split('\n')
      .filter((line) => /^\s+\.(ratio|weight|precise|samples)\s+=/.test(line))
      .map((line) => line.indexOf('='));
    assert.equal(basicsFloatColumns.length, 4);
    assert.deepEqual(basicsFloatColumns, [24, 24, 24, 24], 'floating and non-floating siblings share the aligned column');
    assert.ok(plain.includes('.size   = { .width  = 0, .height = 0, },'), 'nested groups are aligned and comma-terminated');
    assert.match(plain, /\n\s+\.depth  = 0,\n\s+\};/, 'the last top-level member also has a trailing comma');
    assert.equal(
      plain,
      snippet.replaceAll('exercise_snippet', 'exercise_plain'),
      'snippet defaults keep the same concrete program'
    );
    fs.writeFileSync(path.join(dir, 'main.c'), plain);
    const compile = spawnSync(
      'clang',
      ['-std=c11', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-fsyntax-only', '-I', dir, path.join(dir, 'main.c')],
      { encoding: 'utf8' }
    );
    assert.equal(compile.status, 0, `clang rejected generated C:\n${compile.stderr}\n--- generated source ---\n${plain}`);
    // Also prove the generated file links into a runnable program.
    const binary = path.join(dir, 'check');
    const build = spawnSync('clang', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-I', dir, path.join(dir, 'main.c'), '-o', binary], {
      encoding: 'utf8',
    });
    assert.equal(build.status, 0, build.stderr);
    const run = spawnSync(binary, [], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
