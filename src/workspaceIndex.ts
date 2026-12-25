import * as vscode from 'vscode';
import { ProjectIndex } from './index';

/** C/C++ sources and headers scanned for aggregate definitions. */
export const SOURCE_GLOB = '**/*.{c,h,inc,cc,cpp,cxx,hpp,hh,hxx}';

const SOURCE_EXTENSION = /\.(c|h|inc|cc|cpp|cxx|hpp|hh|hxx)$/i;
const DEFAULT_EXCLUDE = ['**/node_modules/**', '**/.git/**', '**/build/**', '**/dist/**', '**/out/**'];

function isSupportedDocument(document: vscode.TextDocument): boolean {
  if (document.uri.scheme === 'untitled') {
    return document.languageId === 'c' || document.languageId === 'cpp';
  }
  if (document.uri.scheme !== 'file') {
    return false;
  }
  return (
    document.languageId === 'c' ||
    document.languageId === 'cpp' ||
    SOURCE_EXTENSION.test(document.uri.path)
  );
}

/**
 * Keeps a ProjectIndex in sync with workspace files, the file watcher, and the
 * live buffers of open editors (including unsaved edits in headers).
 */
export class WorkspaceIndexer implements vscode.Disposable {
  readonly index = new ProjectIndex();
  private ready: Promise<void>;
  private readonly disposables: vscode.Disposable[] = [];
  private generation = 0;
  private disposed = false;

  constructor() {
    const watcher = vscode.workspace.createFileSystemWatcher(SOURCE_GLOB);
    this.disposables.push(
      watcher,
      watcher.onDidCreate((uri) => void this.reloadFromDisk(uri)),
      watcher.onDidChange((uri) => void this.reloadFromDisk(uri)),
      watcher.onDidDelete((uri) => {
        this.index.removeFile(uri.toString());
      }),
      vscode.workspace.onDidOpenTextDocument((document) => {
        if (isSupportedDocument(document)) {
          this.updateDocument(document);
        }
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.contentChanges.length > 0 && isSupportedDocument(event.document)) {
          this.updateDocument(event.document);
        }
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        if (!isSupportedDocument(document)) {
          return;
        }
        if (document.uri.scheme === 'file') {
          void this.reloadFromDisk(document.uri);
        } else {
          this.index.removeFile(document.uri.toString());
        }
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (
          event.affectsConfiguration('structFill.exclude') ||
          event.affectsConfiguration('structFill.maxFileSizeKB')
        ) {
          this.ready = this.refreshAll();
        }
      })
    );
    this.ready = this.refreshAll();
  }

  async ensureReady(): Promise<void> {
    await this.ready;
  }

  /** Synchronously overlay the latest in-memory buffer of an open document. */
  updateDocument(document: vscode.TextDocument): void {
    if (!this.disposed && isSupportedDocument(document)) {
      this.index.updateFile(document.uri.toString(), document.getText());
    }
  }

  private get maxFileBytes(): number {
    const cfg = vscode.workspace.getConfiguration('structFill');
    const kb = cfg.get<number>('maxFileSizeKB', 2048);
    return Math.max(16, Math.min(10240, Number.isFinite(kb) ? kb : 2048)) * 1024;
  }

  private get excludePatterns(): string[] {
    const cfg = vscode.workspace.getConfiguration('structFill');
    const raw = cfg.get<unknown>('exclude', DEFAULT_EXCLUDE);
    return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string' && v.length > 0) : DEFAULT_EXCLUDE;
  }

  private async refreshAll(): Promise<void> {
    const generation = ++this.generation;
    this.index.clear();
    if (this.disposed) {
      return;
    }
    if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
      // Untitled/standalone C files are still indexed from their live buffers.
      this.overlayOpenDocuments(generation);
      return;
    }
    const exclude = this.excludePatterns;
    const excludeGlob = exclude.length === 0 ? undefined : exclude.length === 1 ? exclude[0] : `{${exclude.join(',')}}`;
    let uris: vscode.Uri[];
    try {
      uris = await vscode.workspace.findFiles(SOURCE_GLOB, excludeGlob);
    } catch {
      uris = [];
    }
    if (generation !== this.generation || this.disposed) {
      return;
    }
    const maxBytes = this.maxFileBytes;
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < uris.length) {
        const uri = uris[cursor++]!;
        if (generation !== this.generation || this.disposed) {
          return;
        }
        if (uri.scheme !== 'file' || !SOURCE_EXTENSION.test(uri.path)) {
          continue;
        }
        try {
          const stat = await vscode.workspace.fs.stat(uri);
          if (stat.size > maxBytes) {
            continue;
          }
          const bytes = await vscode.workspace.fs.readFile(uri);
          if (generation !== this.generation || bytes.byteLength > maxBytes) {
            continue;
          }
          this.index.updateFile(uri.toString(), Buffer.from(bytes).toString('utf8'));
        } catch {
          // A file may disappear or be unreadable while scanning. Skip it;
          // the watcher will deliver a later event if it becomes available.
        }
      }
    };
    const workerCount = Math.min(8, uris.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    this.overlayOpenDocuments(generation);
  }

  private overlayOpenDocuments(generation: number): void {
    if (generation !== this.generation || this.disposed) {
      return;
    }
    for (const document of vscode.workspace.textDocuments) {
      if (isSupportedDocument(document)) {
        this.index.updateFile(document.uri.toString(), document.getText());
      }
    }
  }

  private async reloadFromDisk(uri: vscode.Uri): Promise<void> {
    if (this.disposed || uri.scheme !== 'file' || !SOURCE_EXTENSION.test(uri.path)) {
      return;
    }
    const key = uri.toString();
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
    if (open) {
      if (isSupportedDocument(open)) {
        this.index.updateFile(key, open.getText());
      }
      return;
    }
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.size > this.maxFileBytes) {
        this.index.removeFile(key);
        return;
      }
      const bytes = await vscode.workspace.fs.readFile(uri);
      // Another open/close may have happened while reading.
      const nowOpen = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
      if (nowOpen) {
        if (isSupportedDocument(nowOpen)) {
          this.index.updateFile(key, nowOpen.getText());
        }
        return;
      }
      if (bytes.byteLength > this.maxFileBytes) {
        this.index.removeFile(key);
        return;
      }
      this.index.updateFile(key, Buffer.from(bytes).toString('utf8'));
    } catch {
      this.index.removeFile(key);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.generation++;
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables.length = 0;
    this.index.clear();
  }
}
