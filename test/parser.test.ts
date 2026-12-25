import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { parseCFile } from '../src/parser';
import { AggregateDef, BaseRef, ParsedFile, TypeShape } from '../src/model';

function aggregateByTag(parsed: ParsedFile, tag: string): AggregateDef {
  const def = parsed.aggregates.find((a) => a.tag === tag);
  assert.ok(def, `expected aggregate tag ${tag}`);
  return def;
}

function aggregateForAlias(parsed: ParsedFile, name: string): AggregateDef {
  const alias = parsed.aliases.find((a) => a.name === name);
  assert.ok(alias, `expected alias ${name}`);
  assert.equal(alias.type.base.kind, 'aggregate');
  const localId = (alias.type.base as { localId?: string }).localId;
  const def = parsed.aggregates.find((a) => a.localId === localId);
  assert.ok(def, `expected aggregate behind alias ${name}`);
  return def;
}

function member(def: AggregateDef, name: string) {
  const found = def.members.find((m) => m.name === name);
  assert.ok(found, `expected member ${name} in ${def.tag ?? def.localId}`);
  return found;
}

function shape(type: TypeShape): TypeShape {
  return type;
}

test('ignores fake structs in comments, literals, and preprocessor directives', () => {
  const parsed = parseCFile(
    'file:///fake.h',
    [
      '#define FAKE struct MacroGhost { int ghost; }',
      '// struct LineGhost { int ghost; };',
      '/* typedef struct { int ghost; } BlockGhost; */',
      'const char *s = "struct StringGhost { int ghost; };";',
      "const char c = '{';",
      'struct Real { int x; };',
    ].join('\n')
  );
  assert.deepEqual(parsed.aggregates.map((a) => a.tag), ['Real']);
});

test('parses tagged structs, multiple declarators, and typedef forms', () => {
  const parsed = parseCFile(
    'file:///forms.h',
    `
    struct Point { int x, y; };
    typedef struct Vector { double x; float y; } Vector, *VectorPtr;
    typedef struct { char name[32]; unsigned int count; int *items; } Container;
    typedef struct { long low, high; } Pair;
    typedef struct NamedForward NamedForward;
    struct NamedForward { short id; };
    `
  );
  const point = aggregateByTag(parsed, 'Point');
  assert.deepEqual(point.members.map((m) => m.name), ['x', 'y']);
  assert.equal(member(point, 'x').type.pointer, false);
  assert.equal(member(point, 'y').type.array, false);

  const vector = aggregateByTag(parsed, 'Vector');
  assert.deepEqual(vector.members.map((m) => m.name), ['x', 'y']);
  assert.equal(shape(member(vector, 'x').type).base.kind, 'builtin');
  assert.equal((member(vector, 'x').type.base as { category: string }).category, 'floating');

  const aliases = new Map(parsed.aliases.map((a) => [a.name, a.type]));
  assert.equal(aliases.get('Vector')?.pointer, false);
  assert.equal((aliases.get('Vector')?.base as BaseRef).kind, 'aggregate');
  assert.equal(aliases.get('VectorPtr')?.pointer, true);
  assert.equal((aliases.get('VectorPtr')?.base as BaseRef).kind, 'aggregate');

  const container = parsed.aggregates.find((a) => a.tag === undefined && a.members.some((m) => m.name === 'name'));
  assert.ok(container);
  assert.equal(member(container, 'name').type.array, true);
  assert.equal(member(container, 'items').type.pointer, true);
  assert.equal(aliases.get('Container')?.base.kind, 'aggregate');
  assert.ok((aliases.get('Container')?.base as { localId?: string }).localId);

  const pair = aggregateForAlias(parsed, 'Pair');
  assert.deepEqual(pair.members.map((m) => m.name), ['low', 'high']);
  const forward = aggregateByTag(parsed, 'NamedForward');
  assert.deepEqual(forward.members.map((m) => m.name), ['id']);

  for (const def of parsed.aggregates) {
    assert.equal(typeof def.bodyStart, 'number');
    assert.ok(def.bodyEnd > def.bodyStart);
    assert.equal(def.fileUri, 'file:///forms.h');
  }
});

test('handles nested named and anonymous aggregates', () => {
  const parsed = parseCFile(
    'file:///nested.h',
    `
    struct Outer {
        struct Inner { short a; } inner;
        union { int i; float f; } data;
        struct { int w, h; };
        int tail;
    };
    `
  );
  const outer = aggregateByTag(parsed, 'Outer');
  const inner = aggregateByTag(parsed, 'Inner');
  assert.equal(inner.kind, 'struct');
  const anonymousUnion = parsed.aggregates.find((a) => a.kind === 'union');
  assert.ok(anonymousUnion);
  const anonymousStruct = parsed.aggregates.find(
    (a) => a.kind === 'struct' && a.members.length === 2 && a.members.every((m) => m.type.base.kind === 'builtin')
  );
  assert.ok(anonymousStruct);

  assert.deepEqual(outer.members.map((m) => m.name), ['inner', 'data', undefined, 'tail']);
  const innerType = member(outer, 'inner').type.base;
  assert.equal(innerType.kind, 'aggregate');
  assert.equal((innerType as { localId?: string }).localId, inner.localId);
  const dataType = member(outer, 'data').type.base;
  assert.equal((dataType as { localId?: string }).localId, anonymousUnion.localId);
  assert.equal(outer.members[2]!.name, undefined);
  assert.equal((outer.members[2]!.type.base as { localId?: string }).localId, anonymousStruct.localId);
  assert.equal(outer.members[2]!.type.pointer, false);
});

