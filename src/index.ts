import {
  AggregateDef,
  AliasDef,
  BaseRef,
  BuiltinCategory,
  ParsedFile,
  ResolvedType,
  TypeShape,
} from './model';
import { parseCFile } from './parser';

/**
 * Arithmetic typedefs that usually come from system headers outside the
 * workspace. Recognizing them lets a member such as `size_t length` default to
 * `0` rather than the fallback `{ 0 }`, keeping generated C quiet under
 * -Wbraced-scalar-init. A project typedef with the same name always wins.
 */
const STANDARD_ARITHMETIC_TYPEDEFS = new Set([
  'size_t',
  'ssize_t',
  'rsize_t',
  'ptrdiff_t',
  'intptr_t',
  'uintptr_t',
  'intmax_t',
  'uintmax_t',
  'int8_t',
  'uint8_t',
  'int16_t',
  'uint16_t',
  'int32_t',
  'uint32_t',
  'int64_t',
  'uint64_t',
  'int_least8_t',
  'uint_least8_t',
  'int_least16_t',
  'uint_least16_t',
  'int_least32_t',
  'uint_least32_t',
  'int_least64_t',
  'uint_least64_t',
  'int_fast8_t',
  'uint_fast8_t',
  'int_fast16_t',
  'uint_fast16_t',
  'int_fast32_t',
  'uint_fast32_t',
  'int_fast64_t',
  'uint_fast64_t',
  'wchar_t',
  'wint_t',
  'char16_t',
  'char32_t',
  'char8_t',
  'time_t',
  'clock_t',
  'sig_atomic_t',
  'off_t',
  'off64_t',
  'pid_t',
  'uid_t',
  'gid_t',
  'mode_t',
  'dev_t',
  'ino_t',
  'ino64_t',
  'nlink_t',
  'blksize_t',
  'blkcnt_t',
  'blkcnt64_t',
  'suseconds_t',
  'useconds_t',
  'rlim_t',
  'rlim64_t',
  'id_t',
  'key_t',
  'u_char',
  'u_short',
  'u_int',
  'u_long',
  'u_quad_t',
  'quad_t',
  'fsblkcnt_t',
  'fsfilcnt_t',
]);

function standardTypedefCategory(name: string): BuiltinCategory | undefined {
  return STANDARD_ARITHMETIC_TYPEDEFS.has(name) ? 'integer' : undefined;
}

interface IndexedFile {
  uri: string;
  parsed: ParsedFile;
  textLength: number;
}

/**
 * In-memory project symbol index. It has no VS Code dependency, which keeps
 * resolution deterministic and unit-testable; extension.ts feeds it open
 * documents and workspace files.
 */
export class ProjectIndex {
  private readonly files = new Map<string, IndexedFile>();
  private readonly tags = new Map<string, AggregateDef[]>();
  private readonly aliases = new Map<string, AliasDef[]>();
  private mapsDirty = true;

  updateFile(uri: string, text: string): void {
    const parsed = parseCFile(uri, text);
    this.files.set(uri, { uri, parsed, textLength: text.length });
    this.mapsDirty = true;
  }

  removeFile(uri: string): void {
    if (this.files.delete(uri)) {
      this.mapsDirty = true;
    }
  }

  clear(): void {
    this.files.clear();
    this.tags.clear();
    this.aliases.clear();
    this.mapsDirty = false;
  }

  get fileCount(): number {
    return this.files.size;
  }

  get parsedFiles(): ParsedFile[] {
    return Array.from(this.files.values(), (entry) => entry.parsed);
  }

  getFile(uri: string): ParsedFile | undefined {
    return this.files.get(uri)?.parsed;
  }

  private rebuildMaps(): void {
    if (!this.mapsDirty) {
      return;
    }
    this.tags.clear();
    this.aliases.clear();
    for (const { parsed } of this.files.values()) {
      for (const def of parsed.aggregates) {
        if (!def.tag) {
          continue;
        }
        const list = this.tags.get(def.tag);
        if (list) {
          list.push(def);
        } else {
          this.tags.set(def.tag, [def]);
        }
      }
      for (const alias of parsed.aliases) {
        const list = this.aliases.get(alias.name);
        if (list) {
          list.push(alias);
        } else {
          this.aliases.set(alias.name, [alias]);
        }
      }
    }
    this.mapsDirty = false;
  }

