/**
 * Real VS Code extension-host checks for the packaged extension.
 *
 * Launched by scripts/run-integration.js with:
 *   Code --extensionDevelopmentPath=<unpacked VSIX> --extensionTestsPath=<this file>
 * The harness uses the public VS Code API only. It is deliberately outside the
 * fast `node --test` suite because it needs a VS Code process.
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as vscode from 'vscode';

type RawCompletionItem = vscode.CompletionItem;

function snippetValue(item: RawCompletionItem): string {
  const value = item.insertText;
  if (typeof value === 'string') {
    return value;
  }
  if (value && typeof value === 'object' && typeof (value as vscode.SnippetString).value === 'string') {
    return (value as vscode.SnippetString).value;
  }
  return '';
}

function markdownValue(item: RawCompletionItem): string {
  const doc = item.documentation;
  if (typeof doc === 'string') {
    return doc;
  }
  if (doc && typeof doc === 'object' && typeof (doc as vscode.MarkdownString).value === 'string') {
    return (doc as vscode.MarkdownString).value;
  }
  return '';
}

async function structFillItems(uri: vscode.Uri, position: vscode.Position): Promise<RawCompletionItem[]> {
  const result = await vscode.commands.executeCommand<vscode.CompletionList | RawCompletionItem[]>(
    'vscode.executeCompletionItemProvider',
    uri,
    position
  );
  const items = Array.isArray(result) ? result : result?.items ?? [];
  return items.filter((item) => typeof item.detail === 'string' && item.detail.startsWith('StructFill 指定初始化'));
}

async function waitFor(predicate: () => boolean, description: string, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

const SKELETON = '#include "device.h"\n#include "protocol.h"\n\nvoid playground(void) {\n}\n';

async function resetPlayground(editor: vscode.TextEditor): Promise<void> {
  const doc = editor.document;
  await editor.edit((builder) => {
    builder.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), SKELETON);
  });
}

/** Insert `text` immediately before the closing brace of playground(). */
async function insertInFunction(editor: vscode.TextEditor, text: string): Promise<number> {
  const doc = editor.document;
  const closing = doc.getText().lastIndexOf('}');
  assert.ok(closing > 0);
  await editor.edit((builder) => {
    builder.insert(doc.positionAt(closing), text);
  });
  return closing;
}