test('parses function pointers, function-pointer arrays, and pointer-to-array distinctly', () => {
  const parsed = parseCFile(
    'file:///callbacks.h',
    `
    typedef void (*Callback)(int code, void *ctx);
    typedef struct {
        void (*on_event)(int, void *);
        Callback callback;
        int (*handlers[3])(void);
        int (*matrix_ptr)[4];
        int simple_array[6][2];
        int direct_function(int);
    } Handlers;
    `
  );
  const def = aggregateForAlias(parsed, 'Handlers');
  const onEvent = member(def, 'on_event').type;
  assert.equal(onEvent.pointer, true);
  assert.equal(onEvent.array, false);
  assert.equal(member(def, 'callback').type.pointer, false, 'alias carries the pointer level');
  const handlers = member(def, 'handlers').type;
  assert.equal(handlers.pointer, true);
  assert.equal(handlers.array, true);
  assert.equal(handlers.flexible, undefined);
  const matrixPtr = member(def, 'matrix_ptr').type;
  assert.equal(matrixPtr.pointer, true);
  assert.equal(matrixPtr.array, false, 'pointer-to-array must default to NULL, not an array');
  const simple = member(def, 'simple_array').type;
  assert.equal(simple.pointer, false);
  assert.equal(simple.array, true);
  assert.equal(simple.flexible, undefined);
  assert.equal(member(def, 'direct_function').type.function, true);

  const callback = parsed.aliases.find((a) => a.name === 'Callback');
  assert.ok(callback);
  assert.equal(callback.type.pointer, true);
  assert.equal(callback.type.array, false);
  assert.equal(callback.type.function, undefined);
});

test('parses bitfields, unnamed bitfields, arrays, flexible array members, and attributes', () => {
  const parsed = parseCFile(
    'file:///layout.h',
    `
    typedef struct __attribute__((packed)) Record {
        unsigned int version : 3;
        unsigned : 5;
        int : 0;
        const char *name __attribute__((nonstring));
        _Alignas(8) unsigned long id;
        unsigned char payload[16];
        int values[];
        double grid[2][3];
    } Record [[gnu::aligned(8)]];
    `
  );
  const def = aggregateByTag(parsed, 'Record');
  assert.deepEqual(def.members.map((m) => m.name), ['version', 'name', 'id', 'payload', 'values', 'grid']);
  assert.equal(member(def, 'version').bitfield, true);
  assert.equal(member(def, 'version').type.pointer, false);
  assert.equal(member(def, 'name').type.pointer, true);
  assert.equal(member(def, 'id').type.array, false);
  assert.equal(member(def, 'payload').type.array, true);
  assert.equal(member(def, 'payload').type.flexible, undefined);
  assert.equal(member(def, 'values').type.array, true);
  assert.equal(member(def, 'values').type.flexible, true);
  assert.equal(member(def, 'grid').type.array, true);
  assert.equal(member(def, 'grid').type.flexible, undefined);
});

test('distinguishes pointer typedefs, array typedefs, enum typedefs, and alias chains', () => {
  const parsed = parseCFile(
    'file:///aliases.h',
    `
    typedef struct { int x, y; } Point;
    typedef Point Coord;
    typedef Point *CoordPtr;
    typedef Point CoordPair[2];
    typedef unsigned long Size;
    typedef enum { IDLE, BUSY } Status;
    struct Job { Status status; Size bytes; };
    `
  );
  const aliases = new Map(parsed.aliases.map((a) => [a.name, a]));
  assert.equal(aliases.get('Coord')?.type.pointer, false);
  assert.equal(aliases.get('CoordPtr')?.type.pointer, true);
  assert.equal(aliases.get('CoordPair')?.type.array, true);
  assert.equal(aliases.get('CoordPair')?.type.pointer, false);
  assert.equal(aliases.get('Size')?.type.base.kind, 'builtin');
  assert.equal(aliases.get('Status')?.type.base.kind, 'enum');
  const job = aggregateByTag(parsed, 'Job');
  assert.equal(member(job, 'status').type.base.kind, 'named');
  assert.equal(member(job, 'bytes').type.base.kind, 'named');
});

test('supports Unicode identifiers and typedef names', () => {
  const parsed = parseCFile(
    'file:///unicode.h',
    `
    typedef struct {
        int 宽度;
        double 高度;
        char 标签[16];
    } 矩形;
    `
  );
  const rect = parsed.aggregates.find((a) => a.tag === undefined);
  assert.ok(rect);
  assert.deepEqual(rect.members.map((m) => m.name), ['宽度', '高度', '标签']);
  assert.ok(parsed.aliases.some((a) => a.name === '矩形'));
});

test('keeps parsing after malformed declarations and unmatched braces', () => {
  const parsed = parseCFile(
    'file:///broken.h',
    `
    struct Broken { int x;
    struct Fine { int y; };
    typedef struct { int okay; } Good;
    `
  );
  assert.ok(parsed.aggregates.some((a) => a.tag === 'Fine'));
  assert.ok(!parsed.aggregates.some((a) => a.tag === 'Broken'));
  assert.ok(parsed.aliases.some((a) => a.name === 'Good'));
  assert.ok(parsed.aggregates.some((a) => a.members.some((m) => m.name === 'okay')));
});
