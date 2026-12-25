import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { ProjectIndex } from '../src/index';
import { makeIndex } from './helpers';

const HEADER = 'file:///project/include/app.h';
const OTHER_HEADER = 'file:///project/include/other.h';
const MAIN = 'file:///project/src/main.c';

const appHeader = `
typedef struct { int x, y; } Point;
typedef Point Coord;
typedef Point *CoordPtr;
typedef Point CoordPair[2];
typedef int Score;
typedef struct Node Node;
struct Node { Node *next; int value; };
typedef struct Node *NodeRef;
typedef enum { IDLE, BUSY } Status;
struct Job { Status status; NodeRef queued; Score score; };
`;

test('resolves typedef chains, anonymous typedefs, aliases, pointers, arrays, and self references across files', () => {
  const index = makeIndex({
    'include/app.h': appHeader,
    'src/main.c': `
      #include "../include/app.h"
      static struct Point global_point;
      void run(void) {
          Coord c;
          Point local;
          struct Node node;
      }
    `,
  });

  const coord = index.resolveType(
    { base: { kind: 'named', name: 'Coord' }, pointer: false, array: false },
    MAIN
  );
  assert.equal(coord.category, 'aggregate');
  assert.equal(coord.aggregate?.tag, undefined);
  assert.deepEqual(coord.aggregate?.members.map((m) => m.name), ['x', 'y']);

  const point = index.resolveType(
    { base: { kind: 'named', name: 'Point' }, pointer: false, array: false },
    MAIN
  );
  assert.equal(point.category, 'aggregate');
  assert.equal(point.pointer, false);
  assert.equal(point.array, false);

  const ptr = index.resolveType(
    { base: { kind: 'named', name: 'CoordPtr' }, pointer: false, array: false },
    MAIN
  );
  assert.equal(ptr.category, 'aggregate');
  assert.equal(ptr.pointer, true);
  assert.equal(ptr.array, false);

  const ptrTwice = index.resolveType(
    { base: { kind: 'named', name: 'CoordPtr' }, pointer: true, array: false },
    MAIN
  );
  assert.equal(ptrTwice.pointer, true);

  const pair = index.resolveType(
    { base: { kind: 'named', name: 'CoordPair' }, pointer: false, array: false },
    MAIN
  );
  assert.equal(pair.category, 'aggregate');
  assert.equal(pair.array, true);
  assert.equal(pair.pointer, false);

  const node = index.resolveType(
    { base: { kind: 'named', name: 'Node' }, pointer: false, array: false },
    MAIN
  );
  assert.equal(node.category, 'aggregate');
  assert.equal(node.pointer, false);
  const tag = index.resolveType(
    { base: { kind: 'aggregate', aggregateKind: 'struct', tag: 'Node' }, pointer: false, array: false },
    MAIN
  );
  assert.equal(tag.category, 'aggregate');
  assert.equal(tag.aggregate, node.aggregate);
  const incompleteTag = index.resolveType(
    { base: { kind: 'aggregate', aggregateKind: 'struct', tag: 'Point' }, pointer: false, array: false },
    MAIN
  );
  assert.equal(incompleteTag.category, 'unknown', 'the alias Point names an anonymous struct, not struct Point');
  const nextMember = node.aggregate?.members.find((m) => m.name === 'next');
  assert.ok(nextMember);
  const next = index.resolveType(nextMember.type, node.aggregate!.fileUri);
  assert.equal(next.category, 'aggregate');
  assert.equal(next.pointer, true);
  assert.equal(next.aggregate?.tag, 'Node');

  const nodeRef = index.resolveType(
    { base: { kind: 'named', name: 'NodeRef' }, pointer: false, array: false },
    MAIN
  );
  assert.equal(nodeRef.category, 'aggregate');
  assert.equal(nodeRef.pointer, true);
  assert.equal(nodeRef.aggregate?.tag, 'Node');

  const score = index.resolveType(
    { base: { kind: 'named', name: 'Score' }, pointer: false, array: false },
    MAIN
  );
  assert.equal(score.category, 'integer');
  assert.equal(score.aggregate, undefined);

  const status = index.resolveType(
    { base: { kind: 'named', name: 'Status' }, pointer: false, array: false },
    MAIN
  );
  assert.equal(status.category, 'enum');
  assert.equal(status.aggregate, undefined);

  const unknown = index.resolveType(
    { base: { kind: 'named', name: 'FromMissingHeader' }, pointer: false, array: false },
    MAIN
  );
  assert.equal(unknown.category, 'unknown');
  assert.equal(unknown.aggregate, undefined);
});

