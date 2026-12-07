import type { TypeDiagnostic, TypeDiagnosticExplanation } from '../editor/explainDiagnostic.js';
import { previewCoreImpact } from '../editor/coreImpactPreview.js';
import { showEnvironment, switchTest } from '../editor/projectNavigation.js';
import { registerProjectTools } from '../editor/projectTools.js';
import { registerPhpScratch } from '../editor/phpScratch.js';
import { registerPhpDoc } from '../phpdoc/provider.js';
import { applyProjectFixer, previewProjectFixer, runProjectFixerFolder } from '../formatting/projectFixer.js';
import { registerPhpTests } from '../testing/provider.js';
import { registerPhpFormatting } from '../formatting/provider.js';
import { PhpSyntaxParser, namespaceDeclarations } from '@php-companion/parser';
import * as vscode from 'vscode';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import { resolvePsr4Namespace, resolvePsr4Namespaces } from '../composer/project.js';
import { performance } from 'node:perf_hooks';
import { VersionManager } from './versionManager.js';
import { WorkspaceManager } from './workspaceManager.js';
import { createPhpType, registerPhpTypePreviewProvider, type PhpTypeKind } from '../generation/createType.js';
import { copyIdentity, CurrentDocumentDiagnostics, NamespaceCodeActions } from '../editor/currentDocument.js';
import { PhpCliDiagnostics } from '../editor/phpCliDiagnostics.js';
import { PhpRenameProvider } from '../refactor/rename.js';
import { forgetRenamePreviewSnapshots, openRenamePreviewSnapshot, registerRenamePreviewProvider } from '../refactor/renamePreview.js';
import { PHP_IMPORT_METADATA_MIME, PHP_IMPORT_PASTE_KIND, PhpImportPasteProvider, phpPasteMetadata, resolveDocumentImports } from '../paste/importPasteProvider.js';
import { mayNeedPhpImportResolution, potentialPhpTypeNames, resolvePasteAliasConflicts } from '../paste/pasteText.js';
import {
  buildMoveEdits,
  buildMoveReconciliationEdits,
  describeMoveReconciliation,
  MoveError,
  type MoveReconciliation,
} from '../refactor/move.js';
import { buildAddImportEdit, buildOptimizeImportsEdit, rankedImportCandidates } from '../imports/importWorkflows.js';
import { ImportClassCodeActions, typeNameAt } from '../imports/providers.js';
import { withBoundedRetry } from '../refactor/retry.js';
import { moveFileExists } from '../refactor/moveFileState.js';
import { captureRuntimeFileGuard } from '../refactor/runtimeFiles.js';
import { languageServerActivationDecision, startLanguageServer } from './languageServer.js';
import { composerRequiresSymfony } from './languageServerPolicy.js';
import { registerBuiltinDocumentation } from './builtinDocumentation.js';
import type { PhpCompanionPluginApi } from '@php-companion/plugin-api';
import { IntegrationRegistry } from './integrationRegistry.js';
import { t } from './localize.js';
import { configuredPasteImportMode, configuredRenameFileMode } from './legacySettings.js';

function offsetAt(source: string, position: vscode.Position): number {
  let offset = 0;
  for (let line = 0; line < position.line; line += 1) {
    const newline = source.indexOf('\n', offset);
    if (newline < 0) return source.length;
    offset = newline + 1;
  }
  return offset + position.character;
}

function positionAt(source: string, offset: number): vscode.Position {
  const lines = source.slice(0, offset).split('\n');
  return new vscode.Position(lines.length - 1, lines.at(-1)!.length);
}

async function sourceDiskSnapshot(uri: vscode.Uri): Promise<string | undefined> {
  try { return createHash('sha256').update(await vscode.workspace.fs.readFile(uri)).digest('hex'); }
  catch { return undefined; }
}

async function captureDocumentSourceGuard(document: vscode.TextDocument): Promise<() => Promise<boolean>> {
  const version = document.version;
  const diskHash = document.isUntitled ? undefined : await sourceDiskSnapshot(document.uri);
  return async (): Promise<boolean> => {
    if (document.isClosed || document.version !== version) return false;
    if (!document.isUntitled && (diskHash === undefined || await sourceDiskSnapshot(document.uri) !== diskHash)) return false;
    return !document.isClosed && document.version === version;
  };
}

async function captureRefactorEnvironmentGuard(uris: readonly vscode.Uri[], versions: VersionManager): Promise<() => Promise<boolean>> {
  const snapshot = (): string => JSON.stringify(uris.map(uri => {
    const current = vscode.workspace.getConfiguration('phpCompanion', uri);
    const state = versions.stateForUri(uri);
    return {
      versionSetting: current.get<string>('phpVersion', 'auto'),
      executableSetting: current.get<string | null>('phpExecutablePath') ?? null,
      indexingMode: current.get<string>('indexing.mode', 'onDemand'),
      includeDev: current.get<boolean>('composer.includeDevAutoload', true),
      projectRoot: state?.projectRoot, phpVersion: state?.resolution.target,
      runtimePath: state?.runtime?.path, runtimeVersion: state?.runtime?.version,
    };
  }));
  const planned = snapshot();
  const runtimeUnchanged = await captureRuntimeFileGuard(uris.flatMap(uri => {
    const path = versions.stateForUri(uri)?.runtime?.path;
    return path ? [path] : [];
  }));
  return async () => snapshot() === planned && await runtimeUnchanged() && snapshot() === planned;
}

async function captureDirtyOpenDiskSnapshots(): Promise<Map<string, string | undefined>> {
  const dirty = vscode.workspace.textDocuments.filter((document) => document.isDirty
    && (document.uri.scheme === 'file' || document.uri.scheme === 'vscode-remote'));
  return new Map(await Promise.all(dirty.map(async (document) => [
    document.uri.toString(), await sourceDiskSnapshot(document.uri),
  ] as const)));
}

async function dirtyOpenDisksUnchanged(snapshots: ReadonlyMap<string, string | undefined>, uris: Iterable<string>): Promise<boolean> {
  for (const uri of uris) {
    if (!snapshots.has(uri)) continue;
    const before = snapshots.get(uri);
    if (before === undefined || await sourceDiskSnapshot(vscode.Uri.parse(uri)) !== before) return false;
  }
  return true;
}

async function recommendStandaloneSymfony(context: vscode.ExtensionContext, output: vscode.LogOutputChannel): Promise<void> {
  const extensionId = 'sohophp.php-companion-symfony';
  const stateKey = 'phpCompanion.symfonyExtensionRecommendation.v1';
  if (vscode.extensions.getExtension(extensionId) || context.workspaceState.get<boolean>(stateKey, false)) return;
  let detected = false;
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    try {
      const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder.uri, 'composer.json'));
      if (composerRequiresSymfony(JSON.parse(Buffer.from(bytes).toString('utf8')))) { detected = true; break; }
    } catch {
      // Missing or invalid Composer manifests are handled by the normal project diagnostics.
    }
  }
  if (!detected) return;
  await context.workspaceState.update(stateKey, true);
  output.warn('Symfony FrameworkBundle detected without the standalone SoPHP Symfony extension.');
  const action = t('showSymfony');
  if (await vscode.window.showInformationMessage(
    t('symfonyRecommendation'), action,
  ) === action) {
    await vscode.commands.executeCommand('workbench.extensions.search', `@id:${extensionId}`);
  }
}

function immediateNamespaceMoveEdit(files: readonly { oldUri: vscode.Uri; newUri: vscode.Uri; source: string }[], versions: VersionManager, parser: PhpSyntaxParser): vscode.WorkspaceEdit {
  const edit = new vscode.WorkspaceEdit();
  for (const file of files) {
    const mappings = versions.stateForUri(file.oldUri)?.composer?.psr4 ?? versions.stateForUri(file.newUri)?.composer?.psr4 ?? [];
    const parsed = parser.parse(file.source);
    try {
      const declarations = namespaceDeclarations(parsed.tree);
      if (parsed.errors.length || declarations.length !== 1) throw new MoveError(t('moveValidNamespace'));
      const declaration = declarations[0]!;
      const sourceMappings = mappings.filter((mapping) => resolvePsr4Namespaces(file.oldUri.fsPath, [mapping]).includes(declaration.name));
      const preferred = resolvePsr4Namespaces(file.newUri.fsPath, sourceMappings);
      const candidates = preferred.length ? preferred : resolvePsr4Namespaces(file.newUri.fsPath, mappings);
      if (candidates.length !== 1) throw new MoveError(t('moveAmbiguousNamespace'));
      edit.replace(file.oldUri, new vscode.Range(positionAt(file.source, declaration.start), positionAt(file.source, declaration.end)), candidates[0]!);
    } finally { parsed.tree.delete(); }

  }
  return edit;
}

function applyTextEdits(source: string, edits: readonly vscode.TextEdit[]): string {
  return [...edits].sort((left, right) => offsetAt(source, right.range.start) - offsetAt(source, left.range.start)).reduce((result, edit) => {
    const start = offsetAt(result, edit.range.start);
    const end = offsetAt(result, edit.range.end);
    return `${result.slice(0, start)}${edit.newText}${result.slice(end)}`;
  }, source);
}

type ProtocolTextEdit = { range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string };
type ProtocolDocumentChange = { kind: 'rename'; oldUri: string; newUri: string; options?: { overwrite?: boolean } }
  | { textDocument: { uri: string; version: number | null }; edits: ProtocolTextEdit[] };
type ProtocolWorkspaceEdit = { changes?: Record<string, ProtocolTextEdit[]>; documentChanges?: ProtocolDocumentChange[];
  phpCompanion?: { sourceHashes?: Record<string, string>; workspaceMethodFamily?: boolean; moveMember?: { targetClass: string; callable: string; planHash: string } } };

async function verifyRenameSources(result: ProtocolWorkspaceEdit): Promise<void> {
  const hashes = result.phpCompanion?.sourceHashes;
  if (!hashes) throw new Error(t('renameSnapshotsMissing'));
  const editedUris = new Set([...Object.keys(result.changes ?? {}),
    ...(result.documentChanges ?? []).flatMap((change) => 'textDocument' in change ? [change.textDocument.uri] : [])]);
  for (const uri of editedUris) if (!hashes[uri]) throw new Error(t('renameSnapshotMissing'));
  for (const [uri, expected] of Object.entries(hashes)) {
    const targetUri = vscode.Uri.parse(uri);
    const open = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uri);
    const source = open?.getText() ?? Buffer.from(await vscode.workspace.fs.readFile(targetUri)).toString('utf8');
    if (createHash('sha256').update(source).digest('hex') !== expected) {
      throw new Error(t('renameSourceChanged'));
    }
    if (open && !open.isDirty && await sourceDiskSnapshot(targetUri) !== expected) {
      throw new Error(t('renameSourceChanged'));
    }
  }
}

function fileOperationUriKey(value: vscode.Uri | string): string {
  const uri = typeof value === 'string' ? vscode.Uri.parse(value) : value;
  return uri.scheme === 'file' && process.platform === 'win32' ? uri.fsPath.toLowerCase() : uri.toString();
}

function fileRenameKey(oldUri: vscode.Uri | string, newUri: vscode.Uri | string): string {
  return `${fileOperationUriKey(oldUri)}→${fileOperationUriKey(newUri)}`;
}

function fileRenamesKey(files: readonly { oldUri: vscode.Uri; newUri: vscode.Uri }[]): string {
  return files.map((file) => fileRenameKey(file.oldUri, file.newUri)).sort().join('|');
}

function fromProtocolWorkspaceEdit(result: ProtocolWorkspaceEdit | null | undefined): vscode.WorkspaceEdit | undefined {
  if (!result) return undefined;
  const edit = new vscode.WorkspaceEdit();
  for (const change of result.documentChanges ?? []) {
    if ('kind' in change) edit.renameFile(vscode.Uri.parse(change.oldUri), vscode.Uri.parse(change.newUri), { overwrite: change.options?.overwrite ?? false });
    else for (const item of change.edits) edit.replace(vscode.Uri.parse(change.textDocument.uri), new vscode.Range(item.range.start.line, item.range.start.character, item.range.end.line, item.range.end.character), item.newText);
  }
  for (const [uri, edits] of Object.entries(result.changes ?? {})) for (const item of edits) {
    edit.replace(vscode.Uri.parse(uri), new vscode.Range(item.range.start.line, item.range.start.character, item.range.end.line, item.range.end.character), item.newText);
  }
  return edit;
}

function splitProtocolTypeRenameEdit(result: ProtocolWorkspaceEdit | null | undefined): {
  edit?: vscode.WorkspaceEdit;
  staged?: { key: string; edit: vscode.WorkspaceEdit };
} {
  if (!result) return {};
  const renames = (result.documentChanges ?? []).filter((change): change is Extract<ProtocolDocumentChange, { kind: 'rename' }> => 'kind' in change);
  if (renames.length !== 1) return { edit: fromProtocolWorkspaceEdit(result) };
  const rename = renames[0]!;
  const edit = new vscode.WorkspaceEdit();
  const staged = new vscode.WorkspaceEdit();
  for (const change of result.documentChanges ?? []) {
    if ('kind' in change) continue;
    const target = change.textDocument.uri === rename.oldUri ? staged : edit;
    for (const item of change.edits) target.replace(vscode.Uri.parse(change.textDocument.uri), new vscode.Range(item.range.start.line, item.range.start.character, item.range.end.line, item.range.end.character), item.newText);
  }
  for (const [uri, edits] of Object.entries(result.changes ?? {})) for (const item of edits) {
    edit.replace(vscode.Uri.parse(uri), new vscode.Range(item.range.start.line, item.range.start.character, item.range.end.line, item.range.end.character), item.newText);
  }
  edit.renameFile(vscode.Uri.parse(rename.oldUri), vscode.Uri.parse(rename.newUri), { overwrite: rename.options?.overwrite ?? false });
  return { edit, staged: staged.entries().length ? { key: fileRenameKey(rename.oldUri, rename.newUri), edit: staged } : undefined };
}

