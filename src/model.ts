export type AggregateKind = 'struct' | 'union';

export type BuiltinCategory =
  | 'integer'
  | 'floating'
  | 'char'
  | 'bool'
  | 'void'
  | 'unknown';

export interface BuiltinBase {
  kind: 'builtin';
  category: BuiltinCategory;
  /** Normalized spelling such as `unsigned long` or `double`, for docs. */
  spelling: string;
}

export interface EnumBase {
  kind: 'enum';
  tag?: string;
}

export interface AggregateBase {
  kind: 'aggregate';
  aggregateKind: AggregateKind;
  /** Tag for `struct Tag`, or absent for an inline anonymous definition. */
  tag?: string;
  /** Local identifier of an inline definition in this parsed file. */
  localId?: string;
}

export interface NamedBase {
  kind: 'named';
  name: string;
}

export interface UnknownBase {
  kind: 'unknown';
}

export type BaseRef = BuiltinBase | EnumBase | AggregateBase | NamedBase | UnknownBase;

export interface TypeShape {
  base: BaseRef;
  pointer: boolean;
  array: boolean;
  /** A direct function declarator (not a function pointer). */
  function?: boolean;
  /** A flexible array member `T name[]`. */
  flexible?: boolean;
}

export interface Member {
  /** Absent for an anonymous struct/union member (C11). */
  name?: string;
  type: TypeShape;
  bitfield?: boolean;
}

export interface AggregateDef {
  localId: string;
  kind: AggregateKind;
  tag?: string;
  members: Member[];
  fileUri: string;
  /** Offset of the opening `{` of the body. */
  bodyStart: number;
  /** Offset just after the closing `}` of the body. */
  bodyEnd: number;
}

export interface AliasDef {
  name: string;
  type: TypeShape;
  fileUri: string;
}

export interface ParsedFile {
  uri: string;
  aggregates: AggregateDef[];
  aliases: AliasDef[];
}

export type ResolvedCategory =
  | 'aggregate'
  | 'integer'
  | 'floating'
  | 'char'
  | 'bool'
  | 'void'
  | 'enum'
  | 'unknown';

export interface ResolvedType {
  category: ResolvedCategory;
  pointer: boolean;
  array: boolean;
  aggregateKind?: AggregateKind;
  aggregate?: AggregateDef;
  /** Human-readable resolved type without the member name. */
  spelling: string;
}