export async function run(): Promise<void> {
  const steps: string[] = [];
  const resultPath = process.env.STRUCTFILL_E2E_RESULT;
  try {
    const ext = vscode.extensions.getExtension('local.structfill');
    assert.ok(ext, 'the extension under development path should be discoverable');
    await ext.activate();
    assert.equal(ext.isActive, true);
    steps.push('activation');

    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes('structFill.triggerSuggest'));
    steps.push('command-contribution');

    const folders = vscode.workspace.workspaceFolders;
    assert.ok(folders && folders.length > 0, 'integration workspace must be open');
    const root = folders[0]!.uri;
    assert.equal(vscode.workspace.getConfiguration('structFill').get('enabled'), true);
    assert.equal(vscode.workspace.getConfiguration('structFill').get('snippetPlaceholders'), true);
    assert.equal(vscode.workspace.getConfiguration('structFill').get('floatingDefault'), 'NAN');
    assert.equal(vscode.workspace.getConfiguration('structFill').get('layout'), 'multiline');
    steps.push('configuration-schema');

    const uri = vscode.Uri.joinPath(root, 'src', 'playground.c');
    const doc = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(doc, { preview: false });
    assert.equal(doc.languageId, 'c');
    await resetPlayground(editor);
    const declaration = '    Device device = \n';
    const declarationStart = await insertInFunction(editor, declaration);
    const position = doc.positionAt(declarationStart + declaration.indexOf('\n'));
    editor.selection = new vscode.Selection(position, position);
    steps.push('open-c-document');

    // First request also waits for the background workspace scan to finish.
    let items = await structFillItems(uri, position);
    assert.equal(items.length, 1, 'exactly one StructFill suggestion for Device');
    let item = items[0]!;
    assert.ok(String(item.label).includes('Device'));
    assert.equal(item.kind, vscode.CompletionItemKind.Snippet);
    assert.equal(item.preselect, true);
    assert.match(String(item.detail), /Device/);
    assert.match(String(item.detail), /10 个成员/);
    const snippet = snippetValue(item);
    assert.ok(snippet.length > 100);
    assert.ok(
      snippet.startsWith('{\n    .identity        = { .vendor = ${1:NULL}, .model  = ${2:NULL}, },\n    .serial          = ${3:0},\n    .calibration     = ${4:NAN},'),
      `completion snippet should carry NAN defaults and aligned groups; got ${JSON.stringify(snippet.slice(0, 320))}`
    );
    assert.ok(snippet.includes('.on_state_change = ${9:NULL},\n    .commissioned    = { .year  = ${10:0}, .month = ${11:0}, .day   = ${12:0}, },'));
    assert.ok(
      snippet.includes(
        '.last_packet     = { .version        = { .major = ${13:0}, .minor = ${14:0}, }, .sequence       = ${15:0}, .payload        = { ${16:0} }, .payload_length = ${17:0}, .checksum       = { .raw = ${18:0}, }, .status         = ${19:0}, .user_data      = ${20:NULL}, },'
      )
    );
    assert.ok(snippet.endsWith('};$0'));
    assert.match(markdownValue(item), /StructFill 结构体成员初始化/);
    assert.match(markdownValue(item), /Device device =/);
    assert.ok(item.range instanceof vscode.Range, 'the insertion replaces a simple range');
    assert.ok(item.range.isEqual(new vscode.Range(position, position)));
    assert.equal(item.additionalTextEdits?.length ?? 0, 0);
    steps.push('provide-snippet-cross-file');

    // Insert the provider's snippet through the real VS Code snippet engine.
    await vscode.commands.executeCommand('editor.action.insertSnippet', { snippet });
    await waitFor(() => editor.document.getText().includes('.user_data      = NULL'), 'snippet insertion');
    const inserted = editor.document.getText();
    fs.writeFileSync('/tmp/structfill-integration-inserted.txt', inserted);
    const expectedDevice = [
      '    Device device = {',
      '        .identity        = { .vendor = NULL, .model  = NULL, },',
      '        .serial          = 0,',
      '        .calibration     = NAN,',
      '        .samples         = NULL,',
      '        .sample_capacity = 0,',
      '        .enabled         = 0,',
      '        .state           = 0,',
      '        .on_state_change = NULL,',
      '        .commissioned    = { .year  = 0, .month = 0, .day   = 0, },',
      '        .last_packet     = { .version        = { .major = 0, .minor = 0, }, .sequence       = 0, .payload        = { 0 }, .payload_length = 0, .checksum       = { .raw = 0, }, .status         = 0, .user_data      = NULL, },',
      '    };',
      '}',
    ].join('\n');
    assert.ok(inserted.includes(expectedDevice), `accepted defaults should be aligned and use NAN:\n${inserted}`);
    steps.push('insert-snippet-defaults');

    // The first placeholder should be selected; typing replaces only that value.
    const selectionBefore = editor.selection;
    assert.equal(editor.document.getText(selectionBefore), 'NULL', 'first placeholder is selected for editing');
    await vscode.commands.executeCommand('type', { text: '0' });
    await waitFor(() => editor.document.getText().includes('.vendor = 0'), 'typing replaces first placeholder');
    assert.ok(editor.document.getText().includes('.identity        = { .vendor = 0, .model  = NULL, },'));
    steps.push('replace-first-placeholder');

    // Move to the next placeholder using VS Code's snippet navigation command.
    const jumpCommand = commands.includes('jumpToNextSnippetPlaceholder')
      ? 'jumpToNextSnippetPlaceholder'
      : commands.includes('editor.action.jumpToNextSnippetPlaceholder')
        ? 'editor.action.jumpToNextSnippetPlaceholder'
        : undefined;
    if (jumpCommand) {
      await vscode.commands.executeCommand(jumpCommand);
      assert.equal(editor.document.getText(editor.selection), 'NULL', 'Tab navigation lands on the next placeholder');
      await vscode.commands.executeCommand('type', { text: '0' });
      await waitFor(() => editor.document.getText().includes('.model  = 0'), 'second placeholder replacement');
    assert.ok(editor.document.getText().includes('.identity        = { .vendor = 0, .model  = 0, },'));
      steps.push('navigate-next-placeholder');
    }
    if (commands.includes('leaveSnippet')) {
      await vscode.commands.executeCommand('leaveSnippet');
    }

    // A pointer or a non-struct type must not receive a StructFill suggestion.
    let no = await structFillItems(uri, new vscode.Position(1, 4));
    assert.equal(no.length, 0, 'cursor on the struct type name is not a declaration position');

    // Now test auto-closed braces: `Packet packet = {}` with the cursor inside.
    await resetPlayground(editor);
    const packet = '    Packet packet = {};\n';
    const packetStart = await insertInFunction(editor, packet);
    const between = doc.positionAt(packetStart + packet.indexOf('}'));
    editor.selection = new vscode.Selection(between, between);
    items = await structFillItems(uri, between);
    assert.equal(items.length, 1);
    item = items[0]!;
    const braceSnippet = snippetValue(item);
    // Packet has seven values, so auto layout is multiline. Continuation
    // indentation is relative; VS Code adds the declaration line's indent.
    assert.ok(braceSnippet.startsWith('\n    .version        = { .major = ${1:0}, .minor = ${2:0}, },'));
    assert.ok(
      braceSnippet.endsWith('\n    .user_data      = ${8:NULL},\n$0'),
      `existing closing brace is reused, so no closing brace is inserted; got ${JSON.stringify(braceSnippet)}`
    );
    assert.equal(item.additionalTextEdits?.length ?? 0, 0, 'semicolon already exists after the auto-closed brace');
    await vscode.commands.executeCommand('editor.action.insertSnippet', { snippet: braceSnippet });
    await waitFor(() => editor.document.getText().includes('.user_data      = NULL'), 'brace interior insertion');
    if (commands.includes('leaveSnippet')) {
      await vscode.commands.executeCommand('leaveSnippet');
    }
    let current = editor.document.getText();
    const expectedPacket = [
      '    Packet packet = {',
      '        .version        = { .major = 0, .minor = 0, },',
      '        .sequence       = 0,',
      '        .payload        = { 0 },',
      '        .payload_length = 0,',
      '        .checksum       = { .raw = 0, },',
      '        .status         = 0,',
      '        .user_data      = NULL,',
      '    };',
    ].join('\n');
    assert.ok(
      current.includes(expectedPacket),
      `existing braces must align with the declaration after VS Code reindents the snippet:\n${current}`
    );
    steps.push('fill-auto-closed-braces');

    // Auto-closed braces moved to later lines after pressing Enter. The cursor
    // sits after existing indentation; the snippet stays on that line so VS
    // Code neither loses nor doubles the indentation.
    await resetPlayground(editor);
    const nestedBlock = '    Packet packet = {\n        \n    };\n';
    const nestedStart = await insertInFunction(editor, nestedBlock);
    const nestedBetween = doc.positionAt(nestedStart + nestedBlock.indexOf('\n        \n') + '\n        '.length);
    editor.selection = new vscode.Selection(nestedBetween, nestedBetween);
    items = await structFillItems(uri, nestedBetween);
    assert.equal(items.length, 1, 'auto-closed pairs on later lines are recognized via balanced braces');
    const nextLineSnippet = snippetValue(items[0]!);
    assert.ok(nextLineSnippet.startsWith('.version        = { .major = ${1:0}, .minor = ${2:0}, },'));
    assert.ok(nextLineSnippet.endsWith('.user_data      = ${8:NULL},$0'));
    assert.ok(!nextLineSnippet.includes('\n'), 'the snippet continues on the already-indented cursor line');
    assert.equal(items[0]!.additionalTextEdits?.length ?? 0, 0, 'existing semicolon is reused');
    await vscode.commands.executeCommand('editor.action.insertSnippet', { snippet: nextLineSnippet });
    await waitFor(() => editor.document.getText().includes('.user_data      = NULL,\n    };'), 'next-line brace interior insertion');
    if (commands.includes('leaveSnippet')) {
      await vscode.commands.executeCommand('leaveSnippet');
    }
    current = editor.document.getText();
    const expectedNested = [
      '    Packet packet = {',
      '        .version        = { .major = 0, .minor = 0, }, .sequence       = 0, .payload        = { 0 }, .payload_length = 0, .checksum       = { .raw = 0, }, .status         = 0, .user_data      = NULL,',
      '    };',
      '}',
    ].join('\n');
    assert.ok(current.includes(expectedNested), `next-line auto-closed braces should remain aligned:\n${current}`);
    steps.push('fill-auto-closed-next-line');

    // Unsaved header edit: a newly added member must be seen immediately.
    const headerUri = vscode.Uri.joinPath(root, 'include', 'device.h');
    const headerDoc = await vscode.workspace.openTextDocument(headerUri);
    const headerEditor = await vscode.window.showTextDocument(headerDoc, { preview: false });
    const headerText = headerDoc.getText();
    const closing = headerText.lastIndexOf('} Device;');
    assert.ok(closing > 0);
    const closingPos = headerDoc.positionAt(closing);
    await headerEditor.edit((builder) => {
      builder.insert(closingPos, '    int battery_percent;\n');
    });
    assert.equal(headerDoc.isDirty, true);
    const playgroundAgain = await vscode.window.showTextDocument(doc, { preview: false });
    await resetPlayground(playgroundAgain);
    const secondDecl = '    Device second = \n';
    const secondStart = await insertInFunction(playgroundAgain, secondDecl);
    const secondPos = doc.positionAt(secondStart + secondDecl.indexOf('\n'));
    playgroundAgain.selection = new vscode.Selection(secondPos, secondPos);
    items = await structFillItems(uri, secondPos);
    assert.equal(items.length, 1);
    assert.ok(snippetValue(items[0]!).includes('.battery_percent = ${21:0},'), 'new unsaved member appears in the snippet');
    assert.ok(snippetValue(items[0]!).includes('.calibration     = ${4:NAN},'));
    assert.match(String(items[0]!.detail), /11 个成员/);
    steps.push('live-unsaved-header-overlay');

    // Workspace setting changes take effect without reloading the extension.
    const cfg = vscode.workspace.getConfiguration('structFill');
    await cfg.update('layout', 'singleLine', vscode.ConfigurationTarget.Global);
    // The helper reads resource-scoped config; preferences changed event is async.
    await new Promise((resolve) => setTimeout(resolve, 120));
    const single = await structFillItems(uri, secondPos);
    assert.equal(single.length, 1);
    const singleSnippet = snippetValue(single[0]!);
    assert.ok(
      singleSnippet.startsWith('{ .identity        = { .vendor = ${1:NULL}, .model  = ${2:NULL}, },'),
      `singleLine configuration must affect the next completion: ${JSON.stringify(singleSnippet.slice(0, 160))}`
    );
    assert.ok(!singleSnippet.slice(0, 40).includes('\n'));
    await cfg.update('layout', undefined, vscode.ConfigurationTarget.Global);
    await waitFor(() => String(vscode.workspace.getConfiguration('structFill').get('layout')) !== 'singleLine', 'layout reset');
    steps.push('configuration-hot-reload');

    // A tiny two-member struct must still use wrapped braces and a trailing
    // comma under the shipped default layout (`multiline`), not only large
    // aggregates that happened to exceed the old auto threshold.
    const smallEditor = await vscode.window.showTextDocument(doc, { preview: false });
    await resetPlayground(smallEditor);
    const smallDecl = '    ProtocolVersion version = \n';
    const smallStart = await insertInFunction(smallEditor, smallDecl);
    const smallPos = doc.positionAt(smallStart + smallDecl.indexOf('\n'));
    smallEditor.selection = new vscode.Selection(smallPos, smallPos);
    const smallItems = await structFillItems(uri, smallPos);
    assert.equal(smallItems.length, 1);
    const smallSnippet = snippetValue(smallItems[0]!);
    assert.equal(
      smallSnippet,
      '{\n    .major = ${1:0},\n    .minor = ${2:0},\n};$0',
      'the shipped default wraps even a two-member struct and terminates the last member with a comma'
    );
    await vscode.commands.executeCommand('editor.action.insertSnippet', { snippet: smallSnippet });
    await waitFor(
      () => doc.getText().includes('    ProtocolVersion version = {\n        .major = 0,\n        .minor = 0,\n    };'),
      'accepted default multiline formatting for a small struct'
    );
    if (commands.includes('leaveSnippet')) {
      await vscode.commands.executeCommand('leaveSnippet');
    }
    fs.writeFileSync('/tmp/structfill-integration-small-default.txt', doc.getText());
    steps.push('default-multiline-small-struct');

    // End-to-end through the real Suggest widget: type a declaration ending
    // in a space, trigger suggestions, and accept the selected item. This
    // exercises filtering/ranges and VS Code's own snippet acceptance rather
    // than the harness inserting text directly.
    const typedEditor = await vscode.window.showTextDocument(doc, { preview: false });
    await resetPlayground(typedEditor);
    const typedDeclaration = '    Device typed ';
    const typedStart = await insertInFunction(typedEditor, typedDeclaration + '\n');
    const typedPos = doc.positionAt(typedStart + typedDeclaration.length);
    typedEditor.selection = new vscode.Selection(typedPos, typedPos);
    await vscode.commands.executeCommand('editor.action.triggerSuggest');
    await new Promise((resolve) => setTimeout(resolve, 450));
    await vscode.commands.executeCommand('acceptSelectedSuggestion');
    try {
      await waitFor(() => doc.getText().includes('.user_data      = NULL'), 'accepting the selected suggestion', 2500);
    } catch (error) {
      const suggestCommands = (await vscode.commands.getCommands(true)).filter((c) => /suggest/i.test(c));
      throw new Error(`${String(error)}; suggest commands: ${suggestCommands.join(', ')}`);
    }
    const typedText = doc.getText();
    fs.writeFileSync('/tmp/structfill-integration-accepted.txt', typedText);
    assert.ok(typedText.includes('    Device typed = {\n        .identity        = { .vendor = NULL, .model  = NULL, },\n        .serial          = 0,\n        .calibration     = NAN,'));
    assert.ok(typedText.includes('\n    };\n}'), 'accepted suggestion is correctly indented and terminated');
    // The accepted snippet has live placeholders: typing replaces the first one.
    assert.equal(doc.getText(typedEditor.selection), 'NULL');
    await vscode.commands.executeCommand('type', { text: '0' });
    await waitFor(() => doc.getText().includes('.vendor = 0'), 'placeholder replacement after accepting suggestion');
    if (commands.includes('leaveSnippet')) {
      await vscode.commands.executeCommand('leaveSnippet');
    }
    steps.push('accept-real-suggest-widget');

    if (resultPath) {
      fs.writeFileSync(resultPath, JSON.stringify({ ok: true, steps }, null, 2));
    }
    console.log(`STRUCTFILL_E2E_OK ${JSON.stringify(steps)}`);
  } catch (error) {
    if (resultPath) {
      fs.writeFileSync(resultPath, JSON.stringify({ ok: false, steps, error: String(error) }, null, 2));
    }
    console.error('STRUCTFILL_E2E_FAIL', error);
    throw error;
  }
}