function replacePasteAliases(source: string, replacements: Record<string, string>): string {
  let result = source;
  for (const [before, after] of Object.entries(replacements)) result = result.replace(
    new RegExp(`\\b${before.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), after,
  );
  return result;
}

export async function activate(context: vscode.ExtensionContext): Promise<PhpCompanionPluginApi> {
  const started = performance.now();
  const output = vscode.window.createOutputChannel('SoPHP', { log: true });
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  const versions = new VersionManager(status);
  registerPhpFormatting(context, versions, output);
  registerPhpTests(context);
  registerProjectTools(context, output);
  const isScratch = registerPhpScratch(context);
  const integrations = new IntegrationRegistry();
  const selfLanguageServer = languageServerActivationDecision().start;
  const diagnostics = new CurrentDocumentDiagnostics(versions, selfLanguageServer);
  if (!selfLanguageServer) {
    const refresh = (): void => {
      void versions.refresh().catch((error: unknown) => output.warn(`Unable to refresh PHP runtime detection: ${String(error)}`));
    };
    context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(refresh), vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('phpCompanion.phpVersion') || event.affectsConfiguration('phpCompanion.phpExecutablePath')) refresh();
    }));
  }
  const delegatedSafeMoves = new Set<string>();
  const pendingSafeMoves = new Map<string, MoveReconciliation[]>();
  type ServerMoveReconciliation = { oldUri: string; newUri: string; newNamespace: string; sourceUris: string[]; declarations: Array<{ oldFqcn: string; newFqcn: string }> };
  type PendingServerSafeMove = {
    files: Array<{ oldUri: vscode.Uri; newUri: vscode.Uri; source: string }>;
    reconciliation?: ServerMoveReconciliation[];
  };
  const pendingServerSafeMoves = new Map<string, PendingServerSafeMove>();
  const reconcilingServerSafeMoves = new Set<string>();
  const pendingMovePlanning = new Map<string, Promise<void>>();
  const pendingTypeRenameEdits = new Map<string, vscode.WorkspaceEdit>();
  let moveSequence = 0;
  let movePipeline: Promise<void> = Promise.resolve();
  let moveParserPromise: Promise<PhpSyntaxParser> | undefined;
  const moveParser = (): Promise<PhpSyntaxParser> => moveParserPromise ??= PhpSyntaxParser.create({ coreWasmPath: context.asAbsolutePath('dist/web-tree-sitter.wasm'), phpWasmPath: context.asAbsolutePath('dist/tree-sitter-php.wasm') });
  let workspacePromise: Promise<WorkspaceManager> | undefined;

  registerPhpDoc(context, moveParser);
  const builtinDocumentation = registerBuiltinDocumentation(context, moveParser, output);
  context.subscriptions.push(registerPhpTypePreviewProvider());
  context.subscriptions.push(registerRenamePreviewProvider());

  const languageServer = startLanguageServer(context, output, versions, integrations, builtinDocumentation).then((client) => {
    return client;
  }).catch((error) => {
    output.error(`PHP language server failed to start: ${error instanceof Error ? error.message : String(error)}`);
    void vscode.window.showErrorMessage(t('languageServerFailed'));
    return undefined;
  });
  void vscode.commands.executeCommand('setContext', 'phpCompanion.safeRenameAvailable', false)
    .then(() => languageServer)
    .then((client) => vscode.commands.executeCommand('setContext', 'phpCompanion.safeRenameAvailable', Boolean(selfLanguageServer && client)));
  integrations.setRequestHandler(async (method: string, params: unknown): Promise<unknown> => {
    const client = await languageServer;
    if (!client) throw new Error('SoPHP language server is not available.');
    return client.sendRequest<unknown>(method, params);
  });
  void recommendStandaloneSymfony(context, output);
  const applyImportWorkspaceEdit = async (edit: vscode.WorkspaceEdit, failure: 'importApplyFailed' | 'optimizeApplyFailed',
    testApplyEdit?: (edit: vscode.WorkspaceEdit) => Thenable<boolean>): Promise<boolean> => {
    let expected: Array<{ uri: vscode.Uri; source: string; result: string }> = [];
    try {
      expected = await Promise.all(edit.entries().map(async ([uri, edits]) => {
        const document = await vscode.workspace.openTextDocument(uri);
        const source = document.getText();
        return { uri, source, result: applyTextEdits(source, edits) };
      }));
      await (context.extensionMode === vscode.ExtensionMode.Test && testApplyEdit
        ? testApplyEdit(edit) : vscode.workspace.applyEdit(edit));
    } catch (error) {
      output.warn(`${failure}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (expected.length && expected.some(({ source, result }) => source !== result)
      && (await Promise.all(expected.map(async ({ uri, result }) =>
        (await vscode.workspace.openTextDocument(uri)).getText() === result))).every(Boolean)) return true;
    void vscode.window.showErrorMessage(t(failure));
    return false;
  };
  type PasteSymbol = { fqcn: string; alias: string; selectedAlias?: string };
  type ImportPlanResponse = { replacements: Record<string, string>; conflict?: { fqcn: string; sourceAlias: string }; edit?: ProtocolWorkspaceEdit };
  type SafeMoveResponse = { edit?: ProtocolWorkspaceEdit; error?: string; sources?: Record<string, string>; reconciliation?: ServerMoveReconciliation[] };
  const requestImportPlan = async (document: vscode.TextDocument, position: vscode.Position, symbols: readonly PasteSymbol[]): Promise<ImportPlanResponse | null> => {
    const client = await languageServer; if (!client) return null;
    return client.sendRequest<ImportPlanResponse | null>('phpCompanion/planTypeImports', {
      textDocument: { uri: document.uri.toString() }, position,
      symbols: symbols.map((symbol) => ({ fqcn: symbol.fqcn, sourceAlias: symbol.alias, alias: symbol.selectedAlias })),
    });
  };
  const requestSafeMovePlan = async (files: readonly { oldUri: vscode.Uri; newUri: vscode.Uri; source?: string }[], includeFileOperations: boolean, requireCompleteIndex = false): Promise<{ edit: vscode.WorkspaceEdit; sources: Record<string, string>; reconciliation: ServerMoveReconciliation[]; fingerprint: string }> => {
    const client = await languageServer;
    if (!client) throw new MoveError(t('languageServerUnavailable'));
    const moveId = ++moveSequence; const started = performance.now();
    output.info(`[move:${moveId}] planning files=${files.length}`);
    const result = await client.sendRequest<SafeMoveResponse>('phpCompanion/planSafeMove', {
      moves: files.map((file) => ({ oldUri: file.oldUri.toString(), newUri: file.newUri.toString(), ...(file.source === undefined ? {} : { source: file.source }) })),
      includeFileOperations, requireCompleteIndex,
    });
    if (result.error) throw new MoveError(result.error);
    const edit = fromProtocolWorkspaceEdit(result.edit);
    if (!edit) throw new MoveError(t('movePlanIncomplete'));
    const snapshots = await Promise.all(Object.entries(includeFileOperations || requireCompleteIndex ? result.sources ?? {} : {}).map(async ([uri, source]) => ({
      document: await vscode.workspace.openTextDocument(vscode.Uri.parse(uri)), source,
    })));
    if (snapshots.some(({ document, source }) => document.getText() !== source)) throw new MoveError(t('moveParticipantsChanged'));
    output.info(`[move:${moveId}] planned elapsedMs=${Math.round(performance.now() - started)} editedFiles=${edit.entries().length}`);
    const sources = result.sources ?? {}; const reconciliation = result.reconciliation ?? [];
    const fingerprint = createHash('sha256').update(JSON.stringify({
      sources: Object.entries(sources).sort(([left], [right]) => left.localeCompare(right)),
      edits: edit.entries().map(([uri, edits]) => [uri.toString(), edits.map(item => ({ range: item.range, newText: item.newText }))])
        .sort(([left], [right]) => String(left).localeCompare(String(right))),
      moves: reconciliation.map(move => ({ ...move, sourceUris: [...move.sourceUris].sort() }))
        .sort((left, right) => left.oldUri.localeCompare(right.oldUri)),
    })).digest('hex');
    return { edit, sources, reconciliation, fingerprint };
  };
  const requestSafeMove = async (files: readonly { oldUri: vscode.Uri; newUri: vscode.Uri }[], includeFileOperations: boolean): Promise<vscode.WorkspaceEdit> =>
    (await requestSafeMovePlan(files, includeFileOperations)).edit;
  const requestMoveReconciliation = async (moves: readonly ServerMoveReconciliation[]): Promise<vscode.WorkspaceEdit> => {
    const client = await languageServer;
    if (!client) throw new MoveError(t('languageServerUnavailable'));
    const result = await client.sendRequest<SafeMoveResponse>('phpCompanion/reconcileSafeMove', { moves });
    if (result.error) throw new MoveError(result.error);
    const edit = fromProtocolWorkspaceEdit(result.edit);
    if (!edit) throw new MoveError(t('moveReconciliationIncomplete'));
    // A move or typing can change a document while the server plans. Never
    // apply ranges from the old text to the current editor (VS Code clamps
    // an oversized end column, which can silently consume the semicolon).
    const participants = await Promise.all(edit.entries().map(async ([uri]) => ({ uri, document: await vscode.workspace.openTextDocument(uri) })));
    for (const { uri, document } of participants) {
      if (result.sources?.[uri.toString()] !== document.getText()) throw new MoveError(t('moveSnapshotChanged', uri.fsPath));
    }
    return edit;
  };

  const workspace = (): Promise<WorkspaceManager> => {
    workspacePromise ??= WorkspaceManager.create(context, (uri) => versions.stateForUri(uri)?.composer?.psr4 ?? [], output);
    return workspacePromise;
  };

  const applyMoveReconciliation = async (edits: vscode.WorkspaceEdit): Promise<void> => {
    if (edits.entries().length && !await vscode.workspace.applyEdit(edits)) throw new MoveError(t('moveUpdateFailed'));

  };

  const reconcileServerMove = async (moves: readonly ServerMoveReconciliation[]): Promise<void> => {
    // Preserve dirty editor buffers; reconciliation uses the open document snapshot.
    await applyMoveReconciliation(await requestMoveReconciliation(moves));
    for (const move of moves) {
      const uri = vscode.Uri.parse(move.newUri);
      const document = await vscode.workspace.openTextDocument(uri);
      const parsed = (await moveParser()).parse(document.getText());
      try {
        const declarations = namespaceDeclarations(parsed.tree);
        if (parsed.errors.length || declarations.length !== 1 || declarations[0]!.name !== move.newNamespace) throw new MoveError(t('movedFileInvalid', uri.fsPath));
      } finally { parsed.tree.delete(); }
    }
    const remaining = await requestMoveReconciliation(moves);
    if (remaining.entries().length) throw new MoveError(t('moveEditsRemaining', String(remaining.entries().length)));
  };

  const rollbackUnplannedServerMove = async (pending: PendingServerSafeMove): Promise<void> => {
    for (const file of pending.files) {
      try { await vscode.workspace.fs.stat(file.newUri); }
      catch (error) {
        if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') throw new MoveError(t('moveRollbackUnavailable', file.newUri.fsPath));
        throw error;
      }
      try {
        await vscode.workspace.fs.stat(file.oldUri);
        throw new MoveError(t('moveRollbackExists', file.oldUri.fsPath));
      } catch (error) {
        if (error instanceof MoveError) throw error;
        if (!(error instanceof vscode.FileSystemError) || error.code !== 'FileNotFound') throw error;
      }
    }
    const reverseKeys = pending.files.map((file) => fileRenameKey(file.newUri, file.oldUri));
    for (const key of reverseKeys) delegatedSafeMoves.add(key);
    try {
      const edit = new vscode.WorkspaceEdit();
      for (const file of pending.files) edit.renameFile(file.newUri, file.oldUri, { overwrite: false });
      if (!await vscode.workspace.applyEdit(edit)) throw new MoveError(t('moveRollbackFailed'));
    } finally {
      for (const key of reverseKeys) delegatedSafeMoves.delete(key);
    }
  };

  const serverMoveWasReversed = async (pending: PendingServerSafeMove): Promise<boolean> => {
    const states = await Promise.all(pending.files.map(async (file) => {
      const oldExists = await moveFileExists(file.oldUri);
      const newExists = await moveFileExists(file.newUri);
      return oldExists && !newExists;
    }));
    return states.every(Boolean);
  };

  const queueServerMoveReconciliation = async (key: string): Promise<boolean> => {
    const pending = pendingServerSafeMoves.get(key);
    if (!pending) return false;
    if (reconcilingServerSafeMoves.has(key)) { await movePipeline; return true; }
    reconcilingServerSafeMoves.add(key);
    movePipeline = movePipeline.then(async () => {
      try {
        await withBoundedRetry(async () => {
          pending.reconciliation ??= (await requestSafeMovePlan(pending.files, false)).reconciliation;
          if (!pending.reconciliation.length) throw new MoveError(t('moveReconciliationLost'));
          try { await reconcileServerMove(pending.reconciliation); }
          catch (error) {
            // A rapid reverse Explorer operation has its own retained plan. Do
            // not let verification of the superseded direction block that plan.
            if (!await serverMoveWasReversed(pending)) throw error;
          }
        }, {
          attempts: 13,
          delayMs: 250,
          onFailure: (error, attempt) => {
            if (attempt === 1 || attempt === 5 || attempt === 10 || attempt === 13) output.warn(`Safe Move post-operation reconciliation attempt ${attempt}/13 failed: ${error instanceof Error ? error.message : String(error)}`);
          },
        });
        pendingServerSafeMoves.delete(key);
      } finally { reconcilingServerSafeMoves.delete(key); }
    }).catch(async (error) => {
      pendingServerSafeMoves.delete(key);
      let message = 'Safe Move completed the file operation, but could not reconcile namespace and references.';
      if (!pending.reconciliation) {
        try {
          await rollbackUnplannedServerMove(pending);
          message = 'Safe Move could not produce a precise semantic plan, so the file operation was rolled back.';
        } catch (rollbackError) {
          output.warn(`Safe Move rollback failed: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
        }
      }
      output.warn(`${message} ${error instanceof Error ? error.message : String(error)}`);
      void vscode.window.showWarningMessage(message);
    });
    await movePipeline;
    return true;
  };

  const watchForServerMove = async (key: string, files: readonly { oldUri: vscode.Uri; newUri: vscode.Uri }[]): Promise<void> => {
    for (let attempt = 0; attempt < 120 && pendingServerSafeMoves.has(key); attempt += 1) {
      const completed = await Promise.all(files.map(async (file) => {
        try { await vscode.workspace.fs.stat(file.newUri); }
        catch { return false; }
        try { await vscode.workspace.fs.stat(file.oldUri); return false; }
        catch { return true; }
      }));
      if (completed.every(Boolean)) {
        await queueServerMoveReconciliation(key);
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
    }
  };

  const refreshMoveIndex = async (
    manager: WorkspaceManager,
    files: readonly { oldUri: vscode.Uri; newUri: vscode.Uri }[],
    edits: vscode.WorkspaceEdit,
  ): Promise<void> => {
    for (const file of files) manager.index.remove(file.oldUri.toString());
    const uris = new Map<string, vscode.Uri>();
    for (const file of files) uris.set(file.newUri.toString(), file.newUri);
    for (const [uri] of edits.entries()) {
      const moved = files.find((file) => file.oldUri.toString() === uri.toString());
      const currentUri = moved?.newUri ?? uri;
      uris.set(currentUri.toString(), currentUri);
    }
    for (const uri of uris.values()) {
      const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri.toString());
      const source = open?.getText() ?? Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
      manager.index.update(uri.toString(), source);
    }
  };

  const experimentalWorkspace = async (): Promise<WorkspaceManager | undefined> => {
    const resource = vscode.window.activeTextEditor?.document.uri ?? null;
    const configuration = vscode.workspace.getConfiguration('phpCompanion', resource);
    if (!configuration.get<boolean>('experimental.refactoring', false)) {
      void vscode.window.showInformationMessage(t('experimentalRequired'));
      return undefined;
    }
    if (configuration.get<string>('indexing.mode', 'onDemand') === 'off') {
      void vscode.window.showInformationMessage(t('indexingDisabled'));
      return undefined;
    }
    return workspace();
  };

  const commands: vscode.Disposable[] = [];
  const register = (id: string, callback: (...args: any[]) => unknown): void => { commands.push(vscode.commands.registerCommand(id, callback)); };
  const confirmPreviewedEdit = async (message: string, testPreviewAction?: () => Promise<'apply' | 'cancel'>): Promise<boolean> => {
    if (context.extensionMode === vscode.ExtensionMode.Test && testPreviewAction) return await testPreviewAction() === 'apply';
    return await vscode.window.showInformationMessage(message, t('apply')) === t('apply');
  };
  const previewDiffTabs = (uris: ReadonlySet<string>): vscode.Tab[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputTextDiff
      && uris.has(tab.input.original.toString()) && uris.has(tab.input.modified.toString()));
  const previewDiffsComplete = (uris: ReadonlySet<string>): boolean => uris.size > 0 && previewDiffTabs(uris).length === uris.size / 2;
  const confirmOptimizePreview = async (document: vscode.TextDocument, optimizedSource: string,
    testPreviewAction?: () => Promise<'apply' | 'cancel'>): Promise<boolean> => {
    const preview = await openRenamePreviewSnapshot(document.uri, optimizedSource);
    try {
      await vscode.commands.executeCommand('vscode.diff', document.uri, preview.uri,
        t('optimizeDiff', vscode.workspace.asRelativePath(document.uri)), { preview: false });
      if (!await confirmPreviewedEdit(t('applyPreviewedImportChanges'), testPreviewAction)) return false;
      const stillOpen = vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) =>
        tab.input instanceof vscode.TabInputTextDiff && tab.input.original.toString() === document.uri.toString()
          && tab.input.modified.toString() === preview.uri.toString()));
      if (stillOpen) return true;
      void vscode.window.showWarningMessage(t('previewClosed'));
      return false;
    } finally {
      const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) =>
        tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.toString() === preview.uri.toString());
      if (tabs.length) await vscode.window.tabGroups.close(tabs);
      forgetRenamePreviewSnapshots([preview.uri.toString()]);
    }
  };
  register('phpCompanion.applyPreviewedExtract', async (
    request: { edit: vscode.WorkspaceEdit; title: string; sourceUri: vscode.Uri; sourceVersion: number; sourceText: string;
      sourceDiskHash?: string; targetHashes?: Record<string, string>; sourcePhpVersion?: string; sourceVersionSetting?: string; sourceExecutableSetting?: string | null;
      generation?: { classFqcn: string; sourcesHash: string };
      interfaceExtraction?: { position: { line: number; character: number }; planHash: string };
      moveMember?: { position: { line: number; character: number }; targetClass: string; planHash: string } },
    options?: { testPreviewAction?: () => Promise<'apply' | 'cancel'>; testBeforeApply?: () => Promise<void>;
      testBeforeOpen?: () => Promise<void>; testApplyEdit?: (edit: vscode.WorkspaceEdit) => Thenable<boolean> },
  ): Promise<boolean> => {
    const { edit, sourceUri, sourceVersion, sourceText } = request;
    const source = await vscode.workspace.openTextDocument(sourceUri);
    const diskBytes = async (uri: vscode.Uri): Promise<Uint8Array | undefined> => {
      try { return await vscode.workspace.fs.readFile(uri); }
      catch (error) {
        if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') return undefined;
        throw error;
      }
    };
    const diskHash = async (uri: vscode.Uri): Promise<string | undefined> => {
      const bytes = await diskBytes(uri);
      return bytes ? createHash('sha256').update(bytes).digest('hex') : undefined;
    };
    const sameDiskHash = async (uri: vscode.Uri, expected: string): Promise<boolean> => {
      return await diskHash(uri) === expected;
    };
    const sourceDiskHash = await diskHash(sourceUri);
    if (!sourceDiskHash) { void vscode.window.showWarningMessage(t('extractCancelled')); return false; }
    if (request.sourceDiskHash && sourceDiskHash !== request.sourceDiskHash) {
      void vscode.window.showWarningMessage(t('extractCancelled')); return false;
    }
    const targets = edit.entries().filter(([uri]) => uri.toString() !== sourceUri.toString());
    const participantUris = [sourceUri, ...targets.map(([uri]) => uri)];
    await Promise.all(participantUris.map(uri => versions.ensureForUri(uri)));
    const runtimeEnvironmentUnchanged = await captureRefactorEnvironmentGuard(participantUris, versions);
    const existingTargets = new Map<string, { document?: vscode.TextDocument; version?: number; text: string; diskHash: string }>();
    if (request.targetHashes) {
      if (targets.some(([uri]) => !request.targetHashes?.[uri.toString()])) {
        void vscode.window.showWarningMessage(t('extractCancelled')); return false;
      }
      for (const [uriText, expected] of Object.entries(request.targetHashes)) {
        if (uriText === sourceUri.toString()) continue;
        const uri = vscode.Uri.parse(uriText);
        if (!expected) { void vscode.window.showWarningMessage(t('extractCancelled')); return false; }
        const document = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uri.toString());
        const bytes = await diskBytes(uri);
        if (!bytes) { void vscode.window.showWarningMessage(t('extractCancelled')); return false; }
        const text = document?.getText() ?? Buffer.from(bytes).toString('utf8');
        if (createHash('sha256').update(text).digest('hex') !== expected) {
          void vscode.window.showWarningMessage(t('extractCancelled')); return false;
        }
        existingTargets.set(uri.toString(), { document, version: document?.version, text,
          diskHash: createHash('sha256').update(bytes).digest('hex') });
      }
    }
    const environmentUnchanged = async (): Promise<boolean> => {
      if (!await runtimeEnvironmentUnchanged()) return false;
      const configuration = vscode.workspace.getConfiguration('phpCompanion', sourceUri);
      const setting = configuration.get<string>('phpVersion', 'auto');
      const executableSetting = configuration.get<string | null>('phpExecutablePath') ?? null;
      const firstFolder = vscode.workspace.workspaceFolders?.[0]?.uri;
      const fallbackSetting = vscode.workspace.getConfiguration('phpCompanion', firstFolder).get<string>('phpVersion', 'auto');
      const effective = versions.stateForUri(sourceUri)?.resolution.target ?? (fallbackSetting === 'auto'
        ? (firstFolder ? versions.stateForUri(firstFolder)?.resolution.target : undefined) ?? '7.2' : fallbackSetting);
      return (request.sourceExecutableSetting === undefined || executableSetting === request.sourceExecutableSetting)
        && (request.sourceVersionSetting === undefined || setting === request.sourceVersionSetting)
        && (request.sourcePhpVersion === undefined || ((setting === 'auto' || setting === request.sourcePhpVersion)
          && effective === request.sourcePhpVersion));
    };
    const documentsUnchanged = (): boolean => {
      if (source.isClosed || source.version !== sourceVersion || source.getText() !== sourceText) return false;
      for (const [uriText, existing] of existingTargets) {
        const current = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uriText);
        if (current && current.getText() !== existing.text) return false;
        if (existing.document && (existing.document.isClosed || existing.document.version !== existing.version
          || existing.document.getText() !== existing.text)) return false;
      }
      return true;
    };
    const unchanged = async (): Promise<boolean> => {
      if (!await environmentUnchanged() || !documentsUnchanged()) return false;
      if (request.generation) {
        try {
          const client = await languageServer;
          if (!client || await client.sendRequest<boolean>('phpCompanion/validateGenerationHierarchy', {
            textDocument: { uri: sourceUri.toString(), version: sourceVersion }, ...request.generation,
          }) !== true) return false;
        } catch { return false; }
      }
      if (request.interfaceExtraction) {
        try {
          const client = await languageServer;
          if (!client || await client.sendRequest<boolean>('phpCompanion/validateInterfaceExtraction', {
            textDocument: { uri: sourceUri.toString(), version: sourceVersion }, ...request.interfaceExtraction,
          }) !== true) return false;
        } catch { return false; }
      }
      if (request.moveMember) {
        try {
          const client = await languageServer;
          if (!client || await client.sendRequest<boolean>('phpCompanion/validateMoveMember', {
            textDocument: { uri: sourceUri.toString(), version: sourceVersion }, ...request.moveMember,
          }) !== true) return false;
        } catch { return false; }
      }
      // A verified response can arrive after the user changes another participant.
      // Check disk snapshots after the server reply, then all open buffers after
      // the final asynchronous environment check and immediately before applying.
      if (!await sameDiskHash(sourceUri, sourceDiskHash)) return false;
      for (const [uriText, existing] of existingTargets) {
        if (!await sameDiskHash(vscode.Uri.parse(uriText), existing.diskHash)) return false;
      }
      for (const [uri] of targets) {
        if (existingTargets.has(uri.toString())) continue;
        try { await vscode.workspace.fs.stat(uri); return false; }
        catch (error) {
          if (!(error instanceof vscode.FileSystemError) || error.code !== 'FileNotFound') throw error;
        }
      }
      return await environmentUnchanged() && documentsUnchanged();
    };
    if (!await unchanged()) { void vscode.window.showWarningMessage(t(await environmentUnchanged() ? 'extractCancelled' : 'refactorEnvironmentChanged')); return false; }
    const previewUris = new Set<string>();
    try {
      const showDiff = async (uri: vscode.Uri, previous: string, next: string): Promise<void> => {
        const baseline = await openRenamePreviewSnapshot(uri, previous);
        previewUris.add(baseline.uri.toString());
        const preview = await openRenamePreviewSnapshot(uri, next);
        previewUris.add(preview.uri.toString());
        await vscode.commands.executeCommand('vscode.diff', baseline.uri, preview.uri,
          t('extractDiff', request.title, vscode.workspace.asRelativePath(uri)), { preview: false });
      };
      await showDiff(sourceUri, sourceText, applyTextEdits(sourceText, edit.get(sourceUri)));
      for (const [uri, edits] of targets) {
        const previous = existingTargets.get(uri.toString())?.text ?? '';
        await showDiff(uri, previous, applyTextEdits(previous, edits));
      }
      if (!await confirmPreviewedEdit(t('applyPreviewedExtract', request.title), options?.testPreviewAction)) return false;
      if (!previewDiffsComplete(previewUris)) { void vscode.window.showWarningMessage(t('previewClosed')); return false; }
      if (context.extensionMode === vscode.ExtensionMode.Test) await options?.testBeforeApply?.();
      if (!await unchanged()) { void vscode.window.showWarningMessage(t(await environmentUnchanged() ? 'extractCancelled' : 'refactorEnvironmentChanged')); return false; }
      if (!previewDiffsComplete(previewUris)) { void vscode.window.showWarningMessage(t('previewClosed')); return false; }
      const expectedSource = applyTextEdits(sourceText, edit.get(sourceUri));
      const expectedTargets = targets.map(([uri, edits]) => ({ uri,
        text: applyTextEdits(existingTargets.get(uri.toString())?.text ?? '', edits) }));
      try {
        await (context.extensionMode === vscode.ExtensionMode.Test && options?.testApplyEdit
          ? options.testApplyEdit(edit) : vscode.workspace.applyEdit(edit));
      } catch (error) {
        output.warn(`Previewed refactoring failed to apply: ${error instanceof Error ? error.message : String(error)}`);
      }
      const matchesDocumentText = (document: vscode.TextDocument, expected: string): boolean => document.getText()
        === expected.replace(/\r\n|\r|\n/gu, document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n');
      let applied = matchesDocumentText(source, expectedSource);
      if (applied) for (const target of expectedTargets) {
        try {
          if (!matchesDocumentText(await vscode.workspace.openTextDocument(target.uri), target.text)) { applied = false; break; }
        } catch { applied = false; break; }
      }
      if (!applied || (expectedSource === sourceText && expectedTargets.every(({ uri, text }) =>
        text === (existingTargets.get(uri.toString())?.text ?? '')))) {
        void vscode.window.showErrorMessage(t('extractApplyFailed'));
        return false;
      }
      try {
        if (context.extensionMode === vscode.ExtensionMode.Test) await options?.testBeforeOpen?.();
        await vscode.window.showTextDocument(source, { preview: false });
      }
      catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        output.warn(`Previewed refactoring was applied but could not reopen the source: ${reason}`);
        void vscode.window.showWarningMessage(t('appliedOpenFailed', reason));
      }
      return true;
    } finally {
      const previewTabs = previewDiffTabs(previewUris);
      if (previewTabs.length) {
        try { await vscode.window.tabGroups.close(previewTabs); }
        catch (error) { output.warn(`Unable to close refactoring previews: ${String(error)}`); }
      }
      forgetRenamePreviewSnapshots(previewUris);
    }
  });
  if (context.extensionMode === vscode.ExtensionMode.Test) {
    register('phpCompanion._testEffectivePasteMode', (uri: vscode.Uri) => configuredPasteImportMode(vscode.workspace.getConfiguration('phpCompanion', uri)));
    register('phpCompanion._testLocalize', (key: Parameters<typeof t>[0], ...args: string[]) => t(key, ...args));
    register('phpCompanion._testVersionStatus', () => status.text);
    register('phpCompanion._testEffectivePhpVersion', (uri: vscode.Uri) => versions.stateForUri(uri)?.resolution.target);
    register('phpCompanion._testVersionStateFolders', () => versions.allStates().map((state) => state.folder.uri.toString()));
    register('phpCompanion._testVersionChoices', async () => {
      let result: { placeHolder: string; items: Array<{ label: string; description?: string }> } | undefined;
      await versions.selectVersion(async (items, placeHolder) => {
        result = { placeHolder, items: items.map((item) => ({ label: item.label, description: item.description })) };
        return undefined;
      });
      return result;
    });
    register('phpCompanion._testCreatePhpType', (kind: PhpTypeKind, name: string, target: vscode.Uri,
      testPreviewAction: () => Promise<'apply' | 'cancel'>,
      testChooseTestDirectory?: () => Promise<vscode.Uri | undefined>,
      testClosePreview?: (tab: vscode.Tab) => Promise<boolean>,
      testOpenCreatedFile?: (uri: vscode.Uri) => Promise<void>,
      testApplyStagedEdit?: (edit: vscode.WorkspaceEdit) => Promise<boolean>,
      testApplySiblingEdit?: (edit: vscode.WorkspaceEdit, stagedPath: string) => Promise<boolean>,
      testChooseNamespace?: (namespaces: string[]) => Promise<string | undefined>,
      testApplyCreateEdit?: (edit: vscode.WorkspaceEdit) => Promise<boolean>,
      testApplyDestinationEdit?: (edit: vscode.WorkspaceEdit, stagedPath: string) => Promise<boolean>) => createPhpType(kind, versions, target,
      { testName: name, testPreviewAction, testChooseTestDirectory, testClosePreview, testOpenCreatedFile,
        testApplyStagedEdit, testApplySiblingEdit, testChooseNamespace, testApplyCreateEdit, testApplyDestinationEdit }));
    register('phpCompanion._testBuildMoveEdits', async (oldUri: vscode.Uri, newUri: vscode.Uri) => {
      if (selfLanguageServer) return requestSafeMove([{ oldUri, newUri }], false);
      await Promise.all([versions.ensureForUri(oldUri), versions.ensureForUri(newUri)]);
      const manager = await workspace();
      await manager.refreshProjectIndexes([oldUri]);
      return buildMoveEdits(manager.index, [{ oldUri, newUri }], (uri) => versions.stateForUri(uri)?.composer?.psr4 ?? []);
    });
  }
  let projectReportOutput: vscode.OutputChannel | undefined;
  const invokeProjectReport = async (kind: 'verifyChanges' | 'compareCompatibility' | 'previewComposerChanges'): Promise<void> => {
    const workflows = await import('../editor/projectChecks.js');
    if (!projectReportOutput) {
      projectReportOutput = vscode.window.createOutputChannel(t('projectReportOutput'));
      context.subscriptions.push(projectReportOutput);
    }
    await workflows[kind](context, projectReportOutput);
  };
  register('phpCompanion.verifyChanges', () => invokeProjectReport('verifyChanges'));
  register('phpCompanion.compareCompatibility', () => invokeProjectReport('compareCompatibility'));
  register('phpCompanion.previewComposerChanges', () => invokeProjectReport('previewComposerChanges'));
  register('phpCompanion.explainTypeDiagnostic', async (uri: string, version: number, diagnostic: TypeDiagnostic) => {
    const client = await languageServer;
    const evidence = await client?.sendRequest<TypeDiagnosticExplanation | undefined>('phpCompanion/explainTypeDiagnostic', {
      uri, version, ...diagnostic,
    });
    const { explainDiagnostic } = await import('../editor/explainDiagnostic.js');
    await explainDiagnostic(builtinDocumentation, uri, version, diagnostic, evidence);
  });
  register('phpCompanion.showEnvironment', () => showEnvironment(versions, moveParser));
  register('phpCompanion.previewCoreImpact', () => previewCoreImpact(context));
  register('phpCompanion.switchTest', () => switchTest(versions));
  const selectGeneratedText = (uri: string, offset: number, text: string): void => {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.uri.toString() !== uri || !Number.isSafeInteger(offset) || offset < 0) return;
    const start = editor.document.positionAt(offset), end = editor.document.positionAt(offset + text.length);
    if (typeof text === 'string' && text && editor.document.getText(new vscode.Range(start, end)) === text) {
      editor.selection = new vscode.Selection(start, end);
      editor.revealRange(editor.selection);
    }
  };
  register('phpCompanion.showInheritedMethod', async (uri: string, version: number, at: { line: number; character: number }) => {
    const document = vscode.workspace.textDocuments.find(open => open.uri.toString() === uri);
    if (!document || document.version !== version || !Number.isSafeInteger(at?.line) || !Number.isSafeInteger(at?.character)
      || at.line < 0 || at.character < 0 || at.line >= document.lineCount) return;
    const position = new vscode.Position(at.line, at.character);
    const definitions = await vscode.commands.executeCommand<Array<vscode.Location | vscode.LocationLink>>(
      'vscode.executeDefinitionProvider', document.uri, position);
    if (document.isClosed || document.version !== version) return;
    const targets = (definitions ?? []).flatMap(definition => {
      const location = 'targetUri' in definition
        ? new vscode.Location(definition.targetUri, definition.targetSelectionRange ?? definition.targetRange)
        : definition;
      return location.uri.toString() === uri && location.range.contains(position) ? [] : [location];
    });
    if (!targets.length) {
      void vscode.window.showInformationMessage(t('inheritedMethodUnavailable'));
      return;
    }
    if (targets.length === 1) {
      const [target] = targets;
      await vscode.window.showTextDocument(target!.uri, { selection: target!.range, preview: true });
      return;
    }
    await vscode.commands.executeCommand('editor.action.peekLocations', document.uri, position, targets, 'peek');
  });
  register('phpCompanion.selectMatchExpression', (uri: string, offset: number) => selectGeneratedText(uri, offset, 'null'));
  register('phpCompanion.selectGeneratedMethodBody', selectGeneratedText);
  register('phpCompanion.selectPhpVersion', () => versions.selectVersion());
  register('phpCompanion.detectPhpVersions', () => versions.refresh());
  register('phpCompanion.showCompatibilityReport', async () => {
    const editor = vscode.window.activeTextEditor;
    if (editor) await versions.ensureForUri(editor.document.uri);
    const lines = [t('diagnosticsTitle'), '', t('activationRegistration', (performance.now() - started).toFixed(1)),
      t('experimentalIndexLoaded', workspacePromise ? t('yes') : t('no'))];
    for (const state of versions.allStates()) lines.push(
      `- ${state.projectRoot ?? state.folder.name}: PHP ${state.resolution.target} — ${state.resolution.sourceDetail}`,
      t('reportRuntime', state.runtime ? t('runtimeDetails', state.runtime.version, state.runtime.sapi, state.runtime.path, String(state.runtime.loadedExtensions.length)) : t('runtimeUnknown')),
      t('psr4Mappings', String(state.composer?.psr4.length ?? 0)),
    );
    const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: lines.join('\n') });
    await vscode.window.showTextDocument(document, { preview: true });
  });
  register('phpCompanion.showPerformanceLog', () => output.show());
  register('phpCompanion.rebuildIndex', async () => (await experimentalWorkspace())?.rebuild(true));
  register('phpCompanion.safeMove', async (sourceUri?: vscode.Uri, targetUri?: vscode.Uri, options?: { preview?: boolean;
    testAfterPlan?: () => Promise<void>; testBeforeApply?: () => Promise<void>; testPreviewAction?: () => Promise<'apply' | 'cancel'>;
    testClosePreviewTabs?: (tabs: vscode.Tab[]) => Promise<void>;
    testApplyEdit?: (edit: vscode.WorkspaceEdit) => Thenable<boolean> }): Promise<boolean> => {
    const source = sourceUri ?? vscode.window.activeTextEditor?.document.uri;
    if (!source || !source.path.endsWith('.php')) return false;
    let target = targetUri;
    if (!target) {
      const selected = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        defaultUri: source.with({ path: source.path.slice(0, source.path.lastIndexOf('/')) }),
        openLabel: t('moveHere'),
      });
      if (!selected?.[0]) return false;
      target = vscode.Uri.joinPath(selected[0], basename(source.fsPath));
    }
    if (target.toString() === source.toString()) return false;
    const configuration = vscode.workspace.getConfiguration('phpCompanion', source);
    if (configuration.get<string>('indexing.mode', 'onDemand') === 'off') {
      void vscode.window.showWarningMessage(t('safeMoveIndexingMode'));
      return false;
    }
    const previewUris = new Set<string>();
    let applied = false;
    try {
      const sourceDocument = await vscode.workspace.openTextDocument(source);
      const sourceUnchanged = await captureDocumentSourceGuard(sourceDocument);
      const dirtyDiskSnapshots = await captureDirtyOpenDiskSnapshots();
      await Promise.all([versions.ensureForUri(source), versions.ensureForUri(target)]);
      const environmentUnchanged = await captureRefactorEnvironmentGuard([source, target], versions);
      const manager = selfLanguageServer ? undefined : await workspace();
      if (manager) await manager.refreshProjectIndexes([source]);
      const serverPlan = selfLanguageServer ? await requestSafeMovePlan([{ oldUri: source, newUri: target }], true) : undefined;
      const textEdits = selfLanguageServer
        ? serverPlan!.edit
        : await buildMoveEdits(manager!.index, [{ oldUri: source, newUri: target }], (uri) => versions.stateForUri(uri)?.composer?.psr4 ?? []);
      if (context.extensionMode === vscode.ExtensionMode.Test) await options?.testAfterPlan?.();
      if (!await environmentUnchanged() || !await sourceUnchanged()) throw new MoveError(t('moveParticipantsChanged'));
      if (serverPlan && !await dirtyOpenDisksUnchanged(dirtyDiskSnapshots, Object.keys(serverPlan.sources))) {
        throw new MoveError(t('moveParticipantsChanged'));
      }
      if (serverPlan && (await requestSafeMovePlan([{ oldUri: source, newUri: target }], true)).fingerprint !== serverPlan.fingerprint) {
        throw new MoveError(t('moveParticipantsChanged'));
      }
      const edit = selfLanguageServer ? textEdits : new vscode.WorkspaceEdit();
      if (!selfLanguageServer) {
        edit.renameFile(source, target, { overwrite: false }, { label: t('moveFileLabel', basename(source.fsPath)), needsConfirmation: false });
        for (const [uri, edits] of textEdits.entries()) for (const textEdit of edits) edit.replace(uri, textEdit.range, textEdit.newText);
      }
      const participantUris = new Map<string, vscode.Uri>([[source.toString(), source]]);
      for (const [uri] of textEdits.entries()) {
        const originalUri = uri.toString() === target.toString() ? source : uri;
        participantUris.set(originalUri.toString(), originalUri);
      }
      const participants = await Promise.all([...participantUris.values()].map(async (uri) => {
        const document = await vscode.workspace.openTextDocument(uri);
        const disk = await vscode.workspace.fs.readFile(uri);
        return { uri, document, version: document.version, text: document.getText(), disk: Buffer.from(disk) };
      }));
      const expectedResults = new Map<string, string>([[target.toString(), participants.find((item) => item.uri.toString() === source.toString())!.text]]);
      for (const [uri, edits] of textEdits.entries()) {
        const originalUri = uri.toString() === target.toString() ? source : uri;
        const original = participants.find((item) => item.uri.toString() === originalUri.toString())!;
        expectedResults.set(uri.toString() === source.toString() ? target.toString() : uri.toString(),
          applyTextEdits(original.text, edits));
      }
      if (serverPlan && participants.some((participant) => {
        const planned = serverPlan.sources[participant.uri.toString()];
        return planned !== undefined && (planned !== participant.text
          || !participant.document.isDirty && planned !== participant.disk.toString('utf8'));
      })) throw new MoveError(t('moveParticipantsChanged'));
      const participantsUnchanged = async (): Promise<boolean> => {
        if (!await environmentUnchanged()) return false;
        for (const participant of participants) {
          const current = participant.document.isClosed ? await vscode.workspace.openTextDocument(participant.uri) : participant.document;
          if (current.getText() !== participant.text || (current === participant.document && current.version !== participant.version)) return false;
          try {
            const disk = await vscode.workspace.fs.readFile(participant.uri);
            if (!Buffer.from(disk).equals(participant.disk)) return false;
          } catch { return false; }
        }
        try { await vscode.workspace.fs.stat(target); return false; }
        catch (error) { return error instanceof vscode.FileSystemError && error.code === 'FileNotFound' && await environmentUnchanged(); }
      };
      if (!await participantsUnchanged()) throw new MoveError(t('moveParticipantsChanged'));
      const previewRequired = options?.preview ?? configuration.get<boolean>('move.preview', true);
      if (previewRequired) {
        let sourceShown = false;
        for (const [uri, edits] of textEdits.entries()) {
          const originalUri = uri.toString() === target.toString() ? source : uri;
          const original = participants.find((participant) => participant.uri.toString() === originalUri.toString())!;
          const baseline = await openRenamePreviewSnapshot(originalUri, original.text);
          previewUris.add(baseline.uri.toString());
          const preview = await openRenamePreviewSnapshot(originalUri, applyTextEdits(original.text, edits));
          previewUris.add(preview.uri.toString());
          const title = `${t('safeMoveDiff', vscode.workspace.asRelativePath(originalUri))}${originalUri.toString() === source.toString()
            ? ` → ${vscode.workspace.asRelativePath(target)}` : ''}`;
          await vscode.commands.executeCommand('vscode.diff', baseline.uri, preview.uri, title, { preview: false });
          if (originalUri.toString() === source.toString()) sourceShown = true;
        }
        if (!sourceShown) {
          const original = participants.find((participant) => participant.uri.toString() === source.toString())!;
          const baseline = await openRenamePreviewSnapshot(source, original.text);
          previewUris.add(baseline.uri.toString());
          const preview = await openRenamePreviewSnapshot(source, original.text);
          previewUris.add(preview.uri.toString());
          await vscode.commands.executeCommand('vscode.diff', baseline.uri, preview.uri,
            `${t('safeMoveDiff', vscode.workspace.asRelativePath(source))} → ${vscode.workspace.asRelativePath(target)}`, { preview: false });
        }
        if (!await confirmPreviewedEdit(t('applyPreviewedSafeMove'), options?.testPreviewAction)) return false;
        if (!previewDiffsComplete(previewUris)) throw new MoveError(t('previewClosed'));
      }
      if (context.extensionMode === vscode.ExtensionMode.Test) await options?.testBeforeApply?.();
      if (serverPlan && (await requestSafeMovePlan([{ oldUri: source, newUri: target }], true)).fingerprint !== serverPlan.fingerprint) {
        throw new MoveError(t('moveParticipantsChanged'));
      }
      if (!await participantsUnchanged()) throw new MoveError(t('moveParticipantsChanged'));
      if (previewRequired && !previewDiffsComplete(previewUris)) throw new MoveError(t('previewClosed'));
      const key = fileRenameKey(source, target);
      delegatedSafeMoves.add(key);
      try {
        let reported = false;
        let applyError: unknown;
        try {
          reported = await (context.extensionMode === vscode.ExtensionMode.Test && options?.testApplyEdit
            ? options.testApplyEdit(edit) : vscode.workspace.applyEdit(edit));
        } catch (error) { applyError = error; }
        if (!reported) {
          const moved = await vscode.workspace.fs.stat(target).then(() => true, () => false)
            && !await vscode.workspace.fs.stat(source).then(() => true, () => false);
          const resultsMatch = moved && (await Promise.all([...expectedResults].map(async ([uriText, expected]) => {
            const uri = vscode.Uri.parse(uriText);
            const open = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uriText && !item.isClosed);
            const actual = open?.getText() ?? await vscode.workspace.fs.readFile(uri)
              .then((bytes) => Buffer.from(bytes).toString('utf8'), () => undefined);
            return actual === expected;
          }))).every(Boolean);
          if (!resultsMatch) throw applyError instanceof Error ? applyError : new MoveError(t('safeMoveApplyFailed'));
        }
        applied = true;
        if (manager) await refreshMoveIndex(manager, [{ oldUri: source, newUri: target }], textEdits);
      } finally {
        delegatedSafeMoves.delete(key);
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      output.warn(`${applied ? 'Safe Move index refresh failed' : 'Safe Move rejected'}: ${message}`);
      if (context.extensionMode === vscode.ExtensionMode.Test) console.log(`C3 Safe Move rejection proof: ${message}`);
      void vscode.window.showWarningMessage(applied ? t('safeMoveIndexRefreshFailed', message)
        : error instanceof MoveError ? message : t('safeMoveFailed', message));
      return applied;
    } finally {
      const previewTabs = previewDiffTabs(previewUris);
      try {
        if (previewTabs.length) {
          if (context.extensionMode === vscode.ExtensionMode.Test && options?.testClosePreviewTabs) {
            await options.testClosePreviewTabs(previewTabs);
          } else {
            await vscode.window.tabGroups.close(previewTabs);
          }
        }
      } catch (error) {
        output.warn(`Unable to close Safe Move previews: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        forgetRenamePreviewSnapshots(previewUris);
      }
    }
  });
  register('phpCompanion.resolvePastedImports', async (options?: { testAfterPlan?: () => Promise<void>; testApplyEdit?: (edit: vscode.WorkspaceEdit) => Thenable<boolean> }): Promise<boolean> => {
    const document = vscode.window.activeTextEditor?.document;
    if (!document || document.languageId !== 'php') return false;
    const sourceUnchanged = await captureDocumentSourceGuard(document);
    if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
    if (selfLanguageServer) {
      const client = await languageServer; if (!client) return false;
      if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
      const symbols: PasteSymbol[] = [];
      const unresolved = await client.sendRequest<Array<{ name: string; position: { line: number; character: number } }>>('phpCompanion/unresolvedTypeNames', {
        textDocument: { uri: document.uri.toString() },
      });
      if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
      for (const { name, position } of unresolved) {
        const candidates = await client.sendRequest<Array<{ fqcn: string; uri: string }>>('phpCompanion/importCandidates', {
          textDocument: { uri: document.uri.toString() }, position, name,
        });
        if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
        const selected = candidates.length === 1 ? candidates[0] : (await vscode.window.showQuickPick(
          candidates.map((candidate) => ({ label: candidate.fqcn, candidate })), { placeHolder: t('selectImport', name) },
        ))?.candidate;
        if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
        if (selected) symbols.push({ fqcn: selected.fqcn, alias: name });
      }
      if (!symbols.length) return false;
      const plan = await requestImportPlan(document, document.positionAt(document.getText().length), symbols);
      if (context.extensionMode === vscode.ExtensionMode.Test) await options?.testAfterPlan?.();
      if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
      const edit = fromProtocolWorkspaceEdit(plan?.edit);
      return edit ? applyImportWorkspaceEdit(edit, 'importApplyFailed', options?.testApplyEdit) : false;
    }
    const workspace = await experimentalWorkspace();
    if (workspace) {
      await workspace.ensureFullIndex();
      if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
      try { return await resolveDocumentImports(document, workspace.index, sourceUnchanged); }
      catch (error) {
        output.warn(`importApplyFailed: ${error instanceof Error ? error.message : String(error)}`);
        void vscode.window.showErrorMessage(t('importApplyFailed'));
        return false;
      }
    }
    return false;
  });
  register('phpCompanion.importClass', async (uri?: vscode.Uri, position?: vscode.Position,
    options?: { testAfterPlan?: () => Promise<void>; testApplyEdit?: (edit: vscode.WorkspaceEdit) => Thenable<boolean> }): Promise<boolean> => {
    const editor = vscode.window.activeTextEditor;
    const document = uri ? await vscode.workspace.openTextDocument(uri) : editor?.document;
    const cursor = position ?? editor?.selection.active;
    if (!document || document.languageId !== 'php' || !cursor) return false;
    const word = typeNameAt(document, cursor);
    if (!word) return false;
    const sourceUnchanged = await captureDocumentSourceGuard(document);
    if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
    const configuration = vscode.workspace.getConfiguration('phpCompanion', document.uri);
    if (configuration.get<string>('indexing.mode', 'onDemand') === 'off') {
      void vscode.window.showInformationMessage(t('importClassIndexingMode'));
      return false;
    }
    if (selfLanguageServer) {
      const client = await languageServer; if (!client) return false;
      if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
      const candidates = await client.sendRequest<Array<{ fqcn: string; uri: string; aliasRequired: boolean }>>('phpCompanion/importCandidates', {
        textDocument: { uri: document.uri.toString() }, position: word.range.start, name: word.name,
      });
      if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
      if (!candidates.length) { void vscode.window.showInformationMessage(t('noUniqueComposerCandidate', word.name)); return false; }
      const selected = candidates.length === 1 ? candidates[0] : (await vscode.window.showQuickPick(
        candidates.map((candidate) => ({ label: candidate.fqcn, description: vscode.workspace.asRelativePath(vscode.Uri.parse(candidate.uri)), candidate })),
        { placeHolder: t('selectClassImport', word.name) },
      ))?.candidate;
      if (!selected) return false;
      const alias = selected.aliasRequired ? await vscode.window.showInputBox({
        prompt: t('chooseAlias', selected.fqcn), value: `${word.name}Alias`,
        validateInput: (value) => /^[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*$/.test(value) ? undefined : t('validIdentifier'),
      }) : undefined;
      if (selected.aliasRequired && !alias) return false;
      if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
      const result = await client.sendRequest<ProtocolWorkspaceEdit | null>('phpCompanion/addImport', {
        textDocument: { uri: document.uri.toString() }, position: word.range.start,
        range: { start: word.range.start, end: word.range.end }, name: word.name, fqcn: selected.fqcn, alias,
      });
      if (context.extensionMode === vscode.ExtensionMode.Test) await options?.testAfterPlan?.();
      if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
      const edit = fromProtocolWorkspaceEdit(result);
      return edit ? applyImportWorkspaceEdit(edit, 'importApplyFailed', options?.testApplyEdit) : false;
    }
    await versions.ensureForUri(document.uri);
    if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
    const manager = await workspace();
    manager.indexDocument(document);
    if (!await manager.ensureProjectIndex(document.uri) || !await sourceUnchanged()) {
      void vscode.window.showWarningMessage(t('importCancelled'));
      return false;
    }
    const file = manager.index.getFile(document.uri.toString());
    if (!file || file.errors.length) { void vscode.window.showWarningMessage(t('cannotImportSyntax')); return false; }
    if (manager.index.findSymbolAt(document.uri.toString(), document.offsetAt(word.range.start))) return false;
    const candidates = rankedImportCandidates(manager.index, file, word.name, versions.stateForUri(document.uri)?.composer?.psr4 ?? []);
    if (!candidates.length) { void vscode.window.showInformationMessage(t('noComposerPsr4Candidate', word.name)); return false; }
    const selected = candidates.length === 1 ? candidates[0] : (await vscode.window.showQuickPick(
      candidates.map((candidate) => ({ label: candidate.fqcn, description: vscode.workspace.asRelativePath(vscode.Uri.parse(candidate.uri)), candidate })),
      { placeHolder: t('selectClassImport', word.name) },
    ))?.candidate;
    if (!selected) return false;
    let alias: string | undefined;
    const collision = file.imports.some((item) => item.alias.toLowerCase() === word.name.toLowerCase() && item.fqcn.toLowerCase() !== selected.fqcn.toLowerCase())
      || file.declarations.some((item) => item.name.toLowerCase() === word.name.toLowerCase());
    if (collision) {
      alias = await vscode.window.showInputBox({ prompt: t('chooseAlias', selected.fqcn), value: word.name, validateInput: (value) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(value) ? undefined : t('validIdentifier') });
      if (!alias) return false;
    }
    if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
    const edit = buildAddImportEdit(document, file, selected.fqcn, alias);
    if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('importCancelled')); return false; }
    return edit ? applyImportWorkspaceEdit(edit, 'importApplyFailed', options?.testApplyEdit) : false;
  });
  register('phpCompanion.previewProjectFixer', previewProjectFixer);
  register('phpCompanion.applyProjectFixer', applyProjectFixer);
  register('phpCompanion.previewFolderFixer', (uri?: vscode.Uri) => runProjectFixerFolder(uri, output, false));
  register('phpCompanion.applyFolderFixer', (uri?: vscode.Uri) => runProjectFixerFolder(uri, output, true));
  register('phpCompanion.optimizeImports', async (uri?: vscode.Uri, options?: { preview?: boolean; testAfterPlan?: () => Promise<void>;
    testPreviewAction?: () => Promise<'apply' | 'cancel'>; testApplyEdit?: (edit: vscode.WorkspaceEdit) => Thenable<boolean> }): Promise<boolean> => {
    const document = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
    if (!document || document.languageId !== 'php') return false;
    const configuration = vscode.workspace.getConfiguration('phpCompanion', document.uri);
    if (configuration.get<string>('indexing.mode', 'onDemand') === 'off') {
      void vscode.window.showInformationMessage(t('optimizeIndexRequired'));
      return false;
    }
    const sourceUnchanged = await captureDocumentSourceGuard(document);
    if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('optimizeCancelled')); return false; }
    if (selfLanguageServer) {
      const client = await languageServer; if (!client) return false;
      if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('optimizeCancelled')); return false; }
      const actions = await client.sendRequest<Array<{ title: string; kind?: string; edit?: ProtocolWorkspaceEdit }>>('textDocument/codeAction', {
        textDocument: { uri: document.uri.toString() },
        range: { start: new vscode.Position(0, 0), end: document.positionAt(document.getText().length) },
        context: { diagnostics: [], only: ['source.organizeImports'] },
        phpCompanion: { importSort: configuration.get<'grouped' | 'fqcn'>('imports.sort', 'grouped') },
      });
      if (context.extensionMode === vscode.ExtensionMode.Test) await options?.testAfterPlan?.();
      if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('optimizeCancelled')); return false; }
      const action = actions.find((candidate) => candidate.kind === 'source.organizeImports' && candidate.edit);
      const edit = fromProtocolWorkspaceEdit(action?.edit);
      if (!edit) { void vscode.window.showInformationMessage(t('importsAlreadyOrganized')); return false; }
      if (options?.preview ?? configuration.get<boolean>('imports.optimize.preview', true)) {
        if (!await confirmOptimizePreview(document, applyTextEdits(document.getText(), edit.get(document.uri)), options?.testPreviewAction)) return false;
      }
      if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('optimizeCancelled')); return false; }
      return applyImportWorkspaceEdit(edit, 'optimizeApplyFailed', options?.testApplyEdit);
    }
    await versions.ensureForUri(document.uri);
    const manager = await workspace();
    manager.indexDocument(document);
    if (!await manager.ensureProjectIndex(document.uri) || !await sourceUnchanged()) {
      void vscode.window.showWarningMessage(t('optimizeCancelled'));
      return false;
    }
    const file = manager.index.getFile(document.uri.toString());
    if (!file || file.errors.length) { void vscode.window.showWarningMessage(t('cannotOptimizeSyntax')); return false; }
    const result = buildOptimizeImportsEdit(document, file, manager.index, configuration.get<'grouped' | 'fqcn'>('imports.sort', 'grouped'));
    if (!result.edit || result.optimizedSource === undefined) {
      void vscode.window.showInformationMessage(t('importsAlreadyOptimized'));
      return false;
    }
    if (options?.preview ?? configuration.get<boolean>('imports.optimize.preview', true)) {
      if (!await confirmOptimizePreview(document, result.optimizedSource, options?.testPreviewAction)) return false;
    }
    if (!await sourceUnchanged()) { void vscode.window.showWarningMessage(t('optimizeCancelled')); return false; }
    return applyImportWorkspaceEdit(result.edit, 'optimizeApplyFailed', options?.testApplyEdit);
  });

  for (const kind of ['class', 'abstract class', 'interface', 'trait', 'enum', 'test'] as PhpTypeKind[]) {
    register(`phpCompanion.new.${kind.replace(' ', '')}`, (uri?: vscode.Uri) => createPhpType(kind, versions, uri));
  }
  for (const kind of ['fqcn', 'namespace', 'classReference', 'relativePath'] as const) register(`phpCompanion.copy.${kind}`, () => copyIdentity(kind));
  register('phpCompanion.goToDefinition', () => vscode.commands.executeCommand('editor.action.revealDefinition'));
  register('phpCompanion.goToImplementation', () => vscode.commands.executeCommand('editor.action.goToImplementation'));
  register('phpCompanion.findReferences', () => vscode.commands.executeCommand('editor.action.referenceSearch.trigger'));
  void vscode.commands.executeCommand('setContext', 'phpCompanion.hasIntelephense', Boolean(vscode.extensions.getExtension('bmewburn.vscode-intelephense-client')));
  void vscode.commands.executeCommand('setContext', 'phpCompanion.hasPhpNavigation', selfLanguageServer || Boolean(vscode.extensions.getExtension('bmewburn.vscode-intelephense-client')));

  const phpSelector: vscode.DocumentSelector = [{ language: 'php', scheme: 'file' }, { language: 'php', scheme: 'vscode-remote' }];
  const renameProvider = async (document: vscode.TextDocument): Promise<PhpRenameProvider | undefined> => {
    const resourceConfiguration = vscode.workspace.getConfiguration('phpCompanion', document.uri);
    if (!resourceConfiguration.get<boolean>('rename.enabled', true)) return undefined;
    if (resourceConfiguration.get<string>('indexing.mode', 'onDemand') === 'off') {
      throw new Error(t('renameIndexingMode'));
    }
    await versions.ensureForUri(document.uri);
    const manager = await workspace();
    manager.indexDocument(document);
    return new PhpRenameProvider({
      index: manager.index,
      versionForUri: (uri) => versions.stateForUri(uri)?.resolution.target,
      ensureProjectIndex: (uri, token) => manager.ensureProjectIndex(uri, token),
      mappingsForUri: (uri) => versions.stateForUri(uri)?.composer?.psr4 ?? [],
      log: (message) => output.info(message),
      unsupportedReturnsUndefined: selfLanguageServer,
      stageFileRename: (oldUri, newUri, edit) => pendingTypeRenameEdits.set(fileRenameKey(oldUri, newUri), edit),
    });
  };
  const renamePlans = new WeakMap<vscode.WorkspaceEdit, { protocol: ProtocolWorkspaceEdit;
    staged?: { key: string; edit: vscode.WorkspaceEdit } }>();
  const lazyRename: vscode.RenameProvider = {
    prepareRename: async (document, position, token) => {
      try {
        if (selfLanguageServer) {
          const sourceVersion = document.version;
          const client = await languageServer; if (!client || token.isCancellationRequested) return undefined;
          const prepared = await client.sendRequest<null | { range: { start: { line: number; character: number }; end: { line: number; character: number } }; placeholder?: string }>(
            'textDocument/prepareRename', { textDocument: { uri: document.uri.toString() }, position }, token,
          );
          if (document.isClosed || document.version !== sourceVersion || token.isCancellationRequested) {
            throw new Error(t('renameDocumentChangedPrepare'));
          }
          if (!prepared) return undefined;
          const range = new vscode.Range(prepared.range.start.line, prepared.range.start.character, prepared.range.end.line, prepared.range.end.character);
          return prepared.placeholder ? { range, placeholder: prepared.placeholder } : range;
        }
        return (await renameProvider(document))?.prepareRename(document, position, token);
      } catch (error) {
        output.warn(`Rename preparation rejected: ${error instanceof Error ? error.message : String(error)}`);
        throw error;
      }
    },
    provideRenameEdits: async (document, position, newName, token) => {
      try {
        if (!selfLanguageServer) return (await renameProvider(document))?.provideRenameEdits(document, position, newName, token);
        const sourceVersion = document.version;
        const openVersions = new Map(vscode.workspace.textDocuments.map((item) => [item.uri.toString(), item.version]));
        const client = await languageServer; if (!client || token.isCancellationRequested) return undefined;
        const configuration = vscode.workspace.getConfiguration('phpCompanion', document.uri);
        const result = await client.sendRequest<ProtocolWorkspaceEdit | null>(
          'textDocument/rename', {
            textDocument: { uri: document.uri.toString() }, position, newName,
            phpCompanion: {
              renameFile: configuredRenameFileMode(configuration) !== 'off',
              includePhpDoc: configuration.get<boolean>('rename.phpDoc', true),
            },
          }, token,
        );
        if (document.isClosed || document.version !== sourceVersion || token.isCancellationRequested
          || vscode.workspace.textDocuments.some((item) => openVersions.has(item.uri.toString())
            && openVersions.get(item.uri.toString()) !== item.version)) {
          throw new Error(t('renameDocumentChangedEdits'));
        }
        if (result) await verifyRenameSources(result);
        if (document.isClosed || document.version !== sourceVersion || token.isCancellationRequested
          || vscode.workspace.textDocuments.some((item) => openVersions.has(item.uri.toString())
            && openVersions.get(item.uri.toString()) !== item.version)) {
          throw new Error(t('renameDocumentChangedVerify'));
        }
        const converted = splitProtocolTypeRenameEdit(result);
        if (converted.edit && result) renamePlans.set(converted.edit, { protocol: result, staged: converted.staged });
        if (converted.staged) {
          pendingTypeRenameEdits.set(converted.staged.key, converted.staged.edit);
          setTimeout(() => {
            if (pendingTypeRenameEdits.get(converted.staged!.key) === converted.staged!.edit) pendingTypeRenameEdits.delete(converted.staged!.key);
          }, 60_000);
        }
        return converted.edit;
      } catch (error) {
        output.warn(`Rename rejected: ${error instanceof Error ? error.message : String(error)}`);
        throw error;
      }
    },
  };
  register('phpCompanion.moveMember', async (options?: { uri?: vscode.Uri; position?: vscode.Position; targetClass?: string;
    testBeforePreview?: () => Promise<void>; testBeforeApply?: () => Promise<void>;
    testPreviewAction?: () => Promise<'apply' | 'cancel'> }): Promise<boolean> => {
    if (!selfLanguageServer) { void vscode.window.showWarningMessage(t('safeRenameUnavailable')); return false; }
    const uri = options?.uri ?? vscode.window.activeTextEditor?.document.uri;
    const position = options?.position ?? vscode.window.activeTextEditor?.selection.active;
    if (!uri || !position) return false;
    const document = await vscode.workspace.openTextDocument(uri);
    if (document.languageId !== 'php') return false;
    const sourceVersion = document.version, sourceText = document.getText(), sourceDiskHash = await sourceDiskSnapshot(uri);
    if (!sourceDiskHash) { void vscode.window.showWarningMessage(t('extractCancelled')); return false; }
    const testOptions = context.extensionMode === vscode.ExtensionMode.Test ? options : undefined;
    const targetClass = testOptions?.targetClass ?? await vscode.window.showInputBox({ prompt: t('moveMemberTarget') });
    if (!targetClass) return false;
    const client = await languageServer; if (!client) return false;
    let cancelled = false;
    const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification,
      title: t('moveMemberPreparing'), cancellable: true }, async (_progress, token): Promise<ProtocolWorkspaceEdit | null> => {
      const cancellation = token.onCancellationRequested(() => { cancelled = true; });
      try {
        return await client.sendRequest<ProtocolWorkspaceEdit | null>('phpCompanion/moveMember', {
          textDocument: { uri: uri.toString(), version: sourceVersion }, position, targetClass,
        }, token);
      } catch (error) {
        if (token.isCancellationRequested) return null;
        throw error;
      } finally { cancelled ||= token.isCancellationRequested; cancellation.dispose(); }
    });
    if (cancelled) return false;
    const edit = fromProtocolWorkspaceEdit(result), moveMember = result?.phpCompanion?.moveMember;
    if (!edit || !moveMember || !result?.phpCompanion?.sourceHashes) {
      void vscode.window.showWarningMessage(t('moveMemberUnavailable')); return false;
    }
    if (context.extensionMode === vscode.ExtensionMode.Test) await testOptions?.testBeforePreview?.();
    return await vscode.commands.executeCommand<boolean>('phpCompanion.applyPreviewedExtract', {
      edit, title: t('moveMemberPreviewTitle', moveMember.callable, moveMember.targetClass), sourceUri: uri,
      sourceVersion, sourceText, sourceDiskHash, targetHashes: result.phpCompanion.sourceHashes,
      moveMember: { position, targetClass: moveMember.targetClass, planHash: moveMember.planHash },
    }, { testPreviewAction: testOptions?.testPreviewAction, testBeforeApply: testOptions?.testBeforeApply }) ?? false;
  });

  register('phpCompanion.addMethodParameter', async (options?: { uri?: vscode.Uri; position?: vscode.Position;
    name?: string; type?: string; value?: string; testPreviewAction?: () => Promise<'apply' | 'cancel'>;
    testBeforePreview?: () => Promise<void> }): Promise<boolean> => {
    if (!selfLanguageServer) {
      void vscode.window.showWarningMessage(t('safeRenameUnavailable'));
      return false;
    }
    const uri = options?.uri ?? vscode.window.activeTextEditor?.document.uri;
    const position = options?.position ?? vscode.window.activeTextEditor?.selection.active;
    if (!uri || !position) return false;
    const document = await vscode.workspace.openTextDocument(uri);
    if (document.languageId !== 'php') return false;
    const sourceVersion = document.version; const sourceText = document.getText();
    const sourceDiskHash = await sourceDiskSnapshot(uri);
    if (!sourceDiskHash) { void vscode.window.showWarningMessage(t('extractCancelled')); return false; }
    const testOptions = context.extensionMode === vscode.ExtensionMode.Test ? options : undefined;
    const name = testOptions?.name ?? await vscode.window.showInputBox({ prompt: t('addParameterName') });
    if (!name) return false;
    const type = testOptions?.type ?? await vscode.window.showInputBox({ prompt: t('addParameterType'), value: 'string' });
    if (!type) return false;
    const value = testOptions?.value ?? await vscode.window.showInputBox({ prompt: t('addParameterValue'), value: "''" });
    if (!value) return false;
    const client = await languageServer;
    if (!client) return false;
    const result = await client.sendRequest<ProtocolWorkspaceEdit | null>('phpCompanion/addMethodParameter', {
      textDocument: { uri: uri.toString() }, position, name, type, value,
    });
    const edit = fromProtocolWorkspaceEdit(result);
    if (!edit || !result?.phpCompanion?.sourceHashes) {
      void vscode.window.showWarningMessage(t('addParameterUnavailable'));
      return false;
    }
    if (result.phpCompanion.workspaceMethodFamily) void vscode.window.showWarningMessage(t('addParameterWorkspaceScope'));
    if (context.extensionMode === vscode.ExtensionMode.Test) await testOptions?.testBeforePreview?.();
    return await vscode.commands.executeCommand<boolean>('phpCompanion.applyPreviewedExtract', {
      edit, title: `Add parameter $${name}`, sourceUri: uri, sourceVersion, sourceText,
      sourceDiskHash, targetHashes: result.phpCompanion.sourceHashes,
    }, { testPreviewAction: testOptions?.testPreviewAction }) ?? false;
  });
  register('phpCompanion.removeMethodParameter', async (options?: { uri?: vscode.Uri; position?: vscode.Position;
    testPreviewAction?: () => Promise<'apply' | 'cancel'> }): Promise<boolean> => {
    if (!selfLanguageServer) {
      void vscode.window.showWarningMessage(t('safeRenameUnavailable'));
      return false;
    }
    const uri = options?.uri ?? vscode.window.activeTextEditor?.document.uri;
    const position = options?.position ?? vscode.window.activeTextEditor?.selection.active;
    if (!uri || !position) return false;
    const document = await vscode.workspace.openTextDocument(uri);
    if (document.languageId !== 'php') return false;
    const sourceVersion = document.version; const sourceText = document.getText();
    const sourceDiskHash = await sourceDiskSnapshot(uri);
    if (!sourceDiskHash) { void vscode.window.showWarningMessage(t('extractCancelled')); return false; }
    const client = await languageServer;
    if (!client) return false;
    const result = await client.sendRequest<ProtocolWorkspaceEdit | null>('phpCompanion/removeMethodParameter', {
      textDocument: { uri: uri.toString() }, position,
    });
    const edit = fromProtocolWorkspaceEdit(result);
    if (!edit || !result?.phpCompanion?.sourceHashes) {
      void vscode.window.showWarningMessage(t('removeParameterUnavailable'));
      return false;
    }
    if (result.phpCompanion.workspaceMethodFamily) void vscode.window.showWarningMessage(t('addParameterWorkspaceScope'));
    return await vscode.commands.executeCommand<boolean>('phpCompanion.applyPreviewedExtract', {
      edit, title: 'Remove method parameter', sourceUri: uri, sourceVersion, sourceText,
      sourceDiskHash, targetHashes: result.phpCompanion.sourceHashes,
    }, { testPreviewAction: context.extensionMode === vscode.ExtensionMode.Test ? options?.testPreviewAction : undefined }) ?? false;
  });
  register('phpCompanion.reorderMethodParameters', async (options?: { uri?: vscode.Uri; position?: vscode.Position;
    targetIndex?: number; testPreviewAction?: () => Promise<'apply' | 'cancel'> }): Promise<boolean> => {
    if (!selfLanguageServer) {
      void vscode.window.showWarningMessage(t('safeRenameUnavailable'));
      return false;
    }
    const uri = options?.uri ?? vscode.window.activeTextEditor?.document.uri;
    const position = options?.position ?? vscode.window.activeTextEditor?.selection.active;
    if (!uri || !position) return false;
    const document = await vscode.workspace.openTextDocument(uri);
    if (document.languageId !== 'php') return false;
    const sourceVersion = document.version; const sourceText = document.getText();
    const sourceDiskHash = await sourceDiskSnapshot(uri);
    if (!sourceDiskHash) { void vscode.window.showWarningMessage(t('extractCancelled')); return false; }
    const client = await languageServer;
    if (!client) return false;
    const selection = await client.sendRequest<{ names: string[]; index: number } | null>('phpCompanion/methodParameterOrder', {
      textDocument: { uri: uri.toString() }, position,
    });
    if (!selection || selection.names.length < 2) {
      void vscode.window.showWarningMessage(t('reorderParameterUnavailable'));
      return false;
    }
    let targetIndex = context.extensionMode === vscode.ExtensionMode.Test ? options?.targetIndex : undefined;
    if (targetIndex === undefined) {
      const picked = await vscode.window.showQuickPick(selection.names.map((name, index) => ({
        label: `${index + 1}. $${name}`, description: index === selection.index ? t('reorderParameterCurrent') : undefined,
        index,
      })).filter((item) => item.index !== selection.index), { placeHolder: t('reorderParameterTarget') });
      if (!picked) return false;
      targetIndex = picked.index;
    }
    const result = await client.sendRequest<ProtocolWorkspaceEdit | null>('phpCompanion/reorderMethodParameters', {
      textDocument: { uri: uri.toString() }, position, targetIndex,
    });
    const edit = fromProtocolWorkspaceEdit(result);
    if (!edit || !result?.phpCompanion?.sourceHashes) {
      void vscode.window.showWarningMessage(t('reorderParameterUnavailable'));
      return false;
    }
    if (result.phpCompanion.workspaceMethodFamily) void vscode.window.showWarningMessage(t('addParameterWorkspaceScope'));
    return await vscode.commands.executeCommand<boolean>('phpCompanion.applyPreviewedExtract', {
      edit, title: 'Reorder method parameters', sourceUri: uri, sourceVersion, sourceText,
      sourceDiskHash, targetHashes: result.phpCompanion.sourceHashes,
    }, { testPreviewAction: context.extensionMode === vscode.ExtensionMode.Test ? options?.testPreviewAction : undefined }) ?? false;
  });
  register('phpCompanion.safeRename', async (options?: { uri?: vscode.Uri; position?: vscode.Position; newName?: string;
    testAfterPlan?: () => Promise<void>; testPreviewAction?: () => Promise<'apply' | 'cancel'>;
    testBeforeApply?: () => Promise<void>;
    testBeforeOpen?: () => Promise<void>;
    testApplyEdit?: (edit: vscode.WorkspaceEdit) => Thenable<boolean> }): Promise<boolean> => {
    if (!selfLanguageServer) {
      void vscode.window.showWarningMessage(t('safeRenameUnavailable'));
      return false;
    }
    const uri = options?.uri ?? vscode.window.activeTextEditor?.document.uri;
    if (!uri) return false;
    if (!vscode.workspace.getConfiguration('phpCompanion', uri).get<boolean>('rename.enabled', true)) return false;
    const document = await vscode.workspace.openTextDocument(uri);
    if (document.languageId !== 'php') return false;
    const position = options?.position ?? vscode.window.activeTextEditor?.selection.active;
    if (!position) return false;
    const cancellation = new vscode.CancellationTokenSource();
    let staged: { key: string; edit: vscode.WorkspaceEdit } | undefined;
    const previewUris = new Set<string>();
    const openedChangesLabels = new Set<string>();
    try {
      const sourceUnchanged = await captureDocumentSourceGuard(document);
      const dirtyDiskSnapshots = await captureDirtyOpenDiskSnapshots();
      await versions.ensureForUri(uri);
      const environmentUnchanged = await captureRefactorEnvironmentGuard([uri], versions);
      const prepared = await lazyRename.prepareRename?.(document, position, cancellation.token);
      if (!prepared) return false;
      const previous = prepared instanceof vscode.Range ? document.getText(prepared) : prepared.placeholder;
      const newName = context.extensionMode === vscode.ExtensionMode.Test && options?.newName
        ? options.newName : await vscode.window.showInputBox({ prompt: t('renamePrompt', previous), value: previous });
      if (!newName || newName === previous) return false;
      const edit = await lazyRename.provideRenameEdits(document, position, newName, cancellation.token);
      if (!edit) return false;
      const plan = renamePlans.get(edit);
      if (!plan) throw new Error(t('renamePlanUnverified'));
      staged = plan.staged;
      // The provider also serves VS Code's direct Rename request. Its file edit is
      // staged for onWillRenameFiles, but this command must hold it until the user
      // confirms the preview. An Explorer rename during preview is a separate action.
      if (staged && pendingTypeRenameEdits.get(staged.key) === staged.edit) pendingTypeRenameEdits.delete(staged.key);
      if (context.extensionMode === vscode.ExtensionMode.Test) await options?.testAfterPlan?.();
      if (!await environmentUnchanged() || !await sourceUnchanged()) throw new Error(t('renameSourceChanged'));
      if (!await dirtyOpenDisksUnchanged(dirtyDiskSnapshots, Object.keys(plan.protocol.phpCompanion?.sourceHashes ?? {}))) {
        throw new Error(t('renameDiskChanged'));
      }
      await verifyRenameSources(plan.protocol);
      const diskHashes = new Map<string, string>();
      for (const uri of Object.keys(plan.protocol.phpCompanion?.sourceHashes ?? {})) {
        const bytes = await vscode.workspace.fs.readFile(vscode.Uri.parse(uri));
        diskHashes.set(uri, createHash('sha256').update(bytes).digest('hex'));
      }
      const editsByUri = new Map<string, ProtocolTextEdit[]>();
      for (const [targetUri, changes] of Object.entries(plan.protocol.changes ?? {})) editsByUri.set(targetUri, [...changes]);
      for (const change of plan.protocol.documentChanges ?? []) {
        if ('textDocument' in change) editsByUri.set(change.textDocument.uri,
          [...editsByUri.get(change.textDocument.uri) ?? [], ...change.edits]);
      }
      const fileRename = plan.protocol.documentChanges?.find((change): change is Extract<ProtocolDocumentChange, { kind: 'rename' }> =>
        'kind' in change && change.kind === 'rename');
      const previewResources: Array<{ label: vscode.Uri; original: vscode.Uri; modified: vscode.Uri; title: string }> = [];
      const expectedResults = new Map<string, string>();
      let hasExpectedTextChange = false;
      for (const [targetUri, changes] of editsByUri) {
        const target = vscode.Uri.parse(targetUri);
        const open = vscode.workspace.textDocuments.find((item) => item.uri.toString() === targetUri);
        const source = open?.getText() ?? Buffer.from(await vscode.workspace.fs.readFile(target)).toString('utf8');
        const textEdits = changes.map((change) => new vscode.TextEdit(new vscode.Range(
          change.range.start.line, change.range.start.character, change.range.end.line, change.range.end.character), change.newText));
        const baseline = await openRenamePreviewSnapshot(target, source);
        previewUris.add(baseline.uri.toString());
        const expected = applyTextEdits(source, textEdits);
        if (expected !== source) hasExpectedTextChange = true;
        expectedResults.set(fileRename?.oldUri === targetUri ? fileRename.newUri : targetUri, expected);
        const preview = await openRenamePreviewSnapshot(target, expected);
        previewUris.add(preview.uri.toString());
        const destination = fileRename?.oldUri === targetUri ? vscode.workspace.asRelativePath(vscode.Uri.parse(fileRename.newUri)) : undefined;
        const title = `SoPHP Rename: ${vscode.workspace.asRelativePath(target)}${destination ? ` → ${destination}` : ''}`;
        previewResources.push({ label: target, original: baseline.uri, modified: preview.uri, title });
      }
      if (previewResources.length <= 3) {
        for (const resource of previewResources) await vscode.commands.executeCommand(
          'vscode.diff', resource.original, resource.modified, resource.title, { preview: false });
      } else {
        for (let start = 0; start < previewResources.length; start += 20) {
          const group = previewResources.slice(start, start + 20);
          const move = fileRename ? `; ${vscode.workspace.asRelativePath(vscode.Uri.parse(fileRename.oldUri))} → ${vscode.workspace.asRelativePath(vscode.Uri.parse(fileRename.newUri))}` : '';
          const title = `SoPHP Rename: ${newName} (${start + 1}–${start + group.length} / ${previewResources.length} files${move})`;
          await vscode.commands.executeCommand('vscode.changes', title,
            group.map((resource): [vscode.Uri, vscode.Uri, vscode.Uri] => [resource.label, resource.original, resource.modified]));
          await vscode.commands.executeCommand('workbench.action.keepEditor');
          for (const tab of vscode.window.tabGroups.all.flatMap((tabGroup) => tabGroup.tabs)) {
            if (tab.label.startsWith(`SoPHP Rename: ${newName} (`)
              && tab.label.includes(`${start + 1}–${start + group.length} / ${previewResources.length} files`))
              openedChangesLabels.add(tab.label);
          }
        }
      }
      if (!await confirmPreviewedEdit(t('applyPreviewedRename', newName), options?.testPreviewAction)) return false;
      const previewComplete = (): boolean => {
        const visiblePreviewTabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs);
        const diffTabs = visiblePreviewTabs.filter((tab) => tab.input instanceof vscode.TabInputTextDiff
          && previewUris.has(tab.input.original.toString()) && previewUris.has(tab.input.modified.toString()));
        return previewResources.length <= 3
          ? diffTabs.length === previewResources.length
          : openedChangesLabels.size === Math.ceil(previewResources.length / 20)
            && visiblePreviewTabs.filter((tab) => openedChangesLabels.has(tab.label)).length === openedChangesLabels.size;
      };
      if (!previewComplete()) throw new Error(t('renamePreviewClosed'));
      if (context.extensionMode === vscode.ExtensionMode.Test) await options?.testBeforeApply?.();
      if (!await environmentUnchanged()) throw new Error(t('renameSourceChanged'));
      await verifyRenameSources(plan.protocol);
      for (const [uri, hash] of diskHashes) {
        const current = createHash('sha256').update(await vscode.workspace.fs.readFile(vscode.Uri.parse(uri))).digest('hex');
        if (current !== hash) throw new Error(t('renameDiskChanged'));
      }
      if (!await environmentUnchanged()) throw new Error(t('renameSourceChanged'));
      if (!previewComplete()) throw new Error(t('renamePreviewClosed'));
      if (staged) pendingTypeRenameEdits.set(staged.key, staged.edit);
      let applied = false;
      try {
        applied = await (context.extensionMode === vscode.ExtensionMode.Test && options?.testApplyEdit
          ? options.testApplyEdit(edit) : vscode.workspace.applyEdit(edit));
      } catch { /* The resource edit may have completed before the API threw. */ }
      if (!applied) {
        const resultExists = async (resultUri: string): Promise<boolean> => {
          const uri = vscode.Uri.parse(resultUri);
          const expected = expectedResults.get(resultUri);
          if (expected === undefined) return false;
          const open = vscode.workspace.textDocuments.find((item) => item.uri.toString() === resultUri && !item.isClosed);
          const actual = open?.getText() ?? await vscode.workspace.fs.readFile(uri).then((bytes) => Buffer.from(bytes).toString('utf8'), () => undefined);
          return actual === expected;
        };
        const moved = !fileRename || await vscode.workspace.fs.stat(vscode.Uri.parse(fileRename.newUri)).then(() => true, () => false)
          && !await vscode.workspace.fs.stat(vscode.Uri.parse(fileRename.oldUri)).then(() => true, () => false);
        applied = moved && (hasExpectedTextChange || Boolean(fileRename)) && expectedResults.size > 0
          && (await Promise.all([...expectedResults.keys()].map(resultExists))).every(Boolean);
      }
      if (!applied) throw new Error(t('renameApplyFailed'));
      try {
        if (context.extensionMode === vscode.ExtensionMode.Test) await options?.testBeforeOpen?.();
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(
          fileRename ? vscode.Uri.parse(fileRename.newUri) : uri), { preview: false });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        output.warn(`Safe Rename was applied but could not open the result: ${reason}`);
        void vscode.window.showWarningMessage(t('appliedOpenFailed', reason));
      }
      return true;
    } catch (error) {
      output.warn(`Safe Rename rejected: ${error instanceof Error ? error.message : String(error)}`);
      void vscode.window.showWarningMessage(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      if (staged && pendingTypeRenameEdits.get(staged.key) === staged.edit) pendingTypeRenameEdits.delete(staged.key);
      const previewTabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) =>
        openedChangesLabels.has(tab.label) || (tab.input instanceof vscode.TabInputTextDiff
          && previewUris.has(tab.input.original.toString()) && previewUris.has(tab.input.modified.toString())));
      if (previewTabs.length) {
        try { await vscode.window.tabGroups.close(previewTabs); }
        catch (error) { output.warn(`Unable to close Rename previews: ${String(error)}`); }
      }
      forgetRenamePreviewSnapshots(previewUris);
      cancellation.dispose();
    }
  });
  const lazyPaste: vscode.DocumentPasteEditProvider = {
    prepareDocumentPaste: async (document, ranges, transfer) => {
      const configuration = vscode.workspace.getConfiguration('phpCompanion', document.uri);
      if (configuredPasteImportMode(configuration) === 'off') return;
      if (selfLanguageServer) {
        const client = await languageServer; if (!client) return;
        const symbols = await client.sendRequest<PasteSymbol[]>('phpCompanion/copyTypeSymbols', {
          textDocument: { uri: document.uri.toString() }, ranges,
        });
        if (symbols.length) transfer.set(PHP_IMPORT_METADATA_MIME, new vscode.DataTransferItem(symbols));
        return;
      }
      await versions.ensureForUri(document.uri);
      const manager = await workspace();
      manager.indexDocument(document);
      return new PhpImportPasteProvider(manager.index, (uri) => versions.stateForUri(uri)?.composer?.psr4 ?? []).prepareDocumentPaste(document, ranges, transfer);
    },
    provideDocumentPasteEdits: async (document, ranges, transfer) => {
      const configuration = vscode.workspace.getConfiguration('phpCompanion', document.uri);
      const pasteMode = configuredPasteImportMode(configuration);
      if (pasteMode === 'off' || configuration.get<string>('indexing.mode', 'onDemand') === 'off') return undefined;
      const sourceUnchanged = await captureDocumentSourceGuard(document);
      if (!transfer.get(PHP_IMPORT_METADATA_MIME)) {
        const plain = transfer.get('text/plain');
        if (!plain || !mayNeedPhpImportResolution(await plain.asString())) return undefined;
      }
      if (!await sourceUnchanged()) return undefined;
      if (selfLanguageServer) {
        const client = await languageServer; const plain = transfer.get('text/plain'); if (!client || !plain) return undefined;
        const text = await plain.asString(); const position = ranges[0]?.start ?? new vscode.Position(0, 0);
        const copied = transfer.get(PHP_IMPORT_METADATA_MIME)?.value as PasteSymbol[] | undefined;
        let variants: PasteSymbol[][] = [];
        if (copied?.length) variants = [copied];
        else {
          const unique: PasteSymbol[] = []; let ambiguity: { name: string; candidates: Array<{ fqcn: string }> } | undefined;
          for (const name of potentialPhpTypeNames(text)) {
            const candidates = await client.sendRequest<Array<{ fqcn: string }>>('phpCompanion/importCandidates', {
              textDocument: { uri: document.uri.toString() }, position, name, context: 'paste',
            });
            if (candidates.length === 1) unique.push({ fqcn: candidates[0]!.fqcn, alias: name });
            else if (candidates.length > 1 && !ambiguity) ambiguity = { name, candidates };
          }
          variants = ambiguity ? ambiguity.candidates.map((candidate) => [...unique, { fqcn: candidate.fqcn, alias: ambiguity!.name }]) : [unique];
          if (pasteMode === 'auto' && ambiguity) return undefined;
        }
        const edits: vscode.DocumentPasteEdit[] = [];
        for (const variant of variants) {
          if (!variant.length) continue;
          const testAliases = context.extensionMode === vscode.ExtensionMode.Test
            ? transfer.get('application/vnd.php-companion.test-aliases')?.value as string[] | undefined : undefined;
          const plan = await resolvePasteAliasConflicts(variant,
            symbols => requestImportPlan(document, position, symbols), async conflict => {
              if (testAliases) return testAliases.shift();
              return vscode.window.showInputBox({ prompt: t('chooseAlias', conflict.fqcn), value: `${conflict.sourceAlias}Alias`,
                validateInput: value => /^[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*$/.test(value) ? undefined : t('validIdentifier') });
            }, pasteMode !== 'auto', sourceUnchanged);
          if (!plan) continue;
          const paste = new vscode.DocumentPasteEdit(replacePasteAliases(text, plan.replacements), variants.length > 1 ? `Paste with PHP imports: ${variant.at(-1)?.fqcn}` : 'Paste with PHP imports', PHP_IMPORT_PASTE_KIND);
          const additionalEdit = fromProtocolWorkspaceEdit(plan.edit); if (additionalEdit) paste.additionalEdit = additionalEdit;
          if (pasteMode === 'prompt') paste.yieldTo = [vscode.DocumentDropOrPasteEditKind.Text];
          edits.push(paste);
        }
        return edits.length && await sourceUnchanged() ? edits : undefined;
      }
      await versions.ensureForUri(document.uri);
      const manager = await workspace();
      const version = document.version;
      if (!await manager.ensureProjectIndex(document.uri) || document.version !== version) return undefined;
      const edits = await new PhpImportPasteProvider(manager.index, (uri) => versions.stateForUri(uri)?.composer?.psr4 ?? [])
        .provideDocumentPasteEdits(document, ranges, transfer);
      return await sourceUnchanged() ? edits : undefined;
    },
  };
  if (context.extensionMode === vscode.ExtensionMode.Test) register('phpCompanion._testPasteImportEdits', async (uri: vscode.Uri, text: string, position: vscode.Position, options?: { symbols?: PasteSymbol[]; aliases?: string[] }) => {
    const document = await vscode.workspace.openTextDocument(uri);
    const transfer = new vscode.DataTransfer();
    transfer.set('text/plain', new vscode.DataTransferItem(text));
    if (options?.symbols) transfer.set(PHP_IMPORT_METADATA_MIME, new vscode.DataTransferItem(options.symbols));
    if (options?.aliases) transfer.set('application/vnd.php-companion.test-aliases', new vscode.DataTransferItem([...options.aliases]));
    const edits = await (lazyPaste.provideDocumentPasteEdits as (document: vscode.TextDocument, ranges: readonly vscode.Range[],
      transfer: vscode.DataTransfer) => Promise<vscode.DocumentPasteEdit[] | undefined>)(document,
      [new vscode.Range(position, position)], transfer);
    return edits?.map((edit) => ({ text: edit.insertText, changes: edit.additionalEdit?.entries(), imports: edit.additionalEdit?.entries().flatMap(([, changes]) =>
      changes.map((change) => change.newText)) ?? [] }));
  });
  context.subscriptions.push(
    output, status, versions, diagnostics, new PhpCliDiagnostics(versions, output, isScratch), ...commands,
    vscode.languages.registerCodeActionsProvider(phpSelector, new NamespaceCodeActions(), { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.languages.registerCodeActionsProvider(phpSelector, new ImportClassCodeActions(), { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.languages.registerRenameProvider(phpSelector, lazyRename),
    vscode.languages.registerDocumentPasteEditProvider(phpSelector, lazyPaste, phpPasteMetadata),
    vscode.workspace.onWillRenameFiles((event) => {
      const files = event.files.filter((file) => file.oldUri.path.endsWith('.php') && file.newUri.path.endsWith('.php'));
      if (!files.length) return;
      const typeRenameKey = files.length === 1 ? fileRenameKey(files[0]!.oldUri, files[0]!.newUri) : undefined;
      const stagedTypeRename = typeRenameKey ? pendingTypeRenameEdits.get(typeRenameKey) : undefined;
      if (typeRenameKey && stagedTypeRename) {
        pendingTypeRenameEdits.delete(typeRenameKey);
        event.waitUntil(Promise.resolve(stagedTypeRename));
        return;
      }
      if (files.every((file) => delegatedSafeMoves.has(fileRenameKey(file.oldUri, file.newUri)))) return;
      if (!vscode.workspace.getConfiguration('phpCompanion', files[0]!.oldUri).get<boolean>('move.enabled', true)) return;
      const key = fileRenamesKey(files);
      const planning = (async (): Promise<vscode.WorkspaceEdit> => {
        try {
          await Promise.all(files.flatMap((file) => [versions.ensureForUri(file.oldUri), versions.ensureForUri(file.newUri)]));
          // Explorer moves wholly outside PSR-4 have no namespace contract to reconcile.
          // A move across the boundary still participates and must pass Safe Move checks. A
          // filename-only rename inside one namespace has no PHP namespace/reference work;
          // the normal PSR-4 filename diagnostic remains responsible for any mismatch.
          const managedFiles = files.filter((file) => {
            const mappings = versions.stateForUri(file.oldUri)?.composer?.psr4
              ?? versions.stateForUri(file.newUri)?.composer?.psr4 ?? [];
            const oldNamespace = resolvePsr4Namespace(file.oldUri.fsPath, mappings);
            const newNamespace = resolvePsr4Namespace(file.newUri.fsPath, mappings);
            return oldNamespace !== newNamespace && (oldNamespace !== undefined || newNamespace !== undefined);
          });
          if (!managedFiles.length) return new vscode.WorkspaceEdit();
          const snapshottedFiles = await Promise.all(managedFiles.map(async (file) => {
            const document = vscode.workspace.textDocuments.find((candidate) => candidate.uri.toString() === file.oldUri.toString());
            return { ...file, source: document?.getText() ?? new TextDecoder().decode(await vscode.workspace.fs.readFile(file.oldUri)) };
          }));
          if (vscode.workspace.getConfiguration('phpCompanion', files[0]!.oldUri).get<string>('indexing.mode', 'onDemand') === 'off') {
            throw new MoveError(t('safeMoveIndexingMode'));
          }
          if (selfLanguageServer) {
            // Freeze the exact source while the old path still exists, but do
            // not start an index inside VS Code's file-operation timeout. Reuse
            // an already-complete index when available; otherwise the
            // post-operation pipeline plans from this snapshot and rolls the
            // file operation back if no precise plan can be produced.
            try {
              const planned = await requestSafeMovePlan(snapshottedFiles, false, true);
              pendingServerSafeMoves.set(key, { files: snapshottedFiles, reconciliation: planned.reconciliation });
              // Put every proven edit in the Explorer transaction so native
              // undo/redo restores imports together with the file operation.
              const transaction = new vscode.WorkspaceEdit();
              for (const [uri, edits] of planned.edit.entries()) {
                const original = snapshottedFiles.find((file) => fileOperationUriKey(file.newUri) === fileOperationUriKey(uri));
                transaction.set(original?.oldUri ?? uri, edits);
              }
              return transaction;
            } catch (error) {
              pendingServerSafeMoves.set(key, { files: snapshottedFiles });
              output.info(`Safe Move deferred semantic planning until after the file operation: ${error instanceof Error ? error.message : String(error)}`);
            }
            return immediateNamespaceMoveEdit(snapshottedFiles.map((file) => ({
              ...file,
              source: vscode.workspace.textDocuments.find((document) => document.uri.toString() === file.oldUri.toString())?.getText() ?? file.source,
            })), versions, await moveParser());
          } else {
            const manager = await workspace();
            // Rebuild from the current files before every Explorer move. A prior
            // rename may have changed both URIs and namespaces since the last
            // on-demand index, so a cached "complete" index is not sufficient.
            await manager.refreshProjectIndexes(managedFiles.map((file) => file.oldUri));
            await buildMoveEdits(manager.index, managedFiles, (uri) => versions.stateForUri(uri)?.composer?.psr4 ?? []);
            pendingSafeMoves.set(key, describeMoveReconciliation(manager.index, managedFiles, (uri) => versions.stateForUri(uri)?.composer?.psr4 ?? []));
          }
          // The legacy in-process provider reconciles against the final result
          // because another PHP extension can own the initial file edit.
          return new vscode.WorkspaceEdit();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          output.warn(`Safe Move rejected: ${message}`);
          void vscode.window.showWarningMessage(error instanceof MoveError ? message : t('safeMoveFailed', message));
          throw error;
        }
      })();
      const settledPlanning = planning.then(() => undefined, () => undefined);
      pendingMovePlanning.set(key, settledPlanning);
      if (selfLanguageServer) void settledPlanning.then(() => watchForServerMove(key, files)).catch((error) => {
        output.warn(`Safe Move post-operation watcher failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      void settledPlanning.then(() => setTimeout(() => {
        if (pendingMovePlanning.get(key) === settledPlanning) {
          pendingMovePlanning.delete(key);
          pendingServerSafeMoves.delete(key);
        }
      }, 60_000));
      event.waitUntil(planning);
    }),
    vscode.workspace.onDidRenameFiles(async (event) => {
      const files = event.files.filter((file) => file.oldUri.path.endsWith('.php') && file.newUri.path.endsWith('.php'));
      if (!files.length) return;
      const key = fileRenamesKey(files);
      if (files.every((file) => delegatedSafeMoves.has(fileRenameKey(file.oldUri, file.newUri)))) return;
      const planning = pendingMovePlanning.get(key);
      if (planning) await planning;
      pendingMovePlanning.delete(key);
      if (await queueServerMoveReconciliation(key)) return;
      const reconciliation = pendingSafeMoves.get(key);
      pendingSafeMoves.delete(key);
      if (!reconciliation) return;
      movePipeline = movePipeline.then(async () => {
        const manager = await workspace();
        await manager.refreshProjectIndexes(files.map((file) => file.newUri));
        const edits = buildMoveReconciliationEdits(manager.index, reconciliation!);
        await applyMoveReconciliation(edits);
        await refreshMoveIndex(manager, files, edits);
      }).catch((error) => {
        const message = 'Safe Move completed the file operation, but could not reconcile namespace and references.';
        output.warn(`${message} ${error instanceof Error ? error.message : String(error)}`);
        void vscode.window.showWarningMessage(message);
      });
      await movePipeline;
    }),
    vscode.workspace.onDidOpenTextDocument((document) => {
      if (document.languageId === 'php' && !document.isUntitled) void versions.ensureForUri(document.uri);
    }),
  );
  output.info(`Activation registered in ${(performance.now() - started).toFixed(1)} ms; no workspace scan or PHP process was started.`);
  await languageServer;
  return integrations.api;
}

export function deactivate(): void {}