test('prefers the current file definition when tags are duplicated across headers', () => {
  const index = makeIndex({
    'include/other.h': 'struct Config { int from_other; };',
    'include/current.h': 'struct Config { int from_current; };',
    'src/main.c': 'struct Config { int from_main; };',
  });
  const mainDef = index.resolveTag('Config', MAIN);
  assert.equal(mainDef?.fileUri, MAIN);
  assert.equal(mainDef?.members[0]?.name, 'from_main');
  const otherRef = index.resolveTag('Config', 'file:///project/include/other.h');
  assert.equal(otherRef?.fileUri, 'file:///project/include/other.h');
});

test('resolves a forward typedef once the tagged definition appears in another file', () => {
  const index = makeIndex({
    'include/forward.h': 'typedef struct Later Later;\ntypedef Later LaterAlias;',
    'include/later.h': 'struct Later { int answer; };',
  });
  const resolved = index.resolveType(
    { base: { kind: 'named', name: 'LaterAlias' }, pointer: false, array: false },
    'file:///project/src/main.c'
  );
  assert.equal(resolved.category, 'aggregate');
  assert.equal(resolved.aggregate?.tag, 'Later');
  assert.equal(resolved.aggregate?.members[0]?.name, 'answer');
});

test('updates and removes symbols when buffers change', () => {
  const index = new ProjectIndex();
  const uri = 'file:///project/include/dynamic.h';
  index.updateFile(uri, 'typedef struct { int old_a; } Dynamic;');
  const shape = { base: { kind: 'named' as const, name: 'Dynamic' }, pointer: false, array: false };
  assert.equal(index.resolveType(shape, MAIN).category, 'aggregate');
  assert.deepEqual(index.resolveType(shape, MAIN).aggregate?.members.map((m) => m.name), ['old_a']);

  index.updateFile(uri, 'typedef struct { int new_a; int new_b; } Dynamic;');
  assert.deepEqual(index.resolveType(shape, MAIN).aggregate?.members.map((m) => m.name), ['new_a', 'new_b']);
  assert.equal(index.fileCount, 1);

  index.removeFile(uri);
  assert.equal(index.fileCount, 0);
  assert.equal(index.resolveType(shape, MAIN).category, 'unknown');
});

test('recognizes whether an offset is inside an aggregate body', () => {
  const index = makeIndex({
    'include/app.h': appHeader,
    'src/main.c': 'struct Local { int a; };\nvoid f(void) { struct Local x; }\n',
  });
  const local = index.resolveTag('Local', MAIN)!;
  assert.equal(index.isInsideAggregateBody(MAIN, local.bodyStart), false);
  assert.equal(index.isInsideAggregateBody(MAIN, local.bodyStart + 2), true);
  assert.equal(index.isInsideAggregateBody(MAIN, local.bodyEnd), false);
  assert.equal(index.isInsideAggregateBody(MAIN, local.bodyEnd + 10), false);
  assert.equal(index.isInsideAggregateBody(OTHER_HEADER, local.bodyStart + 2), false);
});

test('survives cyclic typedef aliases without hanging', () => {
  const index = makeIndex({
    'include/cycle.h': 'typedef A B;\ntypedef B A;',
  });
  const resolved = index.resolveType(
    { base: { kind: 'named', name: 'A' }, pointer: false, array: false },
    'file:///project/include/cycle.h'
  );
  assert.equal(resolved.category, 'unknown');
  assert.equal(resolved.aggregate, undefined);
});
