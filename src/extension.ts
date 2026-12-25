import * as vscode from 'vscode';
import { CompletionOptions, CompletionPlan, planCompletion } from './completion';
import { LayoutMode } from './renderer';
import { WorkspaceIndexer } from './workspaceIndex';

const SUPPORTED_LANGUAGES = ['c', 'cpp'];

function readOptions(uri: vscode.Uri): CompletionOptions {
  const cfg = vscode.workspace.getConfiguration('structFill', uri);
  const editorCfg = vscode.workspace.getConfiguration('editor', uri);
  const insertSpaces = editorCfg.get<boolean>('insertSpaces', true);
  const rawTabSize = editorCfg.get<number>('tabSize', 4);
  const tabSize = typeof rawTabSize === 'number' && Number.isFinite(rawTabSize) ? Math.max(1, Math.min(16, Math.round(rawTabSize))) : 4;
  const indentUnit = insertSpaces ? ' '.repeat(tabSize) : '\t';

  const rawLayout = cfg.get<string>('layout', 'multiline');
  const layout: LayoutMode =
    rawLayout === 'auto' || rawLayout === 'singleLine' || rawLayout === 'multiline' ? rawLayout : 'multiline';
  const rawThreshold = cfg.get<number>('multilineThreshold', 4);
  const multilineThreshold =
    typeof rawThreshold === 'number' && Number.isFinite(rawThreshold)
      ? Math.max(2, Math.min(200, Math.round(rawThreshold)))
      : 4;
  const textSetting = (key: string, fallback: string): string => {
    const value = cfg.get<string>(key, fallback);
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
  };

  return {
    snippetPlaceholders: cfg.get<boolean>('snippetPlaceholders', true),
    expandNestedAggregates: cfg.get<boolean>('expandNestedAggregates', true),
    layout,
    multilineThreshold,
    integerDefault: textSetting('integerDefault', '0'),
    floatingDefault: textSetting('floatingDefault', 'NAN'),
    pointerDefault: textSetting('pointerDefault', 'NULL'),
    indentUnit,
  };
}

function buildDocumentation(plan: CompletionPlan): vscode.MarkdownString {
  const markdown = new vscode.MarkdownString();
  markdown.supportHtml = false;
  const snippetNote = plan.isSnippet
    ? '接受后直接输入即可替换选中的默认值，按 `Tab` 跳到下一个成员，按 `Esc` 保留默认值。'
    : '已关闭可编辑占位符，生成的是具体的默认值；可在设置中开启 `structFill.snippetPlaceholders`。';
  markdown.appendMarkdown(`**StructFill 结构体成员初始化** · ${plan.fieldCount} 个成员，${plan.valueCount} 处赋值\n\n`);
  markdown.appendMarkdown(`${snippetNote}\n\n`);
  markdown.appendCodeblock(`${plan.typeName} ${plan.variableName} = ${plan.plainInitializer};`, 'c');
  markdown.appendMarkdown(
    '\n\n默认值：整数/枚举 `0`、浮点 `NAN`、指针 `NULL`、数组按元素类型给出首元素初值。默认使用多行排版，左右大括号独占一行，每个成员（包括最后一个和嵌套初始化列表）后都有逗号。同一层级的等号按最长成员名对齐；`union` 只初始化第一个可初始化的成员，柔性数组成员不会出现在初始化器中。浮点默认值使用 `NAN` 时，请在包含该类型的 C 源文件中包含 `<math.h>`。'
  );
  return markdown;
}

class StructFillCompletionProvider implements vscode.CompletionItemProvider {
  constructor(private readonly indexer: WorkspaceIndexer) {}

  async provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken
  ): Promise<vscode.CompletionItem[]> {
    const uri = document.uri;
    const cfg = vscode.workspace.getConfiguration('structFill', uri);
    if (!cfg.get<boolean>('enabled', true)) {
      return [];
    }
    if (!SUPPORTED_LANGUAGES.includes(document.languageId)) {
      return [];
    }

    // Live overlay first: a just-added struct definition in this buffer must be
    // visible immediately, even if the workspace scan is still finishing.
    this.indexer.updateDocument(document);
    await this.indexer.ensureReady();
    if (token.isCancellationRequested) {
      return [];
    }

    const offset = document.offsetAt(position);
    const plan = planCompletion(
      this.indexer.index,
      uri.toString(),
      document.getText(),
      offset,
      readOptions(uri)
    );
    if (!plan) {
      return [];
    }

    const range = new vscode.Range(document.positionAt(plan.editStart), document.positionAt(plan.editEnd));
    const item = new vscode.CompletionItem(
      `填充 ${plan.typeName} 的全部成员`,
      vscode.CompletionItemKind.Snippet
    );
    item.insertText = plan.isSnippet ? new vscode.SnippetString(plan.insertText) : plan.plainText;
    item.range = range;
    if (plan.additionalEdits.length > 0) {
      item.additionalTextEdits = plan.additionalEdits.map((edit) => {
        const at = document.positionAt(edit.offset);
        return vscode.TextEdit.insert(at, edit.newText);
      });
    }
    item.detail = plan.detail;
    item.documentation = buildDocumentation(plan);
    item.filterText = `${plan.variableName} ${plan.typeName}`;
    item.sortText = '0_structfill';
    item.preselect = true;
    return [item];
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const indexer = new WorkspaceIndexer();
  const provider = new StructFillCompletionProvider(indexer);
  const selector: vscode.DocumentSelector = SUPPORTED_LANGUAGES.map((language) => ({ language }));

  context.subscriptions.push(
    indexer,
    // Space is the automatic trigger after a variable name (`Point p`), `=`
    // triggers after the equals sign, and `{` triggers inside an empty brace.
    vscode.languages.registerCompletionItemProvider(selector, provider, ' ', '=', '{'),
    vscode.commands.registerCommand('structFill.triggerSuggest', async () => {
      await vscode.commands.executeCommand('editor.action.triggerSuggest');
    })
  );
}

export function deactivate(): void {
  // Everything is disposed through context.subscriptions.
}