  /** Prefer a definition in the current file, then nearby files. */
  private pickCandidate<T extends { fileUri: string }>(candidates: T[], contextUri: string, pickLastWithinFile: boolean): T | undefined {
    if (candidates.length === 0) {
      return undefined;
    }
    const sameFile = candidates.filter((c) => c.fileUri === contextUri);
    if (sameFile.length > 0) {
      return pickLastWithinFile ? sameFile[sameFile.length - 1] : sameFile[0];
    }
    const contextDir = directoryOf(contextUri);
    const sameDir = candidates.filter((c) => directoryOf(c.fileUri) === contextDir);
    if (sameDir.length > 0) {
      return pickLastWithinFile ? sameDir[sameDir.length - 1] : sameDir[0];
    }
    return pickLastWithinFile ? candidates[candidates.length - 1] : candidates[0];
  }

  resolveTag(tag: string, contextUri: string): AggregateDef | undefined {
    this.rebuildMaps();
    return this.pickCandidate(this.tags.get(tag) ?? [], contextUri, false);
  }

  resolveAlias(name: string, contextUri: string): AliasDef | undefined {
    this.rebuildMaps();
    return this.pickCandidate(this.aliases.get(name) ?? [], contextUri, true);
  }

  getAggregate(fileUri: string, localId: string): AggregateDef | undefined {
    return this.files.get(fileUri)?.parsed.aggregates.find((a) => a.localId === localId);
  }

  /**
   * Follow declarator levels, typedef chains, and tag/anonymous references
   * until a concrete aggregate or builtin type is reached.
   */
  resolveType(type: TypeShape, contextUri: string): ResolvedType {
    let pointer = type.pointer;
    let array = type.array;
    let base: BaseRef = type.base;
    let uri = contextUri;
    const seen = new Set<string>();

    for (let hops = 0; hops < 32; hops++) {
      if (base.kind !== 'named') {
        break;
      }
      const alias = this.resolveAlias(base.name, uri);
      if (!alias) {
        const standard = standardTypedefCategory(base.name);
        if (standard) {
          return {
            category: standard,
            pointer,
            array,
            spelling: `${base.name}${pointer ? ' *' : ''}${array ? '[]' : ''}`,
          };
        }
        return {
          category: 'unknown',
          pointer,
          array,
          spelling: `${base.name}${pointer ? ' *' : ''}${array ? '[]' : ''}`,
        };
      }
      const key = `${alias.fileUri}#${alias.name}`;
      if (seen.has(key)) {
        return { category: 'unknown', pointer, array, spelling: alias.name };
      }
      seen.add(key);
      pointer = pointer || alias.type.pointer;
      array = array || alias.type.array;
      base = alias.type.base;
      uri = alias.fileUri;
    }

    if (base.kind === 'aggregate') {
      const aggregate = base.localId
        ? this.getAggregate(uri, base.localId)
        : base.tag
          ? this.resolveTag(base.tag, uri)
          : undefined;
      if (aggregate) {
        return {
          category: 'aggregate',
          pointer,
          array,
          aggregateKind: aggregate.kind,
          aggregate,
          spelling: `${aggregate.kind}${aggregate.tag ? ' ' + aggregate.tag : ''}${pointer ? ' *' : ''}${array ? '[]' : ''}`,
        };
      }
      return {
        category: 'unknown',
        pointer,
        array,
        aggregateKind: base.aggregateKind,
        spelling: `${base.aggregateKind}${base.tag ? ' ' + base.tag : ''}${pointer ? ' *' : ''}`,
      };
    }
    if (base.kind === 'enum') {
      return {
        category: 'enum',
        pointer,
        array,
        spelling: `enum${base.tag ? ' ' + base.tag : ''}${pointer ? ' *' : ''}`,
      };
    }
    if (base.kind === 'builtin') {
      return {
        category: base.category,
        pointer,
        array,
        spelling: `${base.spelling}${pointer ? ' *' : ''}${array ? '[]' : ''}`,
      };
    }
    return {
      category: 'unknown',
      pointer,
      array,
      spelling: pointer ? 'void *' : 'unknown',
    };
  }

  /** True when offset is inside the braces of any indexed struct/union body. */
  isInsideAggregateBody(uri: string, offset: number): boolean {
    const parsed = this.files.get(uri)?.parsed;
    if (!parsed) {
      return false;
    }
    return parsed.aggregates.some((a) => offset > a.bodyStart && offset < a.bodyEnd);
  }
}

function directoryOf(uri: string): string {
  const cleaned = uri.replace(/\\/g, '/');
  const slash = cleaned.lastIndexOf('/');
  return slash === -1 ? '' : cleaned.slice(0, slash);
}
