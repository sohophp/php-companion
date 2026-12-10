#!/usr/bin/env node
import { enumMatchEdit } from './enumMatch.js';
import { isPhpStormMetadataPath, loadPhpStormMetadata } from './phpStormMetadata.js';
import { hasFollowingCallParenthesis, nextPhpTokenOffset } from './completionCallTrivia.js';
import { PhpSyntaxParser, type PhpParserPaths, type PreparedPhpDocument } from '@php-companion/parser';
import { SemanticWorkspace, completionIdentifierPrefix, completionMatchRank, quoteCompletionLiteral, type CallHierarchySymbol, type SemanticLocation, type SemanticUpdateResult, type PhpDeclarationNameCompletionContext, type PhpKeywordCompletionContext, type PhpInitializerCompletionKind, type TypeInfo, type TypeRename } from '@php-companion/semantic';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { BuiltinSnapshotService, type BuiltinDocument } from './builtinSnapshotService.js';
import { createHash } from 'node:crypto';
import { readFile as readFileCallback, stat as statCallback, type Dirent, type Stats } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import {
  CompletionItemKind,
  CompletionItemTag,
  InsertTextFormat,
  ResponseError,
  LSPErrorCodes,
  CodeActionKind,
  createConnection,
  DidChangeWatchedFilesNotification,
  DiagnosticTag,
  InlayHintKind,
  MarkupKind,
  DiagnosticSeverity,
  ProposedFeatures,
  SymbolKind,
  TextDocuments,
  TextDocumentSyncKind,
  type CallHierarchyItem,
  type CodeLens,
  type CodeAction,
  type CancellationToken,
  type CompletionItem,
  type Diagnostic,
  type DocumentLink,
  type InitializeResult,
  type InitializeParams,
  type Location,
  type Range,
  type SelectionRange,
  type TextEdit,
  type TypeHierarchyItem,
} from 'vscode-languageserver/node.js';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzePhpDocument, analyzePhpSemanticTokens, displayPhpParameter, PHP_SEMANTIC_TOKEN_MODIFIERS, PHP_SEMANTIC_TOKEN_TYPES } from './analysis.js';
import { diagnosticAttributeTarget, diagnosticCompatibilityReason, diagnosticDeprecatedKind, diagnosticLanguage, diagnosticMessage, type DiagnosticLanguage } from './diagnosticMessages.js';
import { codeActionTitle } from './codeActionMessages.js';
import { protocolMessage, type ProtocolMessageKey } from './protocolMessages.js';
import { progressMessage } from './progressMessages.js';
import { outputMessage, outputProviderSource } from './outputMessages.js';
import { semanticIndexCacheVersion } from './cacheVersion.js';
import { bcmathNumberDocumentUri, bcmathNumberPhpStub, filterClassesDocumentUri, filterClassesPhpStub, builtinDocumentUri, builtinPhpExtensionStub, builtinPhpStub, CONDITIONAL_PHP_FUNCTIONS, CONFIGURABLE_PHP_EXTENSIONS, APCU_FUNCTION_NAMES, APCU_KNOWN_CONSTANT_NAMES, CURL_KNOWN_CONSTANT_NAMES, GD_KNOWN_CONSTANT_NAMES, TOKENIZER_KNOWN_CONSTANT_NAMES, isBuiltinDocumentUri, isSyntaxAvailable, normalizeApcuRuntimeFacts, normalizeCurlRuntimeFacts, normalizeGdRuntimeFacts, normalizeTokenizerRuntimeFacts, normalizeIntlCharRuntimeConstants, normalizeMbOnigurumaVersion, normalizeMysqliRuntimeFacts, normalizeOpenSslRuntimeFacts, normalizePcreRuntimeConstants, normalizeSysvMsgRuntimeConstants, normalizePosixRuntimeConstants, normalizePdoRuntimeFacts, normalizePgsqlRuntimeFacts, normalizeRedisRuntimeFacts, normalizeImagickRuntimeFacts, normalizeSocketsRuntimeFacts, normalizeSodiumRuntimeFacts, normalizeXslRuntimeFacts, normalizeZipRuntimeFacts, normalizeZlibRuntimeFacts, parseBuiltinDocumentUri, pdoDriverDocumentUri, pdoDriverPhpStub, randomClassesDocumentUri, randomClassesPhpStub, SUPPORTED_PHP_VERSIONS, type ApcuRuntimeFacts, type ConditionalPhpFunction, type ConfigurablePhpExtension, type CurlRuntimeFacts, type GdRuntimeFacts, type TokenizerRuntimeFacts, type IntlCharRuntimeConstants, type MysqliRuntimeFacts, type OpenSslRuntimeFacts, type PcreRuntimeConstants, type SysvMsgRuntimeConstants, type PosixRuntimeConstants, type PdoRuntimeFacts, type PgsqlRuntimeFacts, type RedisRuntimeFacts, type ImagickRuntimeFacts, type SocketsRuntimeFacts, type SodiumRuntimeFacts, type SupportedPhpVersion, type XslRuntimeFacts, type ZipRuntimeFacts, type ZlibRuntimeFacts } from '@php-companion/language-spec';
import { normalizeGetrusageRuntimeFacts, type GetrusageRuntimeFacts } from '@php-companion/language-spec';
import { normalizeReadlineLib } from '@php-companion/language-spec';
import { normalizePcntlRuntimeFacts, type PcntlRuntimeFacts } from '@php-companion/language-spec';
import { DEFAULT_INDEX_LIMITS, PendingChanges, createSourceCandidateSummary, indexComposerSources, sourceCandidateSummaryDecision,
  type ProjectIndexLimits, type IndexProgress } from '@php-companion/index';
import { createEditPlan, isValidPhpIdentifier } from '@php-companion/refactor';
import { allPsr4Mappings, discoverComposerRoots, findComposerRoot, loadComposerProject, loadGeneratedClassmap, allAutoloadPaths, projectAutoloadPaths, isAutoloadPathExcluded, isWorkspaceIndexPathExcluded, resolvePsr0Class, resolvePsr4Class, resolvePsr4Namespaces,
  collectMapping, type ComposerProject, type Psr4Mapping } from '@php-companion/project';
import { symfonyPhpParameterReferenceAt, symfonyPhpParameterReferencePrefixAt, symfonyPhpParameterReferences, symfonyPhpServiceReferenceAt, symfonyPhpServiceReferencePrefixAt, symfonyPhpServiceReferences, symfonyRouteCallAt, symfonyRouteParameterCallAt, symfonyRouteNameText, symfonyXmlParameterReferenceAt, symfonyXmlParameterReferencePrefixAt, symfonyXmlParameterReferences, symfonyXmlServiceReferenceAt, symfonyXmlServiceReferencePrefixAt, symfonyXmlServiceReferences, symfonyYamlParameterReferenceAt, symfonyYamlParameterReferencePrefixAt, symfonyYamlParameterReferences, symfonyYamlRouteControllerAt, symfonyYamlServiceReferenceAt, symfonyYamlServiceReferencePrefixAt, symfonyYamlServiceReferences, type SymfonyRouteCall, type SymfonyRouteParameterCall, resolveSymfonyAutowireTypes, symfonyAutowireServiceIdAt, symfonyAutowireServiceIdReferences, type SymfonyAutowireResolution, type SymfonyCompiledMethodArgumentFact, type SymfonyCompiledPropertyArgumentFact, type SymfonyServiceFact } from '@php-companion/framework-symfony';
import { symfonyPhpParameterDeclarations, symfonyXmlParameterDeclarations, symfonyYamlParameterDeclarations } from '@php-companion/framework-symfony';
import { doctrineQueryMethodFacts, type DoctrineAssociationPropertyFact, type DoctrineMethodFact, type DoctrineRepositoryLookupFact } from '@php-companion/framework-doctrine';
import { INTEROP_PROTOCOL_VERSION, mergeControllerContexts, type ControllerContextPayload, type ControllerTemplateContext, type PhpInteropType, type SerializedPhpType } from '@php-companion/interop';
import { SEMANTIC_PROVIDER_DOCUMENT_LIMITS, isSemanticProviderDescriptor, semanticFacts, type SemanticFactsContribution, type SemanticProviderDescriptor,
  type ExternalContainerParameterFact, type ExternalEventDispatchFact, type ExternalEventSubscriptionFact, type SemanticProviderDocument, type SemanticProviderProjectType } from '@php-companion/semantic-provider';
import { runSemanticProvider, type SemanticProviderContext, type SemanticProviderRunResult } from '@php-companion/semantic-provider-host';
import { isRouteProviderDescriptor, type RouteFact, type RouteFactsContribution, type RouteProviderDescriptor, type RouteProviderDocument } from '@php-companion/route-provider';
import { runRouteProvider } from '@php-companion/route-provider-host';
import { analyzeProjectPhpFileFacts, compressCachedProjectPhpFile, compressCachedSourceDeclaration, createCachedProjectPhpFile, decompressCachedProjectPhpFile,
  restoreCachedProjectPhpFile, restoreCachedSourceDeclaration, type ProjectPhpFileFacts } from './projectFacts.js';
import { CallableFactCache } from './callableFactsCache.js';
import { CandidateWorkers, type PreparedCandidate, type PreparedCandidateRestore } from './candidateWorkers.js';
import { ReferenceDependencyEvidence, referenceDependencyEvidenceMatches, referenceSourceHash, type ReferenceDependencyRead } from './referenceDependencyEvidence.js';
import { captureReferenceInputSnapshot } from './referenceInputSnapshot.js';
import { referenceCandidateEvidenceMatches, skippedCandidateEvidenceMatches, type SkippedCandidateStamp } from './referenceCandidateEvidence.js';
import { captureReferenceEngineIdentity, type ReferenceEngineInputs } from './referenceEngineIdentity.js';
import { ReferenceResultStore, type ReferenceLocation, type ReferenceResultProof } from './referenceResultStore.js';
import { portableCandidatePaths, type CandidatePaths } from './portableCandidatePaths.js';
import { disposeSourceStatWorkers, SourceStatBatches } from './sourceStatBatches.js';

declare const __PHP_COMPANION_ENGINE_BUILD__: string;

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);
let openDocumentPathRevision = 0;
const completionDocumentIdentities = new WeakMap<TextDocument, number>();
let nextCompletionDocumentIdentity = 0;
let parserPromise: Promise<PhpSyntaxParser> | undefined;
let workspaceRoots: string[] = [];
const composerRootChecks = new Map<string, Promise<void>>();
type ComposerSourceRoot = { root: string; directory: string };
const detachedComposerSources = new Map<string, ComposerSourceRoot[]>();
const detachedComposerChecks = new Map<string, Promise<void>>();
let trustedWorkspace = false;
let cliDiagnostics = false;
let cliDiagnosticIndex: Promise<void> | undefined;
let clientDiagnosticLanguage: DiagnosticLanguage = 'en';
let workspaceFolderRoots: string[] = [];
let workspaceFolderLocations: Array<{ uri: string; path: string; physicalPath?: string }> = [];
let indexingGeneration = 0;
let activeIndexing: Promise<void> | undefined;
const indexedUrisByRoot = new Map<string, Set<string>>();
const retainedClosedDocumentsByRoot = new Map<string, Map<string, true>>();
const pendingDocumentClosesByRoot = new Map<string, Set<Promise<void>>>();
const MAX_RETAINED_CLOSED_DOCUMENTS_PER_ROOT = 256;
const projectIndexedUrisByRoot = new Map<string, Set<string>>();
const projectMappingsByRoot = new Map<string, Psr4Mapping[]>();
const composerProjectsByRoot = new Map<string, Promise<ComposerProject | undefined>>();
type TypeNameCatalog = { names: Map<string, string[]>; sortedNames: string[]; complete: boolean };
const typeNameCatalogsByRoot = new Map<string, Promise<TypeNameCatalog>>();
const typeNameSearchesByRoot = new Map<string, Map<string, string[]>>();
const projectShortTypeSearchesByRoot = new Map<string, Map<string, string[]>>();
const nonPsr4TypeSearchesByRoot = new Map<string, Map<string, { paths: string[]; complete: boolean }>>();
const classmapNamespacePathsByRoot = new Map<string, Map<string, { epoch: number; paths: string[]; complete: boolean }>>();
const classmapNamespaceResultsByRoot = new Map<string, Map<string, { epoch: number; workspace: SemanticWorkspace;
  names: string[]; complete: boolean }>>();
const typeNameSearchEpochsByRoot = new Map<string, number>();
const composerDisabledExtensionsByRoot = new Map<string, ConfigurablePhpExtension[]>();
const builtinUriByRoot = new Map<string, string>();
const semanticWorkspaces = new Map<string, Promise<SemanticWorkspace>>();
const referenceDependencyEvidence = new WeakMap<SemanticWorkspace, ReferenceDependencyEvidence>();
type AssignedReceiverMethod = { owner: string; method: string };
const candidateReceiverMethods = new Map<string, AssignedReceiverMethod[]>();
const candidateReceiverMethodsByUri = new Map<string, Map<string, AssignedReceiverMethod[]>>();
const completeRoots = new Set<string>();
const projectCompleteRoots = new Set<string>();
const referenceSourceReadyRoots = new Map<string, number>();
const referenceLightSummaries = new Map<string, { epoch: number; entries: Map<string, { hash: string; summary: ReturnType<typeof createSourceCandidateSummary> }> }>();
interface ReferenceSourcePreparation {
  epoch: number;
  files: number;
  total: number;
  ready: Promise<boolean>;
  finish: (ready: boolean) => void;
}
const referenceSourcePreparations = new Map<string, ReferenceSourcePreparation>();
const adoptedReferenceSourcePreparations = new Map<string, ReferenceSourcePreparation>();
let referenceSourceWorkers: CandidateWorkers | undefined;
const projectCompleteWaiters = new Map<string, Set<() => void>>();
const plannedSafeMovePaths = new Map<string, number>();
const interopContextsByRoot = new Map<string, Map<string, ControllerTemplateContext[]>>();
const doctrineMethodsByRoot = new Map<string, Map<string, DoctrineMethodFact[]>>();
const doctrinePropertiesByRoot = new Map<string, Map<string, DoctrineAssociationPropertyFact[]>>();
const doctrineRepositoryLookupsByRoot = new Map<string, Map<string, DoctrineRepositoryLookupFact[]>>();

function mergedDoctrineMethods(files: Map<string, DoctrineMethodFact[]> | undefined): DoctrineMethodFact[] {
  const unique = new Map<string, DoctrineMethodFact>();
  for (const fact of [...(files?.values() ?? [])].flat()) {
    const key = JSON.stringify([fact.ownerFqcn.toLowerCase(), fact.name.toLowerCase(), fact.returnType, Boolean(fact.static),
      fact.returnTypeTemplates ?? [], fact.receiverTypeTemplates ?? [], Boolean(fact.defaultArgumentsOnly)]);
    if (!unique.has(key)) unique.set(key, fact);
  }
  return [...unique.values()];
}
const symfonyServiceCatalogByRoot = new Map<string, Map<string, SymfonyServiceFact[]>>();
const symfonyParameterCatalogByRoot = new Map<string, ExternalContainerParameterFact[]>();
const symfonyServiceConfigPathsByRoot = new Map<string, Set<string>>();
const symfonyServiceInputPathsByRoot = new Map<string, { paths: Set<string>; complete: boolean }>();
const symfonyCompiledMethodArgumentsByRoot = new Map<string, SymfonyCompiledMethodArgumentFact[]>();
const symfonyCompiledPropertyArgumentsByRoot = new Map<string, SymfonyCompiledPropertyArgumentFact[]>();
const symfonyContainerRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
const externalSymfonyEventsByRoot = new Map<string, { providerId: string; inputSignature: string;
  subscriptions: ExternalEventSubscriptionFact[]; dispatches: ExternalEventDispatchFact[] }>();
type RootSemanticProviderChannel = 'container' | 'events';
interface RootSemanticProviderRevisions { container: number; events: number }
const semanticProviderRevisionsByRoot = new Map<string, RootSemanticProviderRevisions>();
const genericSemanticProviderRevisionsByRoot = new Map<string, Map<string, number>>();
interface ControllerContextProviderRevisions { full: number; uris: Map<string, number> }
const controllerContextProviderRevisionsByRoot = new Map<string, ControllerContextProviderRevisions>();
const callableFactCachesByRoot = new Map<string, CallableFactCache>();
const callableFactCommitTimers = new Map<string, ReturnType<typeof setTimeout>>();
const callableFactCommitChains = new Map<string, Promise<void>>();
let targetPhpVersion: SupportedPhpVersion = '8.5';
let shuttingDown = false;
const builtinRefreshesByRoot = new Map<string, Promise<void>>();
const targetPhpVersionsByRoot = new Map<string, SupportedPhpVersion>();

function phpVersionForRoot(root?: string): SupportedPhpVersion {
  if (!root) return targetPhpVersion;
  const project = [...targetPhpVersionsByRoot.keys()].filter((candidate) => pathWithin(candidate, root))
    .sort((left, right) => right.length - left.length)[0];
  return project ? targetPhpVersionsByRoot.get(project) ?? targetPhpVersion : targetPhpVersion;
}

function phpVersionForUri(uri: string): SupportedPhpVersion { return phpVersionForRoot(rootForUri(uri)); }
function setTargetPhpVersions(value: unknown, fallback: unknown): void {
  if (typeof fallback === 'string' && (SUPPORTED_PHP_VERSIONS as readonly string[]).includes(fallback)) {
    targetPhpVersion = fallback as SupportedPhpVersion;
  }
  targetPhpVersionsByRoot.clear();
  if (!Array.isArray(value)) return;
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const candidate = entry as { uri?: unknown; version?: unknown };
    if (typeof candidate.uri !== 'string' || typeof candidate.version !== 'string'
      || !(SUPPORTED_PHP_VERSIONS as readonly string[]).includes(candidate.version)) continue;
    const path = pathForUri(candidate.uri);
    if (path && workspaceFolderRoots.some((folder) => pathWithin(folder, path))) {
      targetPhpVersionsByRoot.set(path, candidate.version as SupportedPhpVersion);
    }
  }
}
let indexingMode: 'off' | 'onDemand' | 'progressive' | 'experimental' = 'experimental';
let referenceMemoryBudgetMiB = 1536;
let cacheDirectory: string | undefined;
let indexLimits: ProjectIndexLimits = DEFAULT_INDEX_LIMITS;
let testMode = false;
let testPortableTypeSearch = false;
let versionedDiagnostics = false;
// Give a burst of incremental changes time to arrive before CPU-bound analysis.
const diagnosticEditCoalesceMs = 25;
// Related open files share the edit coalescing window so navigation and
// diagnostics converge without a second, longer debounce after a declaration edit.
const relatedDiagnosticRefreshMs = diagnosticEditCoalesceMs;
const relatedDiagnosticRefreshes = new Map<string, { timer: ReturnType<typeof setTimeout>; editedUris: Set<string>; priorityNames: Set<string> }>();
const lastPublishedDiagnostics = new Map<string, { document: TextDocument; version: number; serialized: string }>();
const testPauseNextQueries = new Set<string>();
const testPausedQueries = new Map<string, () => void>();
const testQueryDurations = new Map<string, number[]>();
let testCopyImportEvidence: unknown;
let experimentalReferenceClosure = false;
let experimentalReferenceSourceOnly = false;
function referenceSourceMode(): boolean {
  return indexingMode === 'progressive' || indexingMode === 'experimental' && experimentalReferenceSourceOnly;
}
let referenceRipgrepMode: 'off' | 'system' | 'path' | 'portable' = 'off';
const candidatePathSearches = new WeakMap<ComposerProject, Map<string, CandidatePaths>>();
let testDisablePersistentReferences = false;
let supportsWorkDoneProgress = false;
let semanticProviders: SemanticProviderDescriptor[] = [];
let configuredSemanticProviders: SemanticProviderDescriptor[] = [];
let bundledSemanticProviders: SemanticProviderDescriptor[] = [];
let routeProviders: RouteProviderDescriptor[] = [];
let configuredRouteProviders: RouteProviderDescriptor[] = [];
let bundledRouteProviders: RouteProviderDescriptor[] = [];
let routeProviderGeneration = 0;
let routeProviderCacheRevision = 0;
const routeProviderCacheByRoot = new Map<string, Map<string, { signature: string; complete: boolean; routes: readonly RouteFact[];
  inputUris?: readonly string[]; inputDirectoryUris?: readonly string[]; inputEvidenceComplete?: boolean }>>();
const routeProviderInputsByRoot = new Map<string, { revision: number; files: Set<string>; directories: Set<string>; complete: boolean }>();
let containerFactsRevision = 0;
const completeContainerFactsByRoot = new Map<string, { revision: number; generation: number }>();
function invalidateContainerFacts(): void { containerFactsRevision += 1; completeContainerFactsByRoot.clear(); }
let frameworkDocumentSnapshots = new Map<string, SemanticProviderDocument>();
let frameworkDocumentSnapshotsComplete = true;
const compactFunctionDocumentUris = new Set<string>();
let disabledDiagnosticCodes = new Set<string>();
type DiagnosticLevel = 'error' | 'warning' | 'information' | 'hint' | 'off';
let diagnosticSeverityOverrides = new Map<string, DiagnosticLevel>();

function beginRootSemanticProviderRequest(root: string, channel: RootSemanticProviderChannel): number {
  const revisions = semanticProviderRevisionsByRoot.get(root) ?? { container: 0, events: 0 };
  revisions[channel] += 1; semanticProviderRevisionsByRoot.set(root, revisions); return revisions[channel];
}

function isCurrentRootSemanticProviderRequest(root: string, channel: RootSemanticProviderChannel, revision: number): boolean {
  return semanticProviderRevisionsByRoot.get(root)?.[channel] === revision;
}

function beginGenericSemanticProviderRequest(root: string, providerId: string): number {
  const revisions = genericSemanticProviderRevisionsByRoot.get(root) ?? new Map<string, number>();
  const key = providerId.toLowerCase(); const revision = (revisions.get(key) ?? 0) + 1;
  revisions.set(key, revision); genericSemanticProviderRevisionsByRoot.set(root, revisions); return revision;
}

function isCurrentGenericSemanticProviderRequest(root: string, providerId: string, revision: number): boolean {
  return genericSemanticProviderRevisionsByRoot.get(root)?.get(providerId.toLowerCase()) === revision;
}

type ControllerContextProviderRequest =
  | { kind: 'full'; full: number; uris: Map<string, number> }
  | { kind: 'scoped'; full: number; uris: Map<string, number> };
type ControllerContextProviderCommitScope =
  | { kind: 'full'; staleUris: ReadonlySet<string> }
  | { kind: 'scoped'; currentUris: ReadonlySet<string> };

function controllerContextProviderRevisions(root: string): ControllerContextProviderRevisions {
  const current = controllerContextProviderRevisionsByRoot.get(root) ?? { full: 0, uris: new Map<string, number>() };
  controllerContextProviderRevisionsByRoot.set(root, current); return current;
}

function beginControllerContextProviderRequest(root: string, scopes?: readonly { uri: string }[]): ControllerContextProviderRequest {
  const revisions = controllerContextProviderRevisions(root);
  if (!scopes) {
    revisions.full += 1;
    return { kind: 'full', full: revisions.full, uris: new Map(revisions.uris) };
  }
  const uris = new Map<string, number>();
  for (const { uri } of scopes) {
    const revision = (revisions.uris.get(uri) ?? 0) + 1;
    revisions.uris.set(uri, revision); uris.set(uri, revision);
  }
  return { kind: 'scoped', full: revisions.full, uris };
}

function controllerContextProviderCommitScope(root: string,
  request: ControllerContextProviderRequest): ControllerContextProviderCommitScope | undefined {
  const revisions = controllerContextProviderRevisionsByRoot.get(root);
  if (!revisions || revisions.full !== request.full) return undefined;
  if (request.kind === 'full') {
    const staleUris = new Set<string>();
    for (const [uri, revision] of revisions.uris) if (request.uris.get(uri) !== revision) staleUris.add(uri);
    return { kind: 'full', staleUris };
  }
  return { kind: 'scoped', currentUris: new Set([...request.uris]
    .filter(([uri, revision]) => revisions.uris.get(uri) === revision).map(([uri]) => uri)) };
}

function invalidateSemanticProviderRequests(): void {
  for (const revisions of semanticProviderRevisionsByRoot.values()) { revisions.container += 1; revisions.events += 1; }
  for (const revisions of genericSemanticProviderRevisionsByRoot.values()) {
    for (const [providerId, revision] of revisions) revisions.set(providerId, revision + 1);
  }
  for (const revisions of controllerContextProviderRevisionsByRoot.values()) revisions.full += 1;
}

const workspaceIndexExclusions = new Map<string, NonNullable<ComposerProject['workspaceIndexExclusions']>>();

function setWorkspaceIndexExclusions(value: unknown): void {
  workspaceIndexExclusions.clear();
  if (!Array.isArray(value)) return;
  for (const item of value) {
    if (!item || typeof item.uri !== 'string' || !Array.isArray(item.patterns)) continue;
    const folder = workspaceFolderLocations.find(location => location.uri === item.uri);
    const patterns = item.patterns.filter((pattern: unknown): pattern is string =>
      typeof pattern === 'string' && pattern.trim() !== '');
    if (folder && patterns.length) workspaceIndexExclusions.set(folder.path, { root: folder.path, patterns });
  }
}

function composerProjectForRoot(root: string): Promise<ComposerProject | undefined> {
  let project = composerProjectsByRoot.get(root);
  if (!project) {
    project = loadComposerProject(root)
      .then((loaded) => {
        if (loaded && workspaceIndexExclusions.size) {
          const folder = workspaceFolderForPath(workspaceAliasPath(root));
          const policy = folder && workspaceIndexExclusions.get(folder);
          if (policy) loaded.workspaceIndexExclusions = policy;
        }
        connection.console.info(outputMessage(clientDiagnosticLanguage, 'composerSnapshotLoaded', root));
        return loaded;
      })
      .catch((error) => { composerProjectsByRoot.delete(root); throw error; });
    composerProjectsByRoot.set(root, project);
  }
  return project;
}

function invalidateComposerProject(root: string): void {
  composerProjectsByRoot.delete(root); projectMappingsByRoot.delete(root); invalidateTypeNameSearch(root);
}

function invalidateTypeNameSearch(root: string): void {
  typeNameCatalogsByRoot.delete(root); typeNameCatalogsByRoot.delete(`${root}\0project`);
  typeNameSearchesByRoot.delete(root); projectShortTypeSearchesByRoot.delete(root); nonPsr4TypeSearchesByRoot.delete(root);
  classmapNamespacePathsByRoot.delete(root);
  classmapNamespaceResultsByRoot.delete(root);
  typeNameSearchEpochsByRoot.set(root, (typeNameSearchEpochsByRoot.get(root) ?? 0) + 1);
}
interface DetectedPhpRuntime {
  executable: string;
  version: string;
  versionId: number;
  sapi: string;
  loadedExtensions: string[];
  availableFunctions?: string[];
  readlineLib?: string;
  intlCharConstants?: IntlCharRuntimeConstants;
  intlCalendarFieldCount?: number;
  intlCurrencyAccountingAvailable?: boolean;
  zipRuntime?: ZipRuntimeFacts;
  zlibRuntime?: ZlibRuntimeFacts;
  socketsRuntime?: SocketsRuntimeFacts;
  pcntlRuntime?: PcntlRuntimeFacts;
  pgsqlRuntime?: PgsqlRuntimeFacts;
  xslRuntime?: XslRuntimeFacts;
  redisRuntime?: RedisRuntimeFacts;
  imagickRuntime?: ImagickRuntimeFacts;
  curlRuntime?: CurlRuntimeFacts;
  gdRuntime?: GdRuntimeFacts;
  tokenizerRuntime?: TokenizerRuntimeFacts;
  apcuRuntime?: ApcuRuntimeFacts;
  openSslRuntime?: OpenSslRuntimeFacts;
  mysqliRuntime?: MysqliRuntimeFacts;
  pdoRuntime?: PdoRuntimeFacts;
  sodiumRuntime?: SodiumRuntimeFacts;
  pcreRuntime?: PcreRuntimeConstants;
  sysvMsgConstants?: SysvMsgRuntimeConstants;
  posixConstants?: PosixRuntimeConstants;
  mbOnigurumaVersion?: string;
  getrusageRuntime?: GetrusageRuntimeFacts;
  loadedConfigurationFile?: string;
  scannedConfigurationFiles: string[];
}
interface ConfiguredExtensionAvailability {
  path: string;
  disabledExtensions: ConfigurablePhpExtension[];
  runtimeMissingExtensions: ConfigurablePhpExtension[];
  runtime?: DetectedPhpRuntime;
}
type DiagnosticPhpRuntime = Pick<DetectedPhpRuntime, 'executable' | 'version' | 'versionId' | 'sapi' | 'loadedConfigurationFile'>;
let configuredExtensionAvailability: ConfiguredExtensionAvailability[] = [];
interface PhpExtensionSymbolCatalog {
  types: Map<string, Set<ConfigurablePhpExtension>>;
  functions: Map<string, Set<ConfigurablePhpExtension>>;
  constants: Map<string, Set<ConfigurablePhpExtension>>;
}
const phpExtensionSymbolCatalogs = new Map<SupportedPhpVersion, Promise<PhpExtensionSymbolCatalog>>();

function knownDisabledExtensions(value: unknown): ConfigurablePhpExtension[] {
  const known = new Set<string>(CONFIGURABLE_PHP_EXTENSIONS);
  return [...new Set((Array.isArray(value) ? value : []).filter((item): item is ConfigurablePhpExtension => typeof item === 'string' && known.has(item)))].sort();
}

function detectedPhpRuntime(value: unknown, root: string): DetectedPhpRuntime | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Record<string, unknown>;
  const loadedExtensions = Array.isArray(candidate.loadedExtensions) && candidate.loadedExtensions.every((item) => typeof item === 'string')
    ? [...new Set(candidate.loadedExtensions.map((item) => item.toLowerCase()))].sort() : undefined;
  const availableFunctions = candidate.availableFunctions === undefined ? undefined
    : Array.isArray(candidate.availableFunctions) && candidate.availableFunctions.every((item) => typeof item === 'string')
      ? [...new Set(candidate.availableFunctions.map((item) => item.toLowerCase()))].sort() : undefined;
  const readlineLib = candidate.readlineLib === undefined ? undefined : normalizeReadlineLib(candidate.readlineLib);
  const intlCharConstants = candidate.intlCharConstants === undefined ? undefined
    : normalizeIntlCharRuntimeConstants(candidate.intlCharConstants);
  const intlCalendarFieldCount = candidate.intlCalendarFieldCount;
  const intlCurrencyAccountingAvailable = candidate.intlCurrencyAccountingAvailable;
  const zipRuntime = candidate.zipRuntime === undefined ? undefined : normalizeZipRuntimeFacts(candidate.zipRuntime);
  const zlibRuntime = candidate.zlibRuntime === undefined ? undefined : normalizeZlibRuntimeFacts(candidate.zlibRuntime);
  const socketsRuntime = candidate.socketsRuntime === undefined ? undefined : normalizeSocketsRuntimeFacts(candidate.socketsRuntime);
  const pcntlRuntime = candidate.pcntlRuntime === undefined ? undefined : normalizePcntlRuntimeFacts(candidate.pcntlRuntime);
  const pgsqlRuntime = candidate.pgsqlRuntime === undefined ? undefined : normalizePgsqlRuntimeFacts(candidate.pgsqlRuntime);
  const xslRuntime = candidate.xslRuntime === undefined ? undefined : normalizeXslRuntimeFacts(candidate.xslRuntime);
  const redisRuntime = candidate.redisRuntime === undefined ? undefined : normalizeRedisRuntimeFacts(candidate.redisRuntime);
  const imagickRuntime = candidate.imagickRuntime === undefined ? undefined : normalizeImagickRuntimeFacts(candidate.imagickRuntime);
  const curlRuntime = candidate.curlRuntime === undefined ? undefined : normalizeCurlRuntimeFacts(candidate.curlRuntime);
  const gdRuntime = candidate.gdRuntime === undefined ? undefined : normalizeGdRuntimeFacts(candidate.gdRuntime);
  const tokenizerRuntime = candidate.tokenizerRuntime === undefined ? undefined : normalizeTokenizerRuntimeFacts(candidate.tokenizerRuntime);
  const apcuRuntime = candidate.apcuRuntime === undefined ? undefined : normalizeApcuRuntimeFacts(candidate.apcuRuntime);
  const openSslRuntime = candidate.openSslRuntime === undefined ? undefined : normalizeOpenSslRuntimeFacts(candidate.openSslRuntime);
  const mysqliRuntime = candidate.mysqliRuntime === undefined ? undefined : normalizeMysqliRuntimeFacts(candidate.mysqliRuntime);
  const pdoRuntime = candidate.pdoRuntime === undefined ? undefined : normalizePdoRuntimeFacts(candidate.pdoRuntime);
  const sodiumRuntime = candidate.sodiumRuntime === undefined ? undefined : normalizeSodiumRuntimeFacts(candidate.sodiumRuntime);
  const posixConstants = candidate.posixConstants === undefined ? undefined : normalizePosixRuntimeConstants(candidate.posixConstants);
  const sysvMsgConstants = candidate.sysvMsgConstants === undefined ? undefined : normalizeSysvMsgRuntimeConstants(candidate.sysvMsgConstants);
  const pcreRuntime = candidate.pcreRuntime === undefined ? undefined : normalizePcreRuntimeConstants(candidate.pcreRuntime);
  const mbOnigurumaVersion = normalizeMbOnigurumaVersion(candidate.mbOnigurumaVersion);
  const getrusageRuntime = candidate.getrusageRuntime === undefined ? undefined : normalizeGetrusageRuntimeFacts(candidate.getrusageRuntime);
  const scannedConfigurationFiles = Array.isArray(candidate.scannedConfigurationFiles) && candidate.scannedConfigurationFiles.every((item) => typeof item === 'string')
    ? [...new Set(candidate.scannedConfigurationFiles)] : undefined;
  const version = typeof candidate.version === 'string' ? candidate.version : undefined;
  const versionId = typeof candidate.versionId === 'number' ? candidate.versionId : undefined;
  const versionMatch = version ? /^(\d+)\.(\d+)\.(\d+)/.exec(version) : null;
  if (typeof candidate.executable !== 'string' || candidate.executable === '' || candidate.executable.length > 32_768
    || !version || !versionMatch || version.length > 64 || !version.startsWith(`${phpVersionForRoot(root)}.`)
    || versionId === undefined || !Number.isSafeInteger(versionId) || versionId < 1
    || Math.floor(versionId / 10_000) !== Number(versionMatch[1])
    || Math.floor(versionId / 100) % 100 !== Number(versionMatch[2])
    || versionId % 100 !== Number(versionMatch[3])
    || typeof candidate.sapi !== 'string' || candidate.sapi === '' || candidate.sapi.length > 128
    || !loadedExtensions || loadedExtensions.length > 4_096 || !loadedExtensions.includes('core')
    || loadedExtensions.some((extension) => extension === '' || extension.length > 256)
    || (candidate.availableFunctions !== undefined && (!availableFunctions || availableFunctions.length > 256
      || availableFunctions.some((name) => name === '' || name.length > 128)))
    || (candidate.readlineLib !== undefined && (!readlineLib || !loadedExtensions.includes('readline')))
    || (candidate.intlCharConstants !== undefined && (!intlCharConstants || !loadedExtensions.includes('intl')))
    || (intlCalendarFieldCount !== undefined && (!Number.isSafeInteger(intlCalendarFieldCount)
      || (intlCalendarFieldCount as number) < 1 || (intlCalendarFieldCount as number) > 1_000
      || !loadedExtensions.includes('intl')))
    || (intlCurrencyAccountingAvailable !== undefined && (typeof intlCurrencyAccountingAvailable !== 'boolean'
      || !loadedExtensions.includes('intl')))
    || (candidate.zipRuntime !== undefined && (!zipRuntime || !loadedExtensions.includes('zip')))
    || (candidate.zlibRuntime !== undefined && (!zlibRuntime || !loadedExtensions.includes('zlib')))
    || (candidate.socketsRuntime !== undefined && (!socketsRuntime || !loadedExtensions.includes('sockets')))
    || (candidate.pcntlRuntime !== undefined && (!pcntlRuntime || !loadedExtensions.includes('pcntl')))
    || (candidate.pgsqlRuntime !== undefined && (!pgsqlRuntime || !loadedExtensions.includes('pgsql')))
    || (candidate.xslRuntime !== undefined && (!xslRuntime || !loadedExtensions.includes('xsl')))
    || (candidate.redisRuntime !== undefined && (!redisRuntime || !loadedExtensions.includes('redis')))
    || (candidate.imagickRuntime !== undefined && (!imagickRuntime || !loadedExtensions.includes('imagick')))
    || (candidate.curlRuntime !== undefined && (!curlRuntime || !loadedExtensions.includes('curl')))
    || (candidate.gdRuntime !== undefined && (!gdRuntime || !loadedExtensions.includes('gd')))
    || (candidate.tokenizerRuntime !== undefined && (!tokenizerRuntime || !loadedExtensions.includes('tokenizer')))
    || (candidate.apcuRuntime !== undefined && (!apcuRuntime || !loadedExtensions.includes('apcu')))
    || (candidate.openSslRuntime !== undefined && (!openSslRuntime || !loadedExtensions.includes('openssl')))
    || (candidate.mysqliRuntime !== undefined && (!mysqliRuntime || !loadedExtensions.includes('mysqli')))
    || (candidate.pdoRuntime !== undefined && (!pdoRuntime || !loadedExtensions.includes('pdo')
      || Object.keys(pdoRuntime.classes).some((name) => !loadedExtensions.includes(`pdo_${name.slice('Pdo\\'.length).toLowerCase()}`))))
    || (candidate.sodiumRuntime !== undefined && (!sodiumRuntime || !loadedExtensions.includes('sodium')))
    || (candidate.posixConstants !== undefined && (!posixConstants || !loadedExtensions.includes('posix')))
    || (candidate.sysvMsgConstants !== undefined && (!sysvMsgConstants || !loadedExtensions.includes('sysvmsg')))
    || (candidate.pcreRuntime !== undefined && (!pcreRuntime || !loadedExtensions.includes('pcre')))
    || (candidate.getrusageRuntime !== undefined && !getrusageRuntime)
    || (candidate.mbOnigurumaVersion !== undefined && (!mbOnigurumaVersion || !loadedExtensions.includes('mbstring')))
    || !scannedConfigurationFiles || scannedConfigurationFiles.length > 4_096
    || scannedConfigurationFiles.some((file) => file.length > 32_768)
    || !(candidate.loadedConfigurationFile === undefined || typeof candidate.loadedConfigurationFile === 'string')
    || (typeof candidate.loadedConfigurationFile === 'string' && candidate.loadedConfigurationFile.length > 32_768)) return undefined;
  return {
    executable: candidate.executable, version, versionId, sapi: candidate.sapi,
    loadedExtensions, scannedConfigurationFiles,
    ...(availableFunctions ? { availableFunctions } : {}),
    ...(readlineLib ? { readlineLib } : {}),
    ...(intlCharConstants && Object.keys(intlCharConstants).length ? { intlCharConstants } : {}),
    ...(intlCalendarFieldCount !== undefined ? { intlCalendarFieldCount: intlCalendarFieldCount as number } : {}),
    ...(intlCurrencyAccountingAvailable !== undefined ? { intlCurrencyAccountingAvailable: intlCurrencyAccountingAvailable as boolean } : {}),
    ...(zipRuntime ? { zipRuntime } : {}),
    ...(zlibRuntime ? { zlibRuntime } : {}),
    ...(socketsRuntime ? { socketsRuntime } : {}),
    ...(pcntlRuntime ? { pcntlRuntime } : {}),
    ...(pgsqlRuntime ? { pgsqlRuntime } : {}),
    ...(xslRuntime ? { xslRuntime } : {}),
    ...(redisRuntime ? { redisRuntime } : {}),
    ...(imagickRuntime ? { imagickRuntime } : {}),
    ...(curlRuntime ? { curlRuntime } : {}),
    ...(gdRuntime ? { gdRuntime } : {}),
    ...(tokenizerRuntime ? { tokenizerRuntime } : {}),
    ...(apcuRuntime ? { apcuRuntime } : {}),
    ...(openSslRuntime ? { openSslRuntime } : {}),
    ...(mysqliRuntime ? { mysqliRuntime } : {}),
    ...(pdoRuntime ? { pdoRuntime } : {}),
    ...(sodiumRuntime ? { sodiumRuntime } : {}),
    ...(pcreRuntime ? { pcreRuntime } : {}),
    ...(sysvMsgConstants ? { sysvMsgConstants } : {}),
    ...(posixConstants ? { posixConstants } : {}),
    ...(mbOnigurumaVersion ? { mbOnigurumaVersion } : {}),
    ...(getrusageRuntime ? { getrusageRuntime } : {}),
    ...(typeof candidate.loadedConfigurationFile === 'string' && candidate.loadedConfigurationFile ? { loadedConfigurationFile: candidate.loadedConfigurationFile } : {}),
  };
}

function setConfiguredExtensionAvailability(value: unknown): void {
  if (!Array.isArray(value)) return;
  configuredExtensionAvailability = value.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return [];
    const candidate = entry as { uri?: unknown; disabledExtensions?: unknown; runtime?: unknown };
    const path = typeof candidate.uri === 'string' ? pathForUri(candidate.uri) : undefined;
    if (!path) return [];
    const runtime = detectedPhpRuntime(candidate.runtime, path);
    const loaded = new Set(runtime?.loadedExtensions ?? []);
    const runtimeMissingExtensions = runtime ? CONFIGURABLE_PHP_EXTENSIONS.filter((extension) => !loaded.has(extension)) : [];
    return [{ path, disabledExtensions: knownDisabledExtensions(candidate.disabledExtensions), runtimeMissingExtensions, ...(runtime ? { runtime } : {}) }];
  });
}

function configuredExtensionEntryForRoot(root: string): ConfiguredExtensionAvailability | undefined {
  return configuredExtensionAvailability.filter((entry) => pathWithin(entry.path, root))
    .sort((left, right) => right.path.length - left.path.length)[0];
}

function phpEnvironmentSignatureForRoot(root: string): string {
  return JSON.stringify([phpVersionForRoot(root), configuredExtensionEntryForRoot(root)]);
}

function configuredDisabledExtensionsForRoot(root: string): ConfigurablePhpExtension[] {
  return configuredExtensionEntryForRoot(root)?.disabledExtensions ?? [];
}

function disabledExtensionsForRoot(root: string): ConfigurablePhpExtension[] {
  const configured = configuredExtensionEntryForRoot(root);
  return [...new Set([...(configured?.disabledExtensions ?? []), ...(configured?.runtimeMissingExtensions ?? []), ...(composerDisabledExtensionsByRoot.get(root) ?? [])])].sort();
}

function unavailableFunctionsForRoot(root: string): ConditionalPhpFunction[] {
  const runtime = configuredExtensionEntryForRoot(root)?.runtime;
  if (!runtime?.availableFunctions) return [];
  return CONDITIONAL_PHP_FUNCTIONS.filter((name) => {
    const extension = name === 'curl_upkeep' ? 'curl' : name === 'intltz_get_iana_id' ? 'intl'
      : name === 'readline_list_history' ? 'readline'
      : name === 'sys_getloadavg' || name === 'strptime' || name === 'ftok' ? 'standard'
        : name.startsWith('mhash') ? 'hash' : 'gd';
    return runtime.loadedExtensions.includes(extension) && !runtime.availableFunctions?.includes(name);
  });
}

function disabledExtensionReason(root: string, extension: ConfigurablePhpExtension): {
  source: string; setting: boolean; composer: boolean; runtime: boolean; detectedRuntime?: DiagnosticPhpRuntime;
} {
  const configured = configuredExtensionEntryForRoot(root);
  const setting = configuredDisabledExtensionsForRoot(root).includes(extension);
  const composer = composerDisabledExtensionsByRoot.get(root)?.includes(extension) === true;
  const runtime = configured?.runtimeMissingExtensions.includes(extension) === true;
  const sources = [
    ...(setting ? ['the phpCompanion.disabledExtensions workspace setting'] : []),
    ...(composer ? ['Composer platform configuration'] : []),
    ...(runtime && configured?.runtime ? [`the detected PHP ${configured.runtime.version} ${configured.runtime.sapi} runtime (${configured.runtime.executable})`] : []),
  ];
  return {
    source: sources.join(', '), setting, composer, runtime,
    ...(runtime && configured?.runtime ? { detectedRuntime: {
      executable: configured.runtime.executable, version: configured.runtime.version,
      versionId: configured.runtime.versionId, sapi: configured.runtime.sapi,
      ...(configured.runtime.loadedConfigurationFile ? { loadedConfigurationFile: configured.runtime.loadedConfigurationFile } : {}),
    } } : {}),
  };
}

function phpExtensionSymbolCatalog(version: SupportedPhpVersion): Promise<PhpExtensionSymbolCatalog> {
  let catalog = phpExtensionSymbolCatalogs.get(version);
  if (catalog) return catalog;
  catalog = parser().then((syntaxParser) => {
    const workspace = new SemanticWorkspace(syntaxParser);
    const extensionByUri = new Map<string, ConfigurablePhpExtension>();
    for (const extension of CONFIGURABLE_PHP_EXTENSIONS) {
      const uri = `php-companion-extension:/${extension}.php`;
      extensionByUri.set(uri, extension);
      workspace.update(uri, `<?php\n${builtinPhpExtensionStub(version, extension)}`);
    }
    const bcmathNumber = bcmathNumberPhpStub(version);
    if (bcmathNumber) {
      const uri = 'php-companion-extension:/bcmath-number.php';
      extensionByUri.set(uri, 'bcmath');
      workspace.update(uri, bcmathNumber);
    }
    const filterClasses = filterClassesPhpStub(version);
    if (filterClasses) {
      const uri = 'php-companion-extension:/filter-classes.php';
      extensionByUri.set(uri, 'filter');
      workspace.update(uri, filterClasses);
    }
    const result: PhpExtensionSymbolCatalog = { types: new Map(), functions: new Map(), constants: new Map() };
    const add = (target: Map<string, Set<ConfigurablePhpExtension>>, key: string, uri: string): void => {
      const extension = extensionByUri.get(uri); if (!extension) return;
      const owners = target.get(key) ?? new Set<ConfigurablePhpExtension>(); owners.add(extension); target.set(key, owners);
    };
    for (const item of workspace.workspaceTypes()) add(result.types, item.fqcn.toLowerCase(), item.uri);
    for (const item of workspace.workspaceFunctions()) add(result.functions, item.fqcn.toLowerCase(), item.uri);
    for (const item of workspace.workspaceConstants()) add(result.constants, item.fqcn, item.uri);
    for (const name of CURL_KNOWN_CONSTANT_NAMES) add(result.constants, name, 'php-companion-extension:/curl.php');
    for (const name of GD_KNOWN_CONSTANT_NAMES) add(result.constants, name, 'php-companion-extension:/gd.php');
    for (const name of TOKENIZER_KNOWN_CONSTANT_NAMES) add(result.constants, name, 'php-companion-extension:/tokenizer.php');
    for (const name of APCU_KNOWN_CONSTANT_NAMES) add(result.constants, name, 'php-companion-extension:/apcu.php');
    for (const name of APCU_FUNCTION_NAMES) add(result.functions, name, 'php-companion-extension:/apcu.php');
    workspace.dispose();
    return result;
  });
  phpExtensionSymbolCatalogs.set(version, catalog);
  return catalog;
}

let builtinWorkTail: Promise<void> = Promise.resolve();
function runBuiltinWork(work: () => void | Promise<void>): Promise<void> {
  // Serialize builtin preparation and let queued protocol messages run before
  // and after each root's snapshot installation.
  const pending = builtinWorkTail.then(async () => {
    if (shuttingDown) return;
    await yieldToEventLoop();
    if (shuttingDown) return;
    await work();
    await yieldToEventLoop();
  });
  // The caller still receives an error; other roots must remain schedulable.
  builtinWorkTail = pending.catch(() => {});
  return pending;
}

async function refreshBuiltinForRoot(root: string): Promise<void> {
  const pending = builtinRefreshesByRoot.get(root);
  if (pending) return pending;
  const refresh = (async (): Promise<void> => {
    // Give the next queued protocol message a turn before expensive root work.
    await yieldToEventLoop();
    await yieldToEventLoop();
    if (shuttingDown) return;
    const workspace = await semanticForRoot(root);
    if (shuttingDown) return;
    await runBuiltinWork(() => updateBuiltinForRoot(workspace, root));
  })().finally(() => {
    if (builtinRefreshesByRoot.get(root) === refresh) builtinRefreshesByRoot.delete(root);
  });
  builtinRefreshesByRoot.set(root, refresh);
  return refresh;
}

function builtinOptionsForRoot(root: string): NonNullable<Parameters<typeof builtinDocumentUri>[1]>
  & { disabledExtensions: ReturnType<typeof disabledExtensionsForRoot> } {
  const disabledExtensions = disabledExtensionsForRoot(root);
  const unavailableFunctions = unavailableFunctionsForRoot(root);
  const readlineLib = configuredExtensionEntryForRoot(root)?.runtime?.readlineLib;
  const intlCharConstants = configuredExtensionEntryForRoot(root)?.runtime?.intlCharConstants;
  const intlCalendarFieldCount = configuredExtensionEntryForRoot(root)?.runtime?.intlCalendarFieldCount;
  const intlCurrencyAccountingAvailable = configuredExtensionEntryForRoot(root)?.runtime?.intlCurrencyAccountingAvailable;
  const zipRuntime = configuredExtensionEntryForRoot(root)?.runtime?.zipRuntime;
  const zlibRuntime = configuredExtensionEntryForRoot(root)?.runtime?.zlibRuntime;
  const socketsRuntime = configuredExtensionEntryForRoot(root)?.runtime?.socketsRuntime;
  const pcntlRuntime = configuredExtensionEntryForRoot(root)?.runtime?.pcntlRuntime;
  const pgsqlRuntime = configuredExtensionEntryForRoot(root)?.runtime?.pgsqlRuntime;
  const xslRuntime = configuredExtensionEntryForRoot(root)?.runtime?.xslRuntime;
  const redisRuntime = configuredExtensionEntryForRoot(root)?.runtime?.redisRuntime;
  const imagickRuntime = configuredExtensionEntryForRoot(root)?.runtime?.imagickRuntime;
  const curlRuntime = configuredExtensionEntryForRoot(root)?.runtime?.curlRuntime;
  const gdRuntime = configuredExtensionEntryForRoot(root)?.runtime?.gdRuntime;
  const tokenizerRuntime = configuredExtensionEntryForRoot(root)?.runtime?.tokenizerRuntime;
  const apcuRuntime = configuredExtensionEntryForRoot(root)?.runtime?.apcuRuntime;
  const openSslRuntime = configuredExtensionEntryForRoot(root)?.runtime?.openSslRuntime;
  const mysqliRuntime = configuredExtensionEntryForRoot(root)?.runtime?.mysqliRuntime;
  const pdoRuntime = configuredExtensionEntryForRoot(root)?.runtime?.pdoRuntime;
  const sodiumRuntime = configuredExtensionEntryForRoot(root)?.runtime?.sodiumRuntime;
  const pcreRuntime = configuredExtensionEntryForRoot(root)?.runtime?.pcreRuntime;
  const sysvMsgConstants = configuredExtensionEntryForRoot(root)?.runtime?.sysvMsgConstants;
  const posixConstants = configuredExtensionEntryForRoot(root)?.runtime?.posixConstants;
  const mbOnigurumaVersion = configuredExtensionEntryForRoot(root)?.runtime?.mbOnigurumaVersion;
  const getrusageRuntime = configuredExtensionEntryForRoot(root)?.runtime?.getrusageRuntime;
  return { disabledExtensions, unavailableFunctions, readlineLib, intlCharConstants, intlCalendarFieldCount, intlCurrencyAccountingAvailable, zipRuntime, zlibRuntime, socketsRuntime, pcntlRuntime, pgsqlRuntime, xslRuntime, redisRuntime, imagickRuntime, curlRuntime, gdRuntime, tokenizerRuntime, apcuRuntime, openSslRuntime, mysqliRuntime, pdoRuntime, sodiumRuntime, pcreRuntime, sysvMsgConstants, posixConstants, mbOnigurumaVersion, getrusageRuntime };
}
function builtinPlanForRoot(root: string): { version: SupportedPhpVersion; uri: string; documents: BuiltinDocument[] } {
  const { disabledExtensions, unavailableFunctions, readlineLib, intlCharConstants, intlCalendarFieldCount, intlCurrencyAccountingAvailable, zipRuntime, zlibRuntime, socketsRuntime, pcntlRuntime, pgsqlRuntime, xslRuntime, redisRuntime, imagickRuntime, curlRuntime, gdRuntime, tokenizerRuntime, apcuRuntime, openSslRuntime, mysqliRuntime, pdoRuntime, sodiumRuntime, pcreRuntime, sysvMsgConstants, posixConstants, mbOnigurumaVersion, getrusageRuntime } = builtinOptionsForRoot(root);
  const version = phpVersionForRoot(root);
  const uri = builtinDocumentUri(version, { disabledExtensions, unavailableFunctions, readlineLib, intlCharConstants, intlCalendarFieldCount, intlCurrencyAccountingAvailable, zipRuntime, zlibRuntime, socketsRuntime, pcntlRuntime, pgsqlRuntime, xslRuntime, redisRuntime, imagickRuntime, curlRuntime, gdRuntime, tokenizerRuntime, apcuRuntime, openSslRuntime, mysqliRuntime, pdoRuntime, sodiumRuntime, pcreRuntime, sysvMsgConstants, posixConstants, mbOnigurumaVersion, getrusageRuntime });
  const documents: BuiltinDocument[] = [{ uri, source: builtinPhpStub(version, { disabledExtensions, unavailableFunctions, readlineLib, intlCharConstants, intlCalendarFieldCount, intlCurrencyAccountingAvailable, zipRuntime, zlibRuntime, socketsRuntime, pcntlRuntime, pgsqlRuntime, xslRuntime, redisRuntime, imagickRuntime, curlRuntime, gdRuntime, tokenizerRuntime, apcuRuntime, openSslRuntime, mysqliRuntime, pdoRuntime, sodiumRuntime, pcreRuntime, sysvMsgConstants, posixConstants, mbOnigurumaVersion, getrusageRuntime }) }];
  const bcmathNumber = bcmathNumberPhpStub(version, { disabledExtensions });
  if (bcmathNumber) documents.push({ uri: bcmathNumberDocumentUri(version, { disabledExtensions }), source: bcmathNumber });
  const pdoDrivers = disabledExtensions.includes('pdo') ? '' : pdoDriverPhpStub(version, pdoRuntime);
  if (pdoDrivers) documents.push({ uri: pdoDriverDocumentUri(version, { disabledExtensions, pdoRuntime }), source: pdoDrivers });
  const randomClasses = randomClassesPhpStub(version);
  if (randomClasses) documents.push({ uri: randomClassesDocumentUri(version), source: randomClasses });
  const filterClasses = filterClassesPhpStub(version, { disabledExtensions });
  if (filterClasses) documents.push({ uri: filterClassesDocumentUri(version, { disabledExtensions }), source: filterClasses });
  return { version, uri, documents };
}
function installBuiltinDocuments(workspace: SemanticWorkspace, documents: BuiltinDocument[], prepared: PreparedPhpDocument[] | undefined): void {
  for (const [index, document] of documents.entries()) {
    const facts = prepared?.[index];
    if (facts) workspace.updatePrepared(document.uri, document.source, facts);
    else workspace.update(document.uri, document.source);
  }
}
async function updateBuiltinForRoot(workspace: SemanticWorkspace, root: string): Promise<void> {
  if (shuttingDown) return;
  const plan = builtinPlanForRoot(root);
  if (builtinUriByRoot.get(root) === plan.uri) { workspace.setTargetPhpVersion(plan.version); return; }
  const snapshots = await builtinSnapshotService.prepare(plan.version, plan.documents);
  if (shuttingDown) return;
  if (builtinDocumentUri(phpVersionForRoot(root), builtinOptionsForRoot(root)) !== plan.uri)
    return updateBuiltinForRoot(workspace, root);
  workspace.setTargetPhpVersion(plan.version);
  const previous = builtinUriByRoot.get(root);
  if (previous) {
    workspace.remove(previous);
    const snapshot = parseBuiltinDocumentUri(previous);
    if (snapshot) {
      workspace.remove(bcmathNumberDocumentUri(snapshot.version, { disabledExtensions: snapshot.disabledExtensions }));
      workspace.remove(pdoDriverDocumentUri(snapshot.version, { disabledExtensions: snapshot.disabledExtensions, pdoRuntime: snapshot.pdoRuntime }));
      workspace.remove(randomClassesDocumentUri(snapshot.version));
      workspace.remove(filterClassesDocumentUri(snapshot.version, { disabledExtensions: snapshot.disabledExtensions }));
    }
  }
  installBuiltinDocuments(workspace, plan.documents, snapshots);
  builtinUriByRoot.set(root, plan.uri);
}
async function initializeLooseBuiltin(workspace: SemanticWorkspace): Promise<void> {
  const version = targetPhpVersion;
  const documents: BuiltinDocument[] = [{ uri: builtinDocumentUri(version), source: builtinPhpStub(version) }];
  const bcmathNumber = bcmathNumberPhpStub(version);
  if (bcmathNumber) documents.push({ uri: bcmathNumberDocumentUri(version), source: bcmathNumber });
  const randomClasses = randomClassesPhpStub(version);
  if (randomClasses) documents.push({ uri: randomClassesDocumentUri(version), source: randomClasses });
  const filterClasses = filterClassesPhpStub(version);
  if (filterClasses) documents.push({ uri: filterClassesDocumentUri(version), source: filterClasses });
  const snapshots = await builtinSnapshotService.prepare(version, documents);
  if (shuttingDown) return;
  if (version !== targetPhpVersion) return initializeLooseBuiltin(workspace);
  workspace.setTargetPhpVersion(version);
  installBuiltinDocuments(workspace, documents, snapshots);
}

function setDisabledDiagnosticCodes(value: unknown): void {
  disabledDiagnosticCodes = new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
}

function setDiagnosticSeverityOverrides(value: unknown): void {
  const levels = new Set<DiagnosticLevel>(['error', 'warning', 'information', 'hint', 'off']);
  diagnosticSeverityOverrides = new Map(Object.entries(value && typeof value === 'object' && !Array.isArray(value) ? value : {})
    .filter((entry): entry is [string, DiagnosticLevel] => levels.has(entry[1] as DiagnosticLevel)));
}

function acceptedSemanticProviders(value: unknown, source: 'configured' | 'bundled'): SemanticProviderDescriptor[] {
  const reserved = new Set(['symfony', 'doctrine']); const seen = new Set<string>(); const accepted: SemanticProviderDescriptor[] = [];
  for (const candidate of Array.isArray(value) ? value : []) {
    if (!isSemanticProviderDescriptor(candidate)) { connection.console.warn(outputMessage(clientDiagnosticLanguage, 'invalidSemanticProvider', outputProviderSource(clientDiagnosticLanguage, source))); continue; }
    if (reserved.has(candidate.providerId.toLowerCase())) { connection.console.warn(outputMessage(clientDiagnosticLanguage, 'reservedSemanticProvider', outputProviderSource(clientDiagnosticLanguage, source), candidate.providerId)); continue; }
    if (seen.has(candidate.providerId.toLowerCase())) { connection.console.warn(outputMessage(clientDiagnosticLanguage, 'duplicateSemanticProvider', outputProviderSource(clientDiagnosticLanguage, source), candidate.providerId)); continue; }
    if (source === 'configured' && (candidate.replacesContainerServices || candidate.replacesEventRelations)) {
      connection.console.warn(outputMessage(clientDiagnosticLanguage, 'configuredSymfonyCapability', candidate.providerId));
      seen.add(candidate.providerId.toLowerCase()); accepted.push({ ...candidate, replacesContainerServices: false, replacesEventRelations: false }); continue;
    }
    seen.add(candidate.providerId.toLowerCase()); accepted.push(candidate);
  }
  return accepted;
}
function rebuildSemanticProviders(): void {
  invalidateContainerFacts();
  const bundledIds = new Set(bundledSemanticProviders.map((provider) => provider.providerId.toLowerCase()));
  semanticProviders = [...bundledSemanticProviders, ...configuredSemanticProviders.filter((provider) => {
    if (!bundledIds.has(provider.providerId.toLowerCase())) return true;
    connection.console.warn(outputMessage(clientDiagnosticLanguage, 'bundledSemanticIdentity', provider.providerId)); return false;
  })];
}
function setConfiguredSemanticProviders(value: unknown): void {
  configuredSemanticProviders = acceptedSemanticProviders(value, 'configured'); rebuildSemanticProviders();
}
function setBundledSemanticProviders(value: unknown): void {
  bundledSemanticProviders = acceptedSemanticProviders(value, 'bundled'); rebuildSemanticProviders();
}

function setFrameworkDocumentSnapshots(value: unknown): boolean {
  const payload = value as { complete?: unknown; documents?: unknown } | undefined;
  if (!payload || typeof payload.complete !== 'boolean' || !Array.isArray(payload.documents)) return false;
  const next = new Map<string, SemanticProviderDocument>(); let characters = 0;
  for (const candidate of payload.documents) {
    const document = candidate as Partial<SemanticProviderDocument> | null;
    if (!document || !['yaml', 'xml'].includes(document.languageId ?? '') || typeof document.uri !== 'string' || document.uri.length > 32_768
      || typeof document.source !== 'string' || document.source.length > 1_000_000 || typeof document.snapshotVersion !== 'string'
      || document.snapshotVersion.length > 128 || next.size >= 128 || (characters += document.source.length) > 8 * 1024 * 1024) return false;
    const path = pathForUri(document.uri); if (!path || !workspaceFolderRoots.some((root) => pathWithin(root, path))) return false;
    next.set(document.uri, document as SemanticProviderDocument);
  }
  frameworkDocumentSnapshots = next; frameworkDocumentSnapshotsComplete = payload.complete;
  invalidateRouteProviderCache(); invalidateContainerFacts();
  // Every running request captured the replaced snapshot or container revision.
  // Cancel now rather than waiting for its periodic freshness check.
  for (const abortController of pendingSemanticProviderRuns.keys()) abortController.abort();
  for (const task of containerProviderTasks.values()) task.abortController.abort();
  return true;
}

const routeSnapshotUnavailableRoots = new Set<string>();
const routeSnapshotLatestQueryByRoot = new Map<string, number>();
let routeSnapshotQuerySequence = 0;

function publishRouteSnapshotStatus(root: string, unavailable: boolean): void {
  if (routeSnapshotUnavailableRoots.has(root) === unavailable) return;
  if (unavailable) routeSnapshotUnavailableRoots.add(root);
  else routeSnapshotUnavailableRoots.delete(root);
  void connection.sendNotification('phpCompanion/symfonyRouteStatus', { rootUri: indexedUriForPath(root, root), available: !unavailable });
}

function invalidateRouteProviderCache(root?: string): void {
  routeProviderCacheRevision++;
  for (const affected of routeSnapshotUnavailableRoots) if (!root || root === affected) publishRouteSnapshotStatus(affected, false);
  if (root) routeSnapshotLatestQueryByRoot.delete(root); else routeSnapshotLatestQueryByRoot.clear();
  if (root) routeProviderCacheByRoot.delete(root);
  else routeProviderCacheByRoot.clear();
  // Keep the previous inventory only as a hint for live imported documents.
  // Its old revision cannot serve as current reference input evidence.
}

function phpPathMayAffectSymfonyRoutes(root: string, path: string): boolean {
  const local = relative(root, path).split(sep).join('/').toLowerCase();
  return local === 'src/kernel.php' || local === 'app/appkernel.php' || local === 'config/bundles.php'
    || /^(?:app\/)?config\/(?:.+\/)?routes?\.php$/u.test(local)
    || /^config\/routes\/.+\.php$/u.test(local);
}

function phpSourceMayAffectSymfonyRoutes(source: string | undefined): boolean {
  return source !== undefined && (/\bRoute\b/u.test(source) || /\bconfigureRoutes\b/u.test(source)
    || /\bRoutingConfigurator\b/u.test(source));
}

function routeProviderPathIsInput(root: string, path: string): boolean {
  const inputs = routeProviderInputsByRoot.get(root);
  if (inputs?.files.has(resolve(path)) || [...(inputs?.directories ?? [])].some(directory => pathWithin(directory, path))) return true;
  // A snapshot may have been cached while another provider is still running,
  // before the combined input inventory has been published.
  for (const cached of routeProviderCacheByRoot.get(root)?.values() ?? []) {
    for (const uri of cached.inputUris ?? []) {
      try { if (sameFilesystemPath(fileURLToPath(uri), path)) return true; } catch { /* Unusable input evidence is not a path match. */ }
    }
    for (const uri of cached.inputDirectoryUris ?? []) {
      try { if (pathWithin(fileURLToPath(uri), path)) return true; } catch { /* Unusable input evidence is not a path match. */ }
    }
  }
  return false;
}

function routeContributionHasLocalInputs(root: string, contribution: RouteFactsContribution): boolean {
  if (contribution.inputEvidenceComplete !== true || !contribution.inputUris || !contribution.inputDirectoryUris) return false;
  const uris = [...contribution.inputUris, ...contribution.inputDirectoryUris];
  if (!uris.length) return false;
  try { return uris.every(uri => pathWithin(root, fileURLToPath(uri))); } catch { return false; }
}

function phpDocumentMayAffectSymfonyRoutes(root: string, uri: string, ...sources: Array<string | undefined>): boolean {
  const path = pathForUri(uri);
  return Boolean(path && (phpPathMayAffectSymfonyRoutes(root, path) || routeProviderPathIsInput(root, path)))
    || sources.some(phpSourceMayAffectSymfonyRoutes);
}

function acceptedRouteProviders(value: unknown, source: string): RouteProviderDescriptor[] {
  const seen = new Set<string>(); const accepted: RouteProviderDescriptor[] = [];
  for (const candidate of Array.isArray(value) ? value : []) {
    if (!isRouteProviderDescriptor(candidate)) { connection.console.warn(outputMessage(clientDiagnosticLanguage, 'invalidRouteProvider', outputProviderSource(clientDiagnosticLanguage, source))); continue; }
    const key = candidate.providerId.toLowerCase();
    if (seen.has(key)) { connection.console.warn(outputMessage(clientDiagnosticLanguage, 'duplicateRouteProvider', outputProviderSource(clientDiagnosticLanguage, source), candidate.providerId)); continue; }
    seen.add(key); accepted.push(candidate);
  }
  return accepted;
}
function rebuildRouteProviders(): void {
  const bundledIds = new Set(bundledRouteProviders.map((provider) => provider.providerId.toLowerCase()));
  routeProviders = [...bundledRouteProviders, ...configuredRouteProviders.filter((provider) => {
    if (!bundledIds.has(provider.providerId.toLowerCase())) return true;
    connection.console.warn(outputMessage(clientDiagnosticLanguage, 'bundledRouteIdentity', provider.providerId)); return false;
  })];
}
function setConfiguredRouteProviders(value: unknown): void {
  configuredRouteProviders = acceptedRouteProviders(value, 'configured'); rebuildRouteProviders(); invalidateRouteProviderCache();
}
function setBundledRouteProviders(value: unknown): void {
  bundledRouteProviders = acceptedRouteProviders(value, 'bundled'); rebuildRouteProviders(); invalidateRouteProviderCache();
}

function semanticProviderDocuments(root: string): { complete: boolean; documents: SemanticProviderDocument[] } {
  const candidates = documents.all().filter((document) => document.languageId === 'php')
    .filter((document) => { const path = pathForUri(document.uri); return path !== undefined && pathWithin(root, path); })
    .sort((left, right) => left.uri.localeCompare(right.uri));
  const snapshots: SemanticProviderDocument[] = [...frameworkDocumentSnapshots.values()].filter((document) => {
    const path = pathForUri(document.uri); return path !== undefined && pathWithin(root, path);
  }); let characters = snapshots.reduce((sum, document) => sum + document.source.length, 0);
  if (!frameworkDocumentSnapshotsComplete || snapshots.length > SEMANTIC_PROVIDER_DOCUMENT_LIMITS.count || characters > SEMANTIC_PROVIDER_DOCUMENT_LIMITS.totalCharacters) return { complete: false, documents: [] };
  for (const document of candidates) {
    const source = document.getText();
    if (source.length > SEMANTIC_PROVIDER_DOCUMENT_LIMITS.perDocumentCharacters || snapshots.length >= SEMANTIC_PROVIDER_DOCUMENT_LIMITS.count || characters + source.length > SEMANTIC_PROVIDER_DOCUMENT_LIMITS.totalCharacters) return { complete: false, documents: [] };
    characters += source.length; snapshots.push({ uri: document.uri, languageId: document.languageId as 'php' | 'yaml' | 'xml', source, snapshotVersion: String(document.version) });
  }
  return { complete: true, documents: snapshots };
}

function controllerContextScopedDocuments(root: string,
  scopes: readonly { uri: string; source: string; snapshotVersion: string }[]): { complete: boolean; documents: SemanticProviderDocument[] } {
  if (!frameworkDocumentSnapshotsComplete) return { complete: false, documents: [] };
  const snapshots = new Map<string, SemanticProviderDocument>();
  for (const document of frameworkDocumentSnapshots.values()) {
    const path = pathForUri(document.uri);
    if (document.languageId === 'php' && path && pathWithin(root, path) && mayDeclareCompactFunction(document.source)) {
      snapshots.set(document.uri, document);
    }
  }
  for (const document of documents.all()) {
    const path = pathForUri(document.uri);
    if (document.languageId === 'php' && path && pathWithin(root, path) && mayDeclareCompactFunction(document.getText())) {
      snapshots.set(document.uri, { uri: document.uri, languageId: 'php', source: document.getText(), snapshotVersion: String(document.version) });
    }
  }
  for (const scope of scopes) snapshots.set(scope.uri, { ...scope, languageId: 'php' });
  const result = [...snapshots.values()];
  return result.length <= SEMANTIC_PROVIDER_DOCUMENT_LIMITS.count && result.reduce((sum, document) => sum + document.source.length, 0) <= SEMANTIC_PROVIDER_DOCUMENT_LIMITS.totalCharacters
    && result.every((document) => document.source.length <= SEMANTIC_PROVIDER_DOCUMENT_LIMITS.perDocumentCharacters)
    ? { complete: true, documents: result } : { complete: false, documents: [] };
}

async function semanticProviderProjectTypes(root: string, workspace: SemanticWorkspace,
  effectiveMethodsFor = new Set<string>()): Promise<{ complete: boolean; projectTypes: SemanticProviderProjectType[] }> {
  const projectTypes: SemanticProviderProjectType[] = []; let characters = 0;
  const projectUris = projectIndexedUrisByRoot.get(root);
  const dependencyRoots = (await composerProjectForRoot(root))?.dependencies.map((dependency) => dependency.root) ?? [];
  for (const type of workspace.workspaceTypes()) {
    const path = pathForUri(type.uri); if (!path || !pathWithin(root, path)) continue;
    if (projectUris && !projectUris.has(type.uri)
      && (!documents.get(type.uri) || dependencyRoots.some((dependencyRoot) => pathWithin(dependencyRoot, path)))) continue;
    // An on-demand workspace may not yet have a complete project URI set.
    // Hydrated Composer dependencies still must not be sent as project types.
    if (!projectUris && dependencyRoots.some((dependencyRoot) => pathWithin(dependencyRoot, path))) continue;
    characters += type.fqcn.length + type.uri.length + path.length;
    if (projectTypes.length >= 100_000 || characters > 16 * 1024 * 1024) return { complete: false, projectTypes: [] };
    const includeMethods = effectiveMethodsFor.has(type.fqcn.toLowerCase());
    const methods = includeMethods ? [...workspace.publicInstanceMethods(type.fqcn), ...workspace.publicStaticMethods(type.fqcn)].map((method) => ({
      name: method.name, fqcn: method.fqcn, static: method.static, uri: method.uri, start: method.start, end: method.end,
      ...(method.declarationFqcn ? { declarationFqcn: method.declarationFqcn } : {}),
      ...(method.declarationName ? { declarationName: method.declarationName } : {}),
      ...(method.typeScopeFqcn ? { typeScopeFqcn: method.typeScopeFqcn } : {}),
    })) : undefined;
    const directParentFqcn = workspace.directParentClass(type.fqcn);
    projectTypes.push({ fqcn: type.fqcn, kind: type.kind, abstract: type.abstract, path, uri: type.uri, start: type.start, end: type.end,
      ...(directParentFqcn ? { directParentFqcn } : {}),
      ...(includeMethods ? {
        supertypes: workspace.isSubtype(type.fqcn, 'Symfony\\Component\\EventDispatcher\\EventSubscriberInterface')
          ? ['Symfony\\Component\\EventDispatcher\\EventSubscriberInterface'] : [],
        effectiveMethods: methods,
      } : {}) });
  }
  return { complete: true, projectTypes };
}

function applyExternalContainerFacts(root: string, workspace: SemanticWorkspace, contribution: SemanticFactsContribution): boolean {
  if (!contribution.containerServices || !contribution.containerMethodArguments || !contribution.containerPropertyArguments || !contribution.containerConfigurationUris) return false;
  const catalog = new Map<string, SymfonyServiceFact[]>();
  for (const service of contribution.containerServices) {
    const registrationUri = workspaceUriAlias(service.registrationUri);
    catalog.set(registrationUri,
      [...(catalog.get(registrationUri) ?? []), { ...service, registrationUri } as SymfonyServiceFact]);
  }
  symfonyServiceCatalogByRoot.set(root, catalog);
  symfonyParameterCatalogByRoot.set(root, (contribution.containerParameters ?? []).map((parameter) =>
    ({ ...parameter, uri: workspaceUriAlias(parameter.uri) })));
  symfonyCompiledMethodArgumentsByRoot.set(root, [...contribution.containerMethodArguments]);
  symfonyCompiledPropertyArgumentsByRoot.set(root, [...contribution.containerPropertyArguments]);
  const paths = contribution.containerConfigurationUris.flatMap((uri) => { try { return [resolve(fileURLToPath(uri))]; } catch { return []; } });
  symfonyServiceConfigPathsByRoot.set(root, new Set(paths));
  const inputs = contribution.containerInputUris?.flatMap((uri) => { try { return [resolve(fileURLToPath(uri))]; } catch { return []; } });
  if (inputs) symfonyServiceInputPathsByRoot.set(root,
    { paths: new Set(inputs), complete: contribution.containerInputEvidenceComplete === true });
  else symfonyServiceInputPathsByRoot.delete(root);
  workspace.removeExternalFacts('symfony'); workspace.replaceExternalFacts(contribution); return true;
}

function clearContainerFacts(root: string, workspace: SemanticWorkspace, providerId?: string): void {
  completeContainerFactsByRoot.delete(root);
  symfonyServiceCatalogByRoot.delete(root);
  symfonyParameterCatalogByRoot.delete(root);
  symfonyServiceConfigPathsByRoot.delete(root);
  symfonyServiceInputPathsByRoot.delete(root);
  symfonyCompiledMethodArgumentsByRoot.delete(root);
  symfonyCompiledPropertyArgumentsByRoot.delete(root);
  workspace.removeExternalFacts('symfony');
  if (providerId) workspace.removeExternalFacts(providerId);
}

const pendingSemanticProviderRuns = new Map<AbortController, Promise<SemanticProviderRunResult>>();

async function runCurrentSemanticProvider(descriptor: SemanticProviderDescriptor, context: SemanticProviderContext,
  current: () => boolean): Promise<SemanticProviderRunResult> {
  const abortController = new AbortController();
  const continues = (): boolean => !shuttingDown && current();
  if (!continues()) abortController.abort();
  const monitor = setInterval(() => { if (!continues()) abortController.abort(); }, 25);
  const pending = runSemanticProvider(descriptor, context, { signal: abortController.signal });
  pendingSemanticProviderRuns.set(abortController, pending);
  try { return await pending; }
  finally { clearInterval(monitor); pendingSemanticProviderRuns.delete(abortController); }
}

interface ContainerProviderTask {
  inputRevision: number;
  generation: number;
  workspace: SemanticWorkspace;
  requestRevision: number;
  waiters: Set<() => boolean>;
  abortController: AbortController;
  promise: Promise<boolean>;
}
const containerProviderTasks = new Map<string, ContainerProviderTask>();

async function runContainerProvider(root: string, generation: number, workspace: SemanticWorkspace,
  shouldContinue: () => boolean): Promise<boolean> {
  // Source invalidation precedes asynchronous workspace publication. Wait for
  // that publication before identifying a snapshot that another caller can share.
  while (!shuttingDown && shouldContinue() && generation === indexingGeneration) {
    const pending = [...pendingOpenSourcePublications.entries()]
      .filter(([uri]) => rootForUri(uri) === root).map(([, publication]) => publication.ready);
    if (!pending.length) break;
    await new Promise<void>((done) => {
      const timer = setInterval(() => {
        if (shuttingDown || !shouldContinue() || generation !== indexingGeneration) { clearInterval(timer); done(); }
      }, 50);
      void Promise.all(pending).then(() => { clearInterval(timer); done(); });
    });
  }
  if (shuttingDown || !shouldContinue() || generation !== indexingGeneration) return false;
  const inputRevision = containerFactsRevision;
  let task = containerProviderTasks.get(root);
  if (!task || task.inputRevision !== inputRevision || task.generation !== generation || task.workspace !== workspace
    || !isCurrentRootSemanticProviderRequest(root, 'container', task.requestRevision)
    || ![...task.waiters].some((continues) => continues())) {
    task?.abortController.abort();
    const abortController = new AbortController();
    const waiters = new Set<() => boolean>([shouldContinue]);
    const requestRevision = beginRootSemanticProviderRequest(root, 'container');
    task = { inputRevision, generation, workspace, requestRevision, waiters, abortController, promise: Promise.resolve(false) };
    const running = task;
    containerProviderTasks.set(root, running);
    const current = (): boolean => !shuttingDown && generation === indexingGeneration && inputRevision === containerFactsRevision
      && containerProviderTasks.get(root) === running && isCurrentRootSemanticProviderRequest(root, 'container', requestRevision)
      && [...waiters].some((continues) => continues());
    const monitor = setInterval(() => { if (!current()) abortController.abort(); }, 25);
    task.promise = performContainerProvider(root, generation, workspace, inputRevision, requestRevision, current, abortController.signal)
      .finally(() => {
        clearInterval(monitor);
        if (containerProviderTasks.get(root) === running) containerProviderTasks.delete(root);
      });
  } else task.waiters.add(shouldContinue);
  try {
    const ready = await new Promise<boolean>((done, fail) => {
      const timer = setInterval(() => {
        if (shuttingDown || !shouldContinue()) { clearInterval(timer); done(false); }
      }, 50);
      void task!.promise.then((value) => { clearInterval(timer); done(value); }, (error: unknown) => { clearInterval(timer); fail(error); });
    });
    return ready && !shuttingDown && shouldContinue();
  } finally {
    task.waiters.delete(shouldContinue);
    if (![...task.waiters].some((continues) => continues())) task.abortController.abort();
  }
}

async function performContainerProvider(root: string, generation: number, workspace: SemanticWorkspace,
  inputRevision: number, requestRevision: number, shouldContinue: () => boolean, signal: AbortSignal): Promise<boolean> {
  const stillCurrent = (): boolean => shouldContinue() && inputRevision === containerFactsRevision
    && isCurrentRootSemanticProviderRequest(root, 'container', requestRevision);
  if (!stillCurrent() || signal.aborted) return false;
  const authoritative = semanticProviders.filter((provider) => provider.replacesContainerServices);
  if (authoritative.length !== 1) {
    clearContainerFacts(root, workspace);
    if (authoritative.length > 1) connection.console.warn(outputMessage(clientDiagnosticLanguage, 'multipleContainerProviders'));
    return false;
  }
  const descriptor = authoritative[0]!; const snapshots = semanticProviderDocuments(root); const types = await semanticProviderProjectTypes(root, workspace);
  if (!stillCurrent() || signal.aborted) return false;
  if (!snapshots.complete || !types.complete) {
    clearContainerFacts(root, workspace, descriptor.providerId);
    connection.console.warn(outputMessage(clientDiagnosticLanguage, 'containerSnapshotSkipped', descriptor.providerId)); return false;
  }
  const environment = symfonyEnvironmentForRoot(root);
  const result = await runSemanticProvider(descriptor, { rootUri: indexedUriForPath(root, root), rootPath: root,
    generation: String(generation), phpVersion: phpVersionForRoot(root),
    ...(environment ? { environment } : {}),
    ...(descriptor.acceptsDocumentSnapshots && snapshots.documents.length ? { documents: snapshots.documents } : {}),
    ...(descriptor.requiresProjectTypes ? { projectTypes: types.projectTypes } : {}) }, { signal });
  if (!stillCurrent()) return false;
  if (result.ok && applyExternalContainerFacts(root, workspace, result.contribution)) {
    completeContainerFactsByRoot.set(root, { revision: inputRevision, generation });
    connection.console.info(outputMessage(clientDiagnosticLanguage, 'containerGenerationCommitted', descriptor.providerId, String(generation))); return true;
  }
  clearContainerFacts(root, workspace, descriptor.providerId);
  if (!result.ok && result.containerInputEvidence) {
    const paths = (uris: readonly string[]): string[] => uris.flatMap((uri) => {
      try { return [resolve(fileURLToPath(uri))]; } catch { return []; }
    });
    symfonyServiceInputPathsByRoot.set(root, {
      paths: new Set(paths([...result.containerInputEvidence.uris, ...result.containerInputEvidence.configurationUris])),
      complete: result.containerInputEvidence.complete,
    });
  }
  connection.console.warn(result.ok ? outputMessage(clientDiagnosticLanguage, 'containerSnapshotIncomplete', descriptor.providerId)
    : outputMessage(clientDiagnosticLanguage, 'containerProviderFailed', descriptor.providerId, result.code, result.message));
  return false;
}

function eventProviderInputSignature(generation: number, documentsSnapshot: readonly SemanticProviderDocument[],
  projectTypes: readonly SemanticProviderProjectType[], services: readonly SymfonyServiceFact[]): string {
  let hash = 2166136261;
  const accept = (value: string): void => { for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index); hash = Math.imul(hash, 16777619);
  } };
  accept(String(generation));
  for (const document of documentsSnapshot) accept(`${document.uri}\0${document.snapshotVersion}\0${document.source.length}`);
  for (const type of projectTypes) accept(`${type.fqcn}\0${type.path}\0${type.start}\0${type.end}`);
  for (const service of services) accept(`${service.id}\0${service.className}\0${service.registrationUri}\0${service.registrationStart}\0${service.registrationEnd}`);
  return `${generation}:${hash >>> 0}:${documentsSnapshot.length}:${projectTypes.length}:${services.length}`;
}

async function runEventProvider(root: string, generation: number, workspace: SemanticWorkspace,
  shouldContinue: () => boolean, onlyIfStale = false): Promise<boolean> {
  if (shuttingDown || generation !== indexingGeneration || !shouldContinue()) return false;
  const started = Date.now();
  const frameworkSnapshot = frameworkDocumentSnapshots;
  const requestRevision = beginRootSemanticProviderRequest(root, 'events');
  const stillCurrent = (): boolean => !shuttingDown && frameworkSnapshot === frameworkDocumentSnapshots && generation === indexingGeneration && shouldContinue() && isCurrentRootSemanticProviderRequest(root, 'events', requestRevision);
  const authoritative = semanticProviders.filter((provider) => provider.replacesEventRelations);
  if (authoritative.length !== 1) {
    externalSymfonyEventsByRoot.delete(root);
    if (authoritative.length > 1) connection.console.warn(outputMessage(clientDiagnosticLanguage, 'multipleEventProviders'));
    return false;
  }
  const descriptor = authoritative[0]!; const snapshots = semanticProviderDocuments(root);
  await hydrateCanonicalTypes(workspace, root, ['Symfony\\Component\\EventDispatcher\\EventSubscriberInterface']);
  if (!stillCurrent()) return false;
  const services = symfonyServiceCatalog(root);
  const types = await semanticProviderProjectTypes(root, workspace, new Set(services.map((service) => service.className.toLowerCase())));
  if (!stillCurrent()) return false;
  if (!snapshots.complete || !types.complete) {
    externalSymfonyEventsByRoot.delete(root);
    connection.console.warn(outputMessage(clientDiagnosticLanguage, 'eventSnapshotSkipped', descriptor.providerId)); return false;
  }
  const inputSignature = eventProviderInputSignature(generation, snapshots.documents, types.projectTypes, services);
  const current = externalSymfonyEventsByRoot.get(root);
  if (onlyIfStale && current?.providerId === descriptor.providerId && current.inputSignature === inputSignature) return true;
  const providerStarted = Date.now();
  const result = await runCurrentSemanticProvider(descriptor, { rootUri: indexedUriForPath(root, root), rootPath: root,
    generation: String(generation), phpVersion: phpVersionForRoot(root),
    ...(descriptor.acceptsDocumentSnapshots && snapshots.documents.length ? { documents: snapshots.documents } : {}),
    ...(descriptor.requiresProjectTypes ? { projectTypes: types.projectTypes } : {}),
    ...(descriptor.requiresContainerServices ? { containerServices: services } : {}) }, stillCurrent);
  if (!stillCurrent()) return false;
  if (result.ok && result.contribution.eventSubscriptions && result.contribution.eventDispatches) {
    externalSymfonyEventsByRoot.set(root, { providerId: descriptor.providerId, inputSignature,
      subscriptions: [...result.contribution.eventSubscriptions], dispatches: [...result.contribution.eventDispatches] });
    connection.console.info(outputMessage(clientDiagnosticLanguage, 'eventGenerationCommitted', descriptor.providerId, String(generation), String(providerStarted - started), String(Date.now() - providerStarted))); return true;
  }
  externalSymfonyEventsByRoot.delete(root);
  connection.console.warn(result.ok ? outputMessage(clientDiagnosticLanguage, 'eventSnapshotIncomplete', descriptor.providerId)
    : outputMessage(clientDiagnosticLanguage, 'eventProviderFailed', descriptor.providerId, result.code, result.message));
  return false;
}

function controllerContextMap(contexts: readonly ControllerTemplateContext[], allowedUris: ReadonlySet<string>,
  sourceFor: (uri: string) => string | undefined): Map<string, ControllerTemplateContext[]> | undefined {
  const result = new Map<string, ControllerTemplateContext[]>();
  for (const context of contexts) {
    const uris = new Set(context.sources.map((source) => source.location.uri));
    if (uris.size !== 1) return undefined;
    const uri = [...uris][0]!; const source = sourceFor(uri);
    if (!allowedUris.has(uri) || source === undefined
      || context.sources.some((item) => item.location.end > source.length)
      || context.variables.some((variable) => variable.sources?.some((item) => item.uri !== uri || item.end > source.length)
        || variable.valueLocation && (variable.valueLocation.uri !== uri || variable.valueLocation.end > source.length))) return undefined;
    result.set(uri, [...(result.get(uri) ?? []), context]);
  }
  return result;
}

async function runControllerContextProvider(root: string, generation: number, workspace: SemanticWorkspace,
  shouldContinue: () => boolean, scopes?: readonly { uri: string; source: string; snapshotVersion: string }[]): Promise<boolean> {
  if (shuttingDown || generation !== indexingGeneration || !shouldContinue()) return false;
  const request = beginControllerContextProviderRequest(root, scopes);
  const stillCurrent = (): boolean => {
    if (shuttingDown || generation !== indexingGeneration || !shouldContinue()) return false;
    const scope = controllerContextProviderCommitScope(root, request);
    return scope !== undefined && (scope.kind === 'full' || scope.currentUris.size > 0);
  };
  const providerScopes = scopes?.filter((scope) => /render|template/i.test(scope.source));
  if (scopes && providerScopes?.length !== scopes.length) {
    const byFile = interopContextsByRoot.get(root);
    for (const scope of scopes) if (!/render|template/i.test(scope.source)) byFile?.delete(scope.uri);
    if (byFile?.size === 0) interopContextsByRoot.delete(root);
  }
  // The standalone provider applies the same conservative prefilter before
  // parsing. Avoid spawning it for ordinary PHP edits, while the revision
  // recorded above prevents an older full/scoped request from restoring a
  // context after a render call or Template attribute was removed.
  if (scopes && providerScopes?.length === 0) return true;
  const authoritative = semanticProviders.filter((provider) => provider.replacesControllerContexts);
  if (authoritative.length !== 1) {
    if (scopes) for (const scope of scopes) interopContextsByRoot.get(root)?.delete(scope.uri); else interopContextsByRoot.delete(root);
    if (authoritative.length > 1) connection.console.warn(outputMessage(clientDiagnosticLanguage, 'multipleControllerProviders'));
    return false;
  }
  const descriptor = authoritative[0]!; const allTypes = await semanticProviderProjectTypes(root, workspace);
  if (!stillCurrent()) return false;
  const scopedUris = providerScopes ? new Set(providerScopes.map((scope) => scope.uri)) : undefined;
  const projectTypes = scopedUris ? allTypes.projectTypes.filter((type) => scopedUris.has(type.uri)) : allTypes.projectTypes;
  const snapshots = providerScopes ? controllerContextScopedDocuments(root, providerScopes) : semanticProviderDocuments(root);
  if (!allTypes.complete || !snapshots.complete) {
    connection.console.warn(outputMessage(clientDiagnosticLanguage, 'semanticSnapshotSkipped', descriptor.providerId)); return false;
  }
  const result = await runCurrentSemanticProvider(descriptor, { rootUri: indexedUriForPath(root, root), rootPath: root,
    generation: String(generation), phpVersion: phpVersionForRoot(root),
    ...(descriptor.acceptsDocumentSnapshots && snapshots.documents.length ? { documents: snapshots.documents } : {}),
    ...(descriptor.requiresProjectTypes ? { projectTypes } : {}) }, stillCurrent);
  if (!stillCurrent()) return false;
  const commitScope = controllerContextProviderCommitScope(root, request);
  if (!commitScope || (commitScope.kind === 'scoped' && commitScope.currentUris.size === 0)) return false;
  if (result.ok && result.contribution.controllerContexts) {
    const sourcesByUri = scopes ? new Map(scopes.map((scope) => [scope.uri, scope.source])) : undefined;
    const allowedUris = new Set([...projectTypes.map((type) => type.uri), ...(providerScopes?.map((scope) => scope.uri) ?? [])]);
    const sourceFor = (uri: string): string | undefined => sourcesByUri?.get(uri) ?? workspace.source(uri);
    const contributedContexts = commitScope.kind === 'full' && commitScope.staleUris.size
      ? result.contribution.controllerContexts.filter((context) => context.sources.every((source) => !commitScope.staleUris.has(source.location.uri)))
      : result.contribution.controllerContexts;
    const contexts = controllerContextMap(contributedContexts, allowedUris, sourceFor);
    if (contexts) {
      for (const [uri, entries] of contexts) {
        const source = sourceFor(uri);
        if (!source || workspace.source(uri) !== source) continue;
        if (entries.some((context) => context.variables.some((variable) => variable.valueLocation
          && variable.type.kind === 'unknown'))) {
          let lastValueEnd = 0;
          for (const context of entries) for (const variable of context.variables)
            lastValueEnd = Math.max(lastValueEnd, variable.valueLocation?.end ?? 0);
          const candidates = new Set<string>();
          for (const match of source.slice(0, lastValueEnd).matchAll(/\bnew\s+([\\A-Za-z_][\\A-Za-z0-9_]*)/g)) {
            const nameStart = match.index + match[0].lastIndexOf(match[1]!);
            const name = workspace.resolvedTypeNameAt(uri, nameStart);
            if (name) {
              candidates.delete(name); candidates.add(name);
              if (candidates.size > 16) candidates.delete(candidates.values().next().value!);
            }
          }
          if (candidates.size) await hydrateCanonicalTypes(workspace, root, [...candidates]);
        }
        contexts.set(uri, entries.map((context) => ({ ...context, variables: context.variables.map((variable) => {
          const range = variable.valueLocation;
          const inferred = range && workspace.provenExpressionType(uri, range.start, range.end);
          return inferred && /^[\\A-Za-z_][\\A-Za-z0-9_|&?]*$/.test(inferred)
            ? { ...variable, type: serializedInteropType(inferred) } : variable;
        }) })));
      }
      if (commitScope.kind === 'scoped') {
        const byFile = interopContextsByRoot.get(root) ?? new Map<string, ControllerTemplateContext[]>();
        for (const scope of scopes ?? []) if (commitScope.currentUris.has(scope.uri)) byFile.set(scope.uri, contexts.get(scope.uri) ?? []);
        interopContextsByRoot.set(root, byFile);
      } else {
        const current = interopContextsByRoot.get(root);
        for (const uri of commitScope.staleUris) {
          const preserved = current?.get(uri); if (preserved) contexts.set(uri, preserved); else contexts.delete(uri);
        }
        interopContextsByRoot.set(root, contexts);
      }
      connection.console.info(outputMessage(clientDiagnosticLanguage, 'controllerGenerationCommitted', descriptor.providerId, String(generation)));
      return true;
    }
  }
  if (commitScope.kind === 'scoped') {
    for (const scope of scopes ?? []) if (commitScope.currentUris.has(scope.uri)) interopContextsByRoot.get(root)?.delete(scope.uri);
  } else {
    const current = interopContextsByRoot.get(root); const preserved = new Map<string, ControllerTemplateContext[]>();
    for (const uri of commitScope.staleUris) {
      const contexts = current?.get(uri); if (contexts) preserved.set(uri, contexts);
    }
    if (preserved.size) interopContextsByRoot.set(root, preserved); else interopContextsByRoot.delete(root);
  }
  connection.console.warn(result.ok ? outputMessage(clientDiagnosticLanguage, 'controllerSnapshotIncomplete', descriptor.providerId)
    : outputMessage(clientDiagnosticLanguage, 'controllerProviderFailed', descriptor.providerId, result.code, result.message));
  return false;
}

async function refreshSymfonyContainerFacts(root: string, generation: number, workspace: SemanticWorkspace,
  shouldContinue: () => boolean): Promise<void> {
  await runContainerProvider(root, generation, workspace, shouldContinue);
}

async function ensureSymfonyContainerFactsForQuery(root: string, cancelled: () => boolean): Promise<boolean> {
  const current = (): boolean => completeContainerFactsByRoot.get(root)?.revision === containerFactsRevision
    && completeContainerFactsByRoot.get(root)?.generation === indexingGeneration;
  if (current()) return !cancelled();
  if (!await ensureProjectCompleteRoot(root, cancelled)) return false;
  await activeIndexing?.catch(() => undefined);
  if (cancelled()) return false;
  if (!current()) await refreshSymfonyContainerFacts(root, indexingGeneration, await semanticForRoot(root), () => !cancelled());
  return !cancelled() && current();
}

function scheduleSymfonyContainerRefresh(root: string): void {
  const previous = symfonyContainerRefreshTimers.get(root); if (previous) clearTimeout(previous);
  symfonyContainerRefreshTimers.set(root, setTimeout(() => {
    symfonyContainerRefreshTimers.delete(root);
    // An edit may land while the initial source scan is still preparing
    // providers. Wait for that scan, then refresh facts invalidated by the
    // edit instead of discarding the refresh or rescanning every PHP file.
    void (async (): Promise<void> => {
      await activeIndexing?.catch(() => undefined);
      if (!projectCompleteRoots.has(root)) return;
      if (completeContainerFactsByRoot.get(root)?.revision === containerFactsRevision
        && completeContainerFactsByRoot.get(root)?.generation === indexingGeneration) return;
      await refreshSymfonyContainerFacts(root, indexingGeneration, await semanticForRoot(root), () => true);
    })()
      .catch((error: unknown) => connection.console.warn(outputMessage(clientDiagnosticLanguage, 'containerRefreshFailed', String(error))));
  }, 250));
}

async function refreshSemanticProviders(root: string, generation: number, workspace: SemanticWorkspace, shouldContinue: () => boolean,
  onReferenceFactsReady?: () => Promise<void>): Promise<void> {
  const frameworkSnapshot = frameworkDocumentSnapshots;
  const current = (): boolean => !shuttingDown && frameworkSnapshot === frameworkDocumentSnapshots && generation === indexingGeneration && shouldContinue();
  if (!current()) return;
  const snapshots = semanticProviderDocuments(root); const types = await semanticProviderProjectTypes(root, workspace);
  await runContainerProvider(root, generation, workspace, current);
  if (!current()) return;
  await runEventProvider(root, generation, workspace, current);
  for (const descriptor of semanticProviders) {
    if (!current()) return;
    if (descriptor.replacesContainerServices || descriptor.replacesEventRelations || descriptor.replacesControllerContexts) continue;
    if ((descriptor.acceptsDocumentSnapshots && !snapshots.complete) || (descriptor.requiresProjectTypes && !types.complete)) {
      connection.console.warn(outputMessage(clientDiagnosticLanguage, 'semanticSnapshotSkipped', descriptor.providerId)); continue;
    }
    const requestRevision = beginGenericSemanticProviderRequest(root, descriptor.providerId);
    const stillCurrent = (): boolean => current() && isCurrentGenericSemanticProviderRequest(root, descriptor.providerId, requestRevision);
    const result = await runCurrentSemanticProvider(descriptor, {
      rootUri: indexedUriForPath(root, root), rootPath: root, generation: String(generation), phpVersion: phpVersionForRoot(root),
      ...(descriptor.acceptsDocumentSnapshots && snapshots.documents.length ? { documents: snapshots.documents } : {}),
      ...(descriptor.requiresProjectTypes ? { projectTypes: types.projectTypes } : {}),
      ...(descriptor.requiresContainerServices ? { containerServices: symfonyServiceCatalog(root) } : {}),
    }, stillCurrent);
    if (!current()) return;
    if (!isCurrentGenericSemanticProviderRequest(root, descriptor.providerId, requestRevision)) continue;
    if (result.ok) {
      workspace.replaceExternalFacts(result.contribution);
      connection.console.info(outputMessage(clientDiagnosticLanguage, 'semanticGenerationCommitted', descriptor.providerId, String(generation)));
    } else {
      connection.console.warn(outputMessage(clientDiagnosticLanguage, 'genericProviderFailed', descriptor.providerId, result.code, result.message));
    }
  }
  if (current()) await onReferenceFactsReady?.();
  if (current() && semanticProviders.some((provider) => provider.replacesControllerContexts)) {
    // Progressive background preparation and a Twig request must share the
    // candidate scan. A separate full provider request supersedes the scoped
    // request even when both describe the same unchanged source.
    if (indexingMode === 'progressive') await ensureOnDemandControllerContexts(root, () => !current());
    else await runControllerContextProvider(root, generation, workspace, current);
  }
}

function configuredDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
  const levels: Record<Exclude<DiagnosticLevel, 'off'>, DiagnosticSeverity> = {
    error: DiagnosticSeverity.Error, warning: DiagnosticSeverity.Warning, information: DiagnosticSeverity.Information, hint: DiagnosticSeverity.Hint,
  };
  return diagnostics.flatMap((diagnostic) => {
    const code = String(diagnostic.code ?? ''); const override = diagnosticSeverityOverrides.get(code);
    if (disabledDiagnosticCodes.has(code) || override === 'off') return [];
    return [{ ...diagnostic, severity: override ? levels[override] : diagnostic.severity }];
  });
}

function parserPaths(): PhpParserPaths | undefined {
  const option = (name: string): string | undefined => {
    const index = process.argv.indexOf(name);
    return index >= 0 ? process.argv[index + 1] : undefined;
  };
  const coreWasmPath = option('--parser-core-wasm');
  const phpWasmPath = option('--php-wasm');
  return coreWasmPath && phpWasmPath ? { coreWasmPath, phpWasmPath } : undefined;
}
const builtinSnapshotService = new BuiltinSnapshotService(parserPaths());
const candidateWorkers = new CandidateWorkers(parserPaths());
const engineParserPaths = parserPaths();
const referenceEngineInputs: ReferenceEngineInputs | undefined = typeof __PHP_COMPANION_ENGINE_BUILD__ === 'string' && engineParserPaths && process.argv[1]
  ? { buildId: __PHP_COMPANION_ENGINE_BUILD__, serverPath: resolve(process.argv[1]),
    workerPath: resolve(dirname(process.argv[1]), 'candidateWorker.js'),
    builtinWorkerPath: resolve(dirname(process.argv[1]), 'builtinSnapshotWorker.js'), ...engineParserPaths,
    runtime: JSON.stringify({ versions: process.versions, platform: process.platform, arch: process.arch,
      collation: new Intl.Collator().resolvedOptions() }) } : undefined;
const initialReferenceEngineIdentity = referenceEngineInputs ? captureReferenceEngineIdentity(referenceEngineInputs) : Promise.resolve(undefined);
function parser(): Promise<PhpSyntaxParser> {
  if (shuttingDown) return Promise.reject(new ResponseError(LSPErrorCodes.RequestCancelled, 'SoPHP is shutting down.'));
  const paths = parserPaths();
  parserPromise ??= paths ? PhpSyntaxParser.create(paths) : PhpSyntaxParser.createDefault();
  return parserPromise;
}

let symfonyRouteProviders: Array<{ path: string; external: boolean; environment?: string }> = [];
function setSymfonyRouteProviders(value: unknown): boolean {
  if (!Array.isArray(value) || value.some((entry) => !entry || typeof entry.uri !== 'string' || typeof entry.external !== 'boolean'
    || (entry.environment !== undefined && (typeof entry.environment !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(entry.environment))) || !pathForUri(entry.uri))) return false;
  const previousEnvironments = JSON.stringify(symfonyRouteProviders.map(({ path, environment }) => ({ path, environment })));
  symfonyRouteProviders = value.map((entry: { uri: string; external: boolean; environment?: string }) => ({
    path: pathForUri(entry.uri)!, external: entry.external, ...(entry.environment ? { environment: entry.environment } : {}),
  }));
  invalidateRouteProviderCache();
  invalidateContainerFacts();
  return previousEnvironments !== JSON.stringify(symfonyRouteProviders.map(({ path, environment }) => ({ path, environment })));
}
function symfonyRouteProvider(uri: string): { path: string; external: boolean; environment?: string } | undefined {
  const path = pathForUri(uri);
  return path ? symfonyRouteProviders.filter((entry) => pathWithin(entry.path, path))
    .sort((left, right) => right.path.length - left.path.length)[0] : undefined;
}
function externalSymfonyRoutes(uri: string): boolean { return symfonyRouteProvider(uri)?.external === true; }
function symfonyEnvironmentForRoot(root: string): string | undefined {
  return symfonyRouteProviders.filter((entry) => pathWithin(entry.path, root))
    .sort((left, right) => right.path.length - left.path.length)[0]?.environment;
}
async function clearChangedSemanticProviderFacts(previous: readonly SemanticProviderDescriptor[],
  next: readonly SemanticProviderDescriptor[]): Promise<void> {
  if (shuttingDown) return;
  const nextById = new Map(next.map(provider => [provider.providerId.toLowerCase(), provider]));
  const changed = previous.filter(provider => JSON.stringify(provider) !== JSON.stringify(nextById.get(provider.providerId.toLowerCase())));
  if (changed.some((provider) => provider.replacesEventRelations)) externalSymfonyEventsByRoot.clear();
  if (changed.length) for (const candidate of semanticWorkspaces.values()) {
    const workspace = await candidate;
    if (shuttingDown) return;
    for (const provider of changed) workspace.removeExternalFacts(provider.providerId);
  }
  const capabilityChanged = (select: (provider: SemanticProviderDescriptor) => boolean): boolean =>
    JSON.stringify(previous.filter(select)) !== JSON.stringify(next.filter(select));
  const containerChanged = capabilityChanged((provider) => provider.replacesContainerServices === true);
  const eventsChanged = capabilityChanged((provider) => provider.replacesEventRelations === true);
  const contextsChanged = capabilityChanged((provider) => provider.replacesControllerContexts === true);
  if (containerChanged || eventsChanged || contextsChanged) for (const root of workspaceRoots) {
    if (shuttingDown) return;
    const workspace = await semanticForRoot(root);
    if (shuttingDown) return;
    if (containerChanged) clearContainerFacts(root, workspace);
    if (eventsChanged) externalSymfonyEventsByRoot.delete(root);
    if (contextsChanged) {
      interopContextsByRoot.delete(root); controllerContextScanEpochs.delete(root);
      controllerContextScanTasks.get(root)?.waiters.clear(); controllerContextScanTasks.delete(root);
    }
  }
}
let semanticProviderReconciliation = Promise.resolve();
let semanticProviderQueryReadiness = Promise.resolve();
let semanticProviderConfigurationRevision = 0;
function enqueueSemanticProviderChange(update: () => void): Promise<void> {
  if (shuttingDown) return Promise.resolve();
  // Publish configuration immediately and retire previous facts before serving
  // source queries. Rebuilding project/provider facts remains separate work.
  const previous = [...semanticProviders]; update();
  const next = [...semanticProviders];
  if (JSON.stringify(previous) === JSON.stringify(next)) return semanticProviderReconciliation;
  invalidateSemanticProviderRequests();
  const revision = ++semanticProviderConfigurationRevision;
  const ready = semanticProviderQueryReadiness.then(() => clearChangedSemanticProviderFacts(previous, next));
  semanticProviderQueryReadiness = ready.catch((error: unknown) => connection.console.error(outputMessage(clientDiagnosticLanguage, 'semanticReconciliationFailed', String(error))));
  const work = semanticProviderReconciliation.then(async () => {
    await ready;
    if (shuttingDown || revision !== semanticProviderConfigurationRevision) return;
    if (workspaceFolderRoots.length && (indexingMode === 'experimental' || indexingMode === 'progressive')) {
      // Let the previous index release its resources, then prepare the newest
      // configuration once. Ordinary declared members do not wait for this.
      if (activeIndexing) await activeIndexing;
      if (shuttingDown || revision !== semanticProviderConfigurationRevision) return;
      await startIndexWorkspace('semantic-provider-change');
    }
    if (shuttingDown) return;
    await Promise.all(documents.all().filter((document) => document.languageId === 'php').map((document) => publishDocumentDiagnostics(document)));
  });
  semanticProviderReconciliation = work.catch((error: unknown) => connection.console.error(outputMessage(clientDiagnosticLanguage, 'semanticReconciliationFailed', String(error))));
  return work;
}
connection.onNotification('phpCompanion/symfonyRouteProviders', async (params: { providers?: unknown } | undefined) => {
  if (shuttingDown) return;
  if (!setSymfonyRouteProviders(params?.providers)) return;
  invalidateSemanticProviderRequests();
  for (const root of workspaceRoots) {
    if (shuttingDown) return;
    const workspace = await semanticForRoot(root);
    if (shuttingDown) return;
    clearContainerFacts(root, workspace); externalSymfonyEventsByRoot.delete(root);
    if (!projectCompleteRoots.has(root)) continue;
    await runContainerProvider(root, indexingGeneration, workspace, () => !shuttingDown);
    if (shuttingDown) return;
    await runEventProvider(root, indexingGeneration, workspace, () => !shuttingDown);
  }
  await Promise.all(documents.all().filter((document) => document.languageId === 'php').map((document) => publishDocumentDiagnostics(document)));
});
connection.onNotification('phpCompanion/bundledRouteProviders', (params: { providers?: unknown } | undefined) => {
  if (shuttingDown) return;
  setBundledRouteProviders(params?.providers);
});
connection.onNotification('phpCompanion/bundledSemanticProviders', (params: { providers?: unknown } | undefined) => {
  void enqueueSemanticProviderChange(() => setBundledSemanticProviders(params?.providers));
});
connection.onNotification('phpCompanion/frameworkDocumentSnapshots', async (params: unknown) => {
  if (shuttingDown) return;
  if (!setFrameworkDocumentSnapshots(params)) return;
  const frameworkSnapshot = frameworkDocumentSnapshots;
  const current = (): boolean => !shuttingDown && frameworkSnapshot === frameworkDocumentSnapshots;
  const running = activeIndexing; if (running) await running;
  for (const root of workspaceRoots) {
    if (!current()) return;
    if (!projectCompleteRoots.has(root)) continue;
    const workspace = await semanticForRoot(root);
    if (!current()) return;
    await refreshSemanticProviders(root, indexingGeneration, workspace, current);
  }
  await Promise.all(documents.all().filter((document) => document.languageId === 'php').map((document) => publishDocumentDiagnostics(document)));
});
connection.onNotification('phpCompanion/phpExtensionAvailability', async (params: { roots?: unknown } | undefined) => {
  if (shuttingDown) return;
  const previous = new Map(workspaceRoots.map((root) => [root, phpEnvironmentSignatureForRoot(root)]));
  setConfiguredExtensionAvailability(params?.roots);
  const changedRoots = workspaceRoots.filter((root) => previous.get(root) !== phpEnvironmentSignatureForRoot(root));
  await Promise.all(changedRoots.map(refreshBuiltinForRoot));
  if (shuttingDown) return;
  await Promise.all(documents.all().filter((document) => document.languageId === 'php'
    && changedRoots.includes(rootForUri(document.uri) ?? '')).map((document) => publishDocumentDiagnostics(document)));
});
connection.onNotification('phpCompanion/phpVersions', async (params: { versions?: unknown; fallback?: unknown; extensionAvailability?: unknown } | undefined) => {
  if (shuttingDown || !params || !Array.isArray(params.versions)) return;
  const previousVersions = new Map(workspaceRoots.map((root) => [root, phpVersionForRoot(root)]));
  const previous = new Map(workspaceRoots.map((root) => [root, phpEnvironmentSignatureForRoot(root)]));
  const previousFallback = targetPhpVersion;
  setTargetPhpVersions(params.versions, params.fallback);
  setConfiguredExtensionAvailability(params.extensionAvailability);
  const changedRoots = workspaceRoots.filter((root) => previous.get(root) !== phpEnvironmentSignatureForRoot(root));
  for (const root of changedRoots) {
    if (previousVersions.get(root) !== phpVersionForRoot(root)) invalidateCandidates(indexedUriForPath(root, root));
  }
  if (previousFallback !== targetPhpVersion) {
    const loose = await semanticWorkspaces.get('loose');
    if (loose) {
      loose.setTargetPhpVersion(targetPhpVersion);
      loose.remove(builtinDocumentUri(previousFallback));
      loose.remove(bcmathNumberDocumentUri(previousFallback));
      loose.remove(randomClassesDocumentUri(previousFallback));
      loose.remove(filterClassesDocumentUri(previousFallback));
      loose.update(builtinDocumentUri(targetPhpVersion), builtinPhpStub(targetPhpVersion));
      const bcmathNumber = bcmathNumberPhpStub(targetPhpVersion);
      if (bcmathNumber) loose.update(bcmathNumberDocumentUri(targetPhpVersion), bcmathNumber);
      const randomClasses = randomClassesPhpStub(targetPhpVersion);
      if (randomClasses) loose.update(randomClassesDocumentUri(targetPhpVersion), randomClasses);
      const filterClasses = filterClassesPhpStub(targetPhpVersion);
      if (filterClasses) loose.update(filterClassesDocumentUri(targetPhpVersion), filterClasses);
    }
  }
  await Promise.all(changedRoots.map(refreshBuiltinForRoot));
  if (shuttingDown) return;
  await Promise.all(documents.all().filter((document) => document.languageId === 'php'
    && (changedRoots.includes(rootForUri(document.uri) ?? '') || (!rootForUri(document.uri) && previousFallback !== targetPhpVersion)))
    .map((document) => publishDocumentDiagnostics(document)));
});

function workspaceAliasPath(path: string): string {
  if (process.platform !== 'win32') return path;
  for (const location of workspaceFolderLocations) {
    if (pathWithin(location.path, path)) return path;
    if (location.physicalPath && pathWithin(location.physicalPath, path)) {
      return resolve(location.path, relative(location.physicalPath, path));
    }
  }
  return path;
}

function workspaceFolderForPath(path: string): string | undefined {
  return workspaceFolderRoots.filter(candidate => pathWithin(candidate, path)).sort((left, right) => right.length - left.length)[0];
}

function rootForUri(uri: string): string | undefined {
  const path = pathForUri(uri); if (!path) return undefined;
  const workspacePath = workspaceAliasPath(path);
  const physicalRoot = workspaceRoots.filter(candidate => pathWithin(candidate, workspacePath))
    .sort((left, right) => right.length - left.length)[0];
  if (!detachedComposerSources.size) return physicalRoot;
  const folder = workspaceFolderForPath(workspacePath);
  if (!folder || (physicalRoot && physicalRoot !== folder && pathWithin(folder, physicalRoot))) return physicalRoot;
  const matches = detachedComposerSources.get(folder)?.filter(source => pathWithin(source.directory, workspacePath));
  const nearest = matches?.[0];
  if (!nearest || matches?.some(source => source.directory.length === nearest.directory.length && source.root !== nearest.root)) {
    return physicalRoot;
  }
  return nearest.root;
}

async function detachedSourcesForFolder(folder: string, roots: readonly string[]): Promise<ComposerSourceRoot[]> {
  // Preserve normal Composer root ownership. Detached manifests can claim
  // explicitly autoloaded siblings within their own workspace folder.
  if (roots.includes(folder)) return [];
  const projects = await Promise.all(roots.map(root => composerProjectForRoot(root)));
  return projects.flatMap((project, index) => {
    if (!project) return [];
    const root = roots[index]!;
    return projectAutoloadPaths(project).filter(directory => pathWithin(folder, directory) && !pathWithin(root, directory))
      .map(directory => ({ root, directory }));
  }).sort((left, right) => right.directory.length - left.directory.length);
}

async function ensureDetachedComposerSources(folder: string): Promise<void> {
  let pending = detachedComposerChecks.get(folder);
  if (!pending) {
    pending = (async (): Promise<void> => {
      const discovery = await discoverComposerRoots(folder);
      const sources = discovery.complete ? await detachedSourcesForFolder(folder, discovery.roots) : [];
      if (detachedComposerChecks.get(folder) !== pending || shuttingDown) return;
      detachedComposerSources.set(folder, sources);
      workspaceRoots = [...new Set([...workspaceRoots, ...sources.map(source => source.root)])];
    })();
    detachedComposerChecks.set(folder, pending);
  }
  await pending;
}

function pathForUri(uri: string): string | undefined {
  try {
    if (uri.startsWith('file:')) return fileURLToPath(uri);
    if (uri.startsWith('vscode-remote:')) {
      const pathname = decodeURIComponent(new URL(uri).pathname).replaceAll('\\', '/');
      return process.platform === 'win32' && /^\/[A-Za-z]:\//.test(pathname)
        ? pathname.slice(1).replaceAll('/', '\\')
        : pathname;
    }
  } catch { /* Malformed and unsupported URIs stay outside filesystem indexing. */ }
  return undefined;
}

type PhpSyntaxNode = ReturnType<PhpSyntaxParser['parseTree']>['rootNode'];

const phpIncludeExpressions = ['include_expression', 'include_once_expression', 'require_expression', 'require_once_expression'];
const phpIncludeKeyword = /\b(?:include|require)(?:_once)?\b/iu;

function staticIncludePath(source: string, sourcePath: string, root: PhpSyntaxNode, include: PhpSyntaxNode): string | undefined {
  const directory = dirname(sourcePath);
  const hasNamespaceOrFunctionImport = (): boolean => root.descendantsOfType(['namespace_definition', 'namespace_use_declaration'])
    .some((node) => node.type === 'namespace_definition' || /\buse\s+function\b/iu.test(source.slice(node.startIndex, node.endIndex)));
  const value = (node: PhpSyntaxNode, remaining = 64): string | undefined => {
    if (remaining === 0) return undefined;
    if (node.type === 'name' && source.slice(node.startIndex, node.endIndex).toUpperCase() === '__DIR__') return directory;
    if (node.type === 'name' && source.slice(node.startIndex, node.endIndex).toUpperCase() === '__FILE__') return sourcePath;
    if (node.type === 'string') {
      const literal = source.slice(node.startIndex, node.endIndex);
      const match = /^(['"])([^\\\r\n$]*)\1$/u.exec(literal);
      return match?.[2];
    }
    if (node.type === 'parenthesized_expression') return node.namedChildren.length === 1 ? value(node.namedChildren[0]!, remaining - 1) : undefined;
    if (node.type === 'function_call_expression') {
      const functionName = node.childForFieldName('function');
      const name = functionName && source.slice(functionName.startIndex, functionName.endIndex);
      if (name !== '\\dirname' && (name !== 'dirname' || hasNamespaceOrFunctionImport())) return undefined;
      const argumentsNode = node.childForFieldName('arguments');
      const args = argumentsNode?.namedChildren ?? [];
      if (args.length < 1 || args.length > 2 || args.some((argument) => argument.type !== 'argument' || argument.namedChildren.length !== 1)) return undefined;
      const path = value(args[0]!.namedChildren[0]!, remaining - 1);
      const levelSource = args[1]?.namedChildren[0];
      const levels = levelSource && levelSource.type === 'integer'
        ? Number(source.slice(levelSource.startIndex, levelSource.endIndex)) : args.length === 1 ? 1 : NaN;
      if (!path || !Number.isInteger(levels) || levels < 1 || levels > 32) return undefined;
      let parent = path;
      for (let level = 0; level < levels; level += 1) parent = dirname(parent);
      return parent;
    }
    if (node.type === 'binary_expression' && node.namedChildren.length === 2) {
      const [left, right] = node.namedChildren;
      if (source.slice(left!.endIndex, right!.startIndex).trim() !== '.') return undefined;
      const prefix = value(left!, remaining - 1); const suffix = value(right!, remaining - 1);
      return prefix === undefined || suffix === undefined ? undefined : prefix + suffix;
    }
    return undefined;
  };
  const expression = include.namedChildren[0];
  const target = expression && value(expression);
  return target && isAbsolute(target) ? resolve(target) : undefined;
}

function staticIncludePathAt(source: string, offset: number, sourcePath: string, root: PhpSyntaxNode): string | undefined {
  let literal: PhpSyntaxNode | null = root.descendantForIndex(offset);
  while (literal && literal.type !== 'string') literal = literal.parent;
  if (!literal || offset < literal.startIndex || offset >= literal.endIndex) return undefined;
  let include = literal.parent;
  while (include && !phpIncludeExpressions.includes(include.type)) include = include.parent;
  return include ? staticIncludePath(source, sourcePath, root, include) : undefined;
}

async function staticIncludeDefinition(document: TextDocument, offset: number): Promise<string | undefined> {
  const sourcePath = pathForUri(document.uri);
  if (!sourcePath || document.languageId !== 'php') return undefined;
  const source = document.getText();
  if (!phpIncludeKeyword.test(source)) return undefined;
  const tree = (await parser()).parseTree(source, undefined, document.uri);
  try {
    const target = staticIncludePathAt(source, offset, sourcePath, tree.rootNode);
    if (target && (await stat(target).catch(() => undefined))?.isFile()) return pathToFileURL(target).toString();
    return undefined;
  } finally { tree.delete(); }
}

// Keep bootstrap declarations document-local. Two sites may use incompatible
// releases of the same namespace, including while an entry is being edited.
async function withBootstrapDeclarations<T>(document: TextDocument, names: readonly string[],
  inspect: (workspace: SemanticWorkspace) => T): Promise<T | undefined> {
  if (!trustedWorkspace || !names.length) return undefined;
  const source = document.getText();
  if (source.length > indexLimits.maxFileSizeBytes || !source.includes('/autoload.php')) return undefined;
  const path = pathForUri(document.uri);
  const folder = path && workspaceFolderForPath(workspaceAliasPath(path));
  if (!folder || !path) return undefined;
  const syntax = await parser();
  const tree = syntax.parseTree(source);
  const targets = new Set<string>();
  try {
    for (const node of tree.rootNode.descendantsOfType(phpIncludeExpressions)) {
      if (!node.text.includes('/autoload.php')) continue;
      const target = staticIncludePath(source, path, tree.rootNode, node);
      if (!target || basename(target) !== 'autoload.php' || basename(dirname(target)) !== 'vendor') return undefined;
      targets.add(target);
    }
  } finally { tree.delete(); }
  if (targets.size !== 1) return undefined;
  const target = [...targets][0]!;
  const project = dirname(dirname(target));
  if (project === folder || dirname(project) !== dirname(folder)) return undefined;
  let declarations: SemanticWorkspace | undefined;
  try {
    const physicalRoot = await realpath(project);
    if (dirname(physicalRoot) !== dirname(await realpath(folder)) || !pathWithin(physicalRoot, await realpath(target))
      || !(await stat(target)).isFile()) return undefined;
    const manifest = await realpath(resolve(project, 'composer.json'));
    const info = await stat(manifest);
    if (!pathWithin(physicalRoot, manifest) || !info.isFile() || info.size > indexLimits.maxFileSizeBytes) return undefined;
    const mappings = collectMapping(project, JSON.parse(await readFile(manifest, 'utf8')).autoload, 'psr-4', false);
    declarations = new SemanticWorkspace(syntax);
    let remainingBytes = Math.min(indexLimits.maxTotalBytes, 4 * 1024 * 1024);
    declarations.update(document.uri, source, true);
    for (const name of [...new Set(names)].slice(0, 32)) {
      for (const candidate of resolvePsr4Class(name, mappings).slice(0, 16)) {
        if (!pathWithin(project, candidate)) continue;
        const file = await realpath(candidate).catch(() => undefined);
        if (!file || !pathWithin(physicalRoot, file)) continue;
        const details = await stat(file);
        if (!details.isFile() || details.size > Math.min(remainingBytes, indexLimits.maxFileSizeBytes)) continue;
        remainingBytes -= details.size;
        const uri = pathToFileURL(file).toString();
        declarations.updateDeclarations(uri, documents.get(uri)?.getText() ?? await readFile(file, 'utf8'));
        if (declarations.typeByFqcn(name)) break;
      }
    }
    return inspect(declarations);
  } catch { return undefined; } finally { declarations?.dispose(); }
}

function sameFilesystemPath(left: string | undefined, right: string): boolean {
  if (!left) return false;
  const normalizedLeft = resolve(workspaceAliasPath(left)); const normalizedRight = resolve(workspaceAliasPath(right));
  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

async function physicalFilesystemPath(path: string): Promise<string | undefined> {
  const existing = await realpath(path).catch(() => undefined);
  if (existing) return existing;
  const parent = await realpath(dirname(path)).catch(() => undefined);
  return parent ? resolve(parent, basename(path)) : undefined;
}

async function isProjectAutoloadedPhysicalPath(project: ComposerProject, path: string): Promise<boolean> {
  const roots = allAutoloadPaths(project);
  if (roots.some((sourceRoot) => pathWithin(sourceRoot, path) && !isAutoloadPathExcluded(project, path))) return true;
  const physicalPath = await physicalFilesystemPath(path);
  if (!physicalPath) return false;
  for (const sourceRoot of roots) {
    const physicalRoot = await physicalFilesystemPath(sourceRoot);
    if (!physicalRoot || !pathWithin(physicalRoot, physicalPath)) continue;
    const installedPath = resolve(sourceRoot, relative(physicalRoot, physicalPath));
    if (!isAutoloadPathExcluded(project, installedPath)) return true;
  }
  return false;
}

function filesystemPathKey(path: string): string {
  const normalized = resolve(path);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isPlannedSafeMovePath(path: string): boolean {
  const key = filesystemPathKey(path); const now = Date.now();
  for (const [candidate, expiresAt] of plannedSafeMovePaths) if (expiresAt <= now) plannedSafeMovePaths.delete(candidate);
  const expiresAt = plannedSafeMovePaths.get(key);
  return Boolean(expiresAt && expiresAt > now);
}

function indexedUriResolver(root: string): (path: string) => string {
  let locations: typeof workspaceFolderLocations | undefined;
  let location: (typeof workspaceFolderLocations)[number] | undefined;
  let baseUri = '';
  return (path: string): string => {
    if (locations !== workspaceFolderLocations) {
      locations = workspaceFolderLocations;
      location = locations.filter((candidate) => pathWithin(candidate.path, root))
        .sort((left, right) => right.path.length - left.path.length)[0];
      if (location) { const uri = new URL(location.uri); uri.search = ''; uri.hash = ''; baseUri = uri.toString(); }
    }
    const workspacePath = workspaceAliasPath(path);
    if (!location) return pathToFileURL(path).toString();
    const suffix = relative(location.path, workspacePath);
    if (!suffix) return baseUri;
    const encodedSuffix = suffix.split(sep).map((segment) => encodeURIComponent(segment)).join('/');
    return `${baseUri.replace(/\/?$/, '/')}${encodedSuffix}`;
  };
}

function indexedUriForPath(root: string, path: string): string {
  return indexedUriResolver(root)(path);
}

function workspaceUriAlias(uri: string): string {
  const path = pathForUri(uri);
  const root = path && rootForUri(uri);
  return path && root ? indexedUriForPath(root, path) : uri;
}

function semanticForKey(key: string): Promise<SemanticWorkspace> {
  if (shuttingDown) return Promise.reject(new ResponseError(LSPErrorCodes.RequestCancelled, 'SoPHP is shutting down.'));
  let workspace = semanticWorkspaces.get(key);
  if (workspace) return workspace;
  workspace = parser().then(async (value) => {
    const workspace = new SemanticWorkspace(value);
    const root = key.startsWith('root:') ? key.slice('root:'.length) : undefined;
    if (root) await runBuiltinWork(() => updateBuiltinForRoot(workspace, root));
    else await runBuiltinWork(() => initializeLooseBuiltin(workspace));
    return workspace;
  });
  semanticWorkspaces.set(key, workspace);
  return workspace;
}

function semanticForRoot(root: string): Promise<SemanticWorkspace> { return semanticForKey(`root:${root}`); }

const phpStormMetadataLoads = new Map<string, Promise<void>>();
const phpStormMetadataWorkspaces = new WeakSet<SemanticWorkspace>();

function invalidatePhpStormMetadata(uri: string): void {
  const path = pathForUri(uri);
  if (!path || !path.includes('.phpstorm.meta.php')) return;
  const root = rootForUri(uri);
  if (root && isPhpStormMetadataPath(root, workspaceAliasPath(path))) phpStormMetadataLoads.delete(root);
}

async function ensurePhpStormMetadata(root: string, workspace: SemanticWorkspace): Promise<void> {
  let pending = phpStormMetadataLoads.get(root);
  if (!pending) {
    const openSources = new Map<string, string>();
    for (const document of documents.all()) {
      const path = pathForUri(document.uri);
      if (document.languageId !== 'php' || !path?.includes('.phpstorm.meta.php')) continue;
      const alias = workspaceAliasPath(path);
      if (isPhpStormMetadataPath(root, alias) && rootForUri(document.uri) === root) openSources.set(alias, document.getText());
    }
    pending = parser().then(async (syntaxParser) => {
      const facts = await loadPhpStormMetadata(root, syntaxParser, openSources, indexedUriResolver(root)).catch(() => undefined);
      if (phpStormMetadataLoads.get(root) !== pending) return;
      if (facts?.literalMethodReturns.length || facts?.literalFunctionReturns.length || phpStormMetadataWorkspaces.has(workspace)) {
        workspace.replacePhpStormMetadata(facts?.literalMethodReturns ?? [], facts?.literalFunctionReturns ?? []);
        phpStormMetadataWorkspaces.add(workspace);
      }
    });
    phpStormMetadataLoads.set(root, pending);
  }
  await pending;
  if (!shuttingDown && workspaceRoots.includes(root) && phpStormMetadataLoads.get(root) !== pending)
    await ensurePhpStormMetadata(root, workspace);
}

async function ensureComposerRootForUri(uri: string): Promise<void> {
  if (indexingMode !== 'onDemand') return;
  const uriPath = pathForUri(uri);
  if (!uriPath) return;
  const path = workspaceAliasPath(uriPath);
  const folder = workspaceFolderForPath(path);
  if (!folder) return;
  let pending = composerRootChecks.get(path);
  if (!pending) {
    pending = (async (): Promise<void> => {
      const project = await findComposerRoot(path, folder);
      if (!project) {
        if (!detachedComposerSources.has(folder)) await ensureDetachedComposerSources(folder);
        return;
      }
      if (workspaceRoots.includes(project)) return;
      const ownerRoot = workspaceRoots.filter((candidate) => pathWithin(candidate, project))
        .sort((left, right) => right.length - left.length)[0];
      const owner = ownerRoot ? await composerProjectForRoot(ownerRoot) : undefined;
      if (owner?.dependencies.some((dependency) => pathWithin(dependency.root, project))) return;
      const realProject = await realpath(project).catch(() => undefined);
      if (realProject && owner?.dependencies.length) {
        for (const dependency of owner.dependencies) {
          const realDependency = await realpath(dependency.root).catch(() => undefined);
          if (realDependency && pathWithin(realDependency, realProject)) return;
        }
      }
      const ownerWorkspace = ownerRoot ? await semanticWorkspaces.get(`root:${ownerRoot}`) : undefined;
      const projectWorkspace = ownerWorkspace ? await semanticForRoot(project) : undefined;
      if (workspaceRoots.includes(project)) return;
      const migrated: Array<{ uri: string; source: string }> = [];
      if (ownerRoot && ownerWorkspace && projectWorkspace) {
        for (const sourceUri of ownerWorkspace.documentUris()) {
          const sourcePath = pathForUri(sourceUri);
          if (!sourcePath || !pathWithin(project, sourcePath)) continue;
          const open = documents.get(sourceUri);
          const source = open?.getText() ?? ownerWorkspace.source(sourceUri);
          if (source === undefined) continue;
          ownerWorkspace.remove(sourceUri);
          retainedClosedDocumentsByRoot.get(ownerRoot)?.delete(sourceUri);
          interopContextsByRoot.get(ownerRoot)?.delete(sourceUri);
          removeDoctrineDocument(ownerRoot, sourceUri, ownerWorkspace);
          for (const mapping of [indexedUrisByRoot, projectIndexedUrisByRoot, scanFilesByRoot]) {
            if (!mapping.get(ownerRoot)?.delete(sourceUri)) continue;
            const projectUris = mapping.get(project) ?? new Set<string>();
            projectUris.add(sourceUri); mapping.set(project, projectUris);
          }
          projectWorkspace.update(sourceUri, source, Boolean(open));
          if (!open) retainClosedUnindexedDocument(project, sourceUri, projectWorkspace);
          migrated.push({ uri: sourceUri, source });
        }
      }
      if (migrated.length && ownerRoot) invalidateCandidates(pathToFileURL(resolve(ownerRoot, 'composer.json')).toString());
      workspaceRoots.push(project);
      if (migrated.length) invalidateCandidates(pathToFileURL(resolve(project, 'composer.json')).toString());
      if (projectWorkspace) {
        for (const { uri: sourceUri, source } of migrated) await refreshDoctrineDocument(project, sourceUri, source, projectWorkspace);
      }
    })();
    composerRootChecks.set(path, pending);
  }
  await pending;
}

async function semanticForQueryRoot(root: string | undefined): Promise<SemanticWorkspace> {
  if (shuttingDown) throw new ResponseError(LSPErrorCodes.RequestCancelled, 'SoPHP is shutting down.');
  const pending = root ? builtinRefreshesByRoot.get(root) : undefined;
  if (pending) return pending.then(() => semanticForQueryRoot(root));
  const workspace = await (root ? semanticForRoot(root) : semanticForKey('loose'));
  if (root) await ensurePhpStormMetadata(root, workspace);
  if (shuttingDown) throw new ResponseError(LSPErrorCodes.RequestCancelled, 'SoPHP is shutting down.');
  return workspace;
}

async function semanticForUri(uri: string): Promise<SemanticWorkspace> {
  const initialRoot = rootForUri(uri);
  const closing = initialRoot ? pendingDocumentClosesByRoot.get(initialRoot) : undefined;
  if (closing?.size) await Promise.allSettled([...closing]);
  if (indexingMode !== 'onDemand') {
    const root = rootForUri(uri);
    return semanticForQueryRoot(root);
  }
  await ensureComposerRootForUri(uri);
  const root = rootForUri(uri);
  return semanticForQueryRoot(root);
}

const SYMFONY_SERVICE_CONFIGS = ['config/services.yaml', 'config/services.yml', 'config/packages/services.yaml', 'config/packages/services.yml', 'config/symfony/services.yaml', 'config/symfony/services.yml', 'app/config/services.yaml', 'app/config/services.yml'];
const SYMFONY_SERVICE_XML_CONFIGS = ['config/services.xml', 'config/packages/services.xml', 'config/symfony/services.xml', 'app/config/services.xml'];
const SYMFONY_SERVICE_PHP_CONFIGS = ['config/services.php', 'config/packages/services.php', 'config/symfony/services.php', 'app/config/services.php'];
function isSymfonyServiceConfig(root: string, path: string): boolean {
  const normalized = relative(root, path).split(sep).join('/');
  return SYMFONY_SERVICE_CONFIGS.includes(normalized) || SYMFONY_SERVICE_XML_CONFIGS.includes(normalized) || SYMFONY_SERVICE_PHP_CONFIGS.includes(normalized)
    || symfonyServiceConfigPathsByRoot.get(root)?.has(resolve(path)) === true;
}
function affectsSymfonyContainerProvider(root: string, path: string): boolean {
  const normalized = relative(root, path).split(sep).join('/');
  return /^config\/.*\.(?:yaml|yml|xml|php)$/.test(normalized) || ['src/Kernel.php', 'app/AppKernel.php'].includes(normalized)
    || /^var\/cache\/dev\/[^/]*DebugContainer\.xml$/.test(normalized);
}
function symfonyServiceCatalog(root: string | undefined): SymfonyServiceFact[] {
  if (!root) return [];
  const entries = [...(symfonyServiceCatalogByRoot.get(root)?.values() ?? [])].flat();
  return [...new Map(entries.map((service) => [service.id, service])).values()].sort((left, right) => left.id.localeCompare(right.id));
}
function symfonyServiceRegistrations(root: string | undefined): SymfonyServiceFact[] {
  return root ? [...(symfonyServiceCatalogByRoot.get(root)?.values() ?? [])].flat() : [];
}
function uniqueSymfonyServiceRegistration(root: string, serviceId: string): SymfonyServiceFact | undefined {
  const matching = symfonyServiceRegistrations(root).filter((service) => service.id === serviceId);
  const preferred = matching.some((service) => service.origin !== 'compiled')
    ? matching.filter((service) => service.origin !== 'compiled') : matching;
  const unique = [...new Map(preferred.map((service) => [
    `${service.registrationUri}:${service.registrationStart}:${service.registrationEnd}`, service,
  ])).values()];
  return unique.length === 1 ? unique[0] : undefined;
}
function symfonyParameterCatalog(root: string | undefined): ExternalContainerParameterFact[] {
  if (!root) return [];
  return [...(symfonyParameterCatalogByRoot.get(root) ?? [])].sort((left, right) => left.id.localeCompare(right.id)
    || left.uri.localeCompare(right.uri) || left.start - right.start);
}
function uniqueSymfonyParameterRegistration(root: string, parameterId: string): ExternalContainerParameterFact | undefined {
  const matches = symfonyParameterCatalog(root).filter((parameter) => parameter.id === parameterId);
  const unique = [...new Map(matches.map((parameter) => [`${parameter.uri}:${parameter.start}:${parameter.end}`, parameter])).values()];
  return unique.length === 1 ? unique[0] : undefined;
}
async function symfonyAutowireForQuery(document: TextDocument, offset: number, workspace: SemanticWorkspace,
  cancelled: () => boolean): Promise<SymfonyAutowireResolution | undefined> {
  const root = rootForUri(document.uri);
  const facts = root ? completeContainerFactsByRoot.get(root) : undefined;
  if (!root || semanticProviders.filter(provider => provider.replacesContainerServices).length !== 1
    || facts?.revision === containerFactsRevision && facts.generation === indexingGeneration) {
    return cancelled() ? undefined : symfonyAutowireAt(document, offset, workspace);
  }
  const parameter = workspace.constructorParameterAt(document.uri, offset)
    ?? (workspace.methodParameterAt(document.uri, offset) ? workspace.requiredMethodParameterAt(document.uri, offset) : undefined)
    ?? workspace.requiredPropertyAt(document.uri, offset);
  if (root && parameter?.typeFqcns.length
    && semanticProviders.filter(provider => provider.replacesContainerServices).length === 1
    && !await ensureSymfonyContainerFactsForQuery(root, cancelled)) return undefined;
  return cancelled() ? undefined : symfonyAutowireAt(document, offset, workspace);
}

function symfonyAutowireAt(document: TextDocument, offset: number, workspace: SemanticWorkspace): SymfonyAutowireResolution | undefined {
  const root = rootForUri(document.uri); if (!root || !projectCompleteRoots.has(root)) return undefined;
  const parameter = workspace.constructorParameterAt(document.uri, offset) ?? workspace.requiredMethodParameterAt(document.uri, offset) ?? workspace.requiredPropertyAt(document.uri, offset);
  if (parameter && !parameter.explicitWiring) {
    const resolution = resolveSymfonyAutowireTypes(symfonyServiceCatalog(root), parameter.ownerFqcn, parameter.typeFqcns, parameter.typeOperator,
      (candidate, target) => workspace.isSubtype(candidate, target), parameter.name, parameter.targetName, parameter.requiredMethodName, parameter.requiredPropertyName, parameter.typeGroups, parameter.parameterIndex);
    if (resolution) return resolution;
  }
  if (parameter?.requiredPropertyName) {
    const matches = (symfonyCompiledPropertyArgumentsByRoot.get(root) ?? []).filter((fact) => fact.ownerFqcn.toLowerCase() === parameter.ownerFqcn.toLowerCase()
      && fact.property.toLowerCase() === parameter.requiredPropertyName!.toLowerCase()
      && parameter.typeFqcns.some((type) => workspace.isSubtype(fact.className, type)));
    const unique = [...new Map(matches.map((fact) => [`${fact.serviceId.toLowerCase()}\0${fact.className.toLowerCase()}`, fact])).values()];
    const fact = unique.length === 1 ? unique[0] : undefined;
    if (fact) return { serviceId: fact.serviceId, className: fact.className, uri: fact.uri, start: fact.start, end: fact.end, kind: 'compiled', inferredAlias: false };
  }
  const methodParameter = parameter?.callableFqcn ? parameter : workspace.methodParameterAt(document.uri, offset);
  if (!methodParameter?.callableFqcn) return undefined;
  const matches = (symfonyCompiledMethodArgumentsByRoot.get(root) ?? []).filter((fact) => fact.callableFqcn.toLowerCase() === methodParameter.callableFqcn!.toLowerCase()
    && (fact.parameter === methodParameter.name || fact.parameterIndex === methodParameter.parameterIndex) && (methodParameter.typeOperator === 'dnf'
      ? methodParameter.typeGroups.some((group) => group.every((type) => workspace.isSubtype(fact.className, type)))
      : methodParameter.typeOperator === 'intersection' ? methodParameter.typeFqcns.every((type) => workspace.isSubtype(fact.className, type))
        : methodParameter.typeFqcns.some((type) => workspace.isSubtype(fact.className, type))));
  const unique = [...new Map(matches.map((fact) => [`${fact.serviceId.toLowerCase()}\0${fact.className.toLowerCase()}`, fact])).values()];
  const fact = unique.length === 1 ? unique[0] : undefined;
  return fact ? { serviceId: fact.serviceId, className: fact.className, uri: fact.uri, start: fact.start, end: fact.end, kind: 'compiled', inferredAlias: false } : undefined;
}

async function persistCallableFacts(root: string, workspace: SemanticWorkspace): Promise<void> {
  const cache = callableFactCachesByRoot.get(root); if (!cache) return;
  const excludedUris = new Set(documents.all().filter((document) => rootForUri(document.uri) === root).map((document) => document.uri));
  const previous = callableFactCommitChains.get(root) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(async () => {
    const result = await cache.commit(workspace, excludedUris);
    if (result.written) connection.console.info(outputMessage(clientDiagnosticLanguage, 'callableFactsPersisted', String(result.facts), root));
  });
  callableFactCommitChains.set(root, current);
  try { await current; }
  finally { if (callableFactCommitChains.get(root) === current) callableFactCommitChains.delete(root); }
}

function scheduleCallableFactPersistence(root: string, workspace: SemanticWorkspace): void {
  if (!callableFactCachesByRoot.has(root)) return;
  const pending = callableFactCommitTimers.get(root); if (pending) clearTimeout(pending);
  callableFactCommitTimers.set(root, setTimeout(() => {
    callableFactCommitTimers.delete(root);
    void persistCallableFacts(root, workspace).catch(() => connection.console.warn(outputMessage(clientDiagnosticLanguage, 'callableCacheWriteFailed')));
  }, 750));
}

async function loadCallableFacts(root: string, workspace: SemanticWorkspace): Promise<void> {
  if (!cacheDirectory) return;
  const pending = callableFactCommitTimers.get(root); if (pending) { clearTimeout(pending); callableFactCommitTimers.delete(root); }
  await callableFactCommitChains.get(root)?.catch(() => undefined);
  const cache = await CallableFactCache.open(cacheDirectory, root); callableFactCachesByRoot.set(root, cache);
  const restored = cache.restore(workspace);
  connection.console.info(outputMessage(clientDiagnosticLanguage, 'callableFactsRestored', String(restored), root));
}

async function indexRoot(workspace: SemanticWorkspace, root: string, generation: number, shouldContinue: () => boolean = () => generation === indexingGeneration,
  onProgress?: (progress: IndexProgress) => void, onPreparingReferenceFacts?: () => void): Promise<void> {
  if (indexingMode === 'experimental' && experimentalReferenceSourceOnly && querySequence > 0) return;
  if (indexingMode === 'progressive' && process.memoryUsage().rss > referenceMemoryBudgetMiB * 1024 * 1024) {
    connection.console.info(`[reference-progressive] paused root=${root} rssMiB=${Math.ceil(process.memoryUsage().rss / 1048576)} budgetMiB=${referenceMemoryBudgetMiB}`);
    return;
  }
  completeRoots.delete(root);
  projectCompleteRoots.delete(root);
  referenceSourceReadyRoots.delete(root);
  referenceLightSummaries.delete(root);
  const sourceOnly = referenceSourceMode();
  let resolvePreparation: (ready: boolean) => void = () => undefined;
  const preparation: ReferenceSourcePreparation | undefined = sourceOnly ? {
    epoch: projectEpochs.get(root) ?? 0, files: 0, total: 0,
    ready: new Promise<boolean>((resolve) => { resolvePreparation = resolve; }),
    finish: (ready): void => { resolvePreparation(ready); resolvePreparation = (): void => undefined; },
  } : undefined;
  if (preparation) referenceSourcePreparations.set(root, preparation);
  try {
  const sourceWorkers = sourceOnly ? new CandidateWorkers(parserPaths(), 4) : undefined;
  if (sourceWorkers) referenceSourceWorkers = sourceWorkers;
  const initialQuerySequence = querySequence;
  let memoryLimitReported = false;
  const continueIndexing = (): boolean => {
    if (!shouldContinue() || sourceOnly && (projectEpochs.get(root) ?? 0) !== preparation?.epoch) return false;
    if (!sourceOnly || referenceSourceReadyRoots.get(root) === (projectEpochs.get(root) ?? 0)) return true;
    const adopted = adoptedReferenceSourcePreparations.get(root) === preparation
      && (projectEpochs.get(root) ?? 0) === preparation?.epoch;
    if (indexingMode !== 'progressive' && querySequence !== initialQuerySequence && !adopted) return false;
    if (indexingMode === 'progressive' && !adopted && process.memoryUsage().rss > referenceMemoryBudgetMiB * 1024 * 1024) {
      if (!memoryLimitReported) {
        memoryLimitReported = true;
        connection.console.info(`[reference-progressive] paused root=${root} rssMiB=${Math.ceil(process.memoryUsage().rss / 1048576)} budgetMiB=${referenceMemoryBudgetMiB}`);
      }
      return false;
    }
    return true;
  };
  const project = await composerProjectForRoot(root);
  projectMappingsByRoot.set(root, project ? allPsr4Mappings(project) : []);
  composerDisabledExtensionsByRoot.set(root, knownDisabledExtensions(project?.disabledExtensions));
  await runBuiltinWork(() => updateBuiltinForRoot(workspace, root));
  if (!continueIndexing()) return;
  const lightEntries = indexingMode === 'progressive'
    ? new Map<string, { hash: string; summary: ReturnType<typeof createSourceCandidateSummary> }>() : undefined;
  const restoreTiming = { validateMs: 0, summaryMs: 0, semanticMs: 0, factsMs: 0, count: 0 };
  const current = new Set<string>(); scanFilesByRoot.set(root, current);
  const doctrineFiles = new Map<string, DoctrineMethodFact[]>();
  const doctrinePropertyFiles = new Map<string, DoctrineAssociationPropertyFact[]>();
  const doctrineRepositoryLookupFiles = new Map<string, DoctrineRepositoryLookupFact[]>();
  let sourceReadyTask: Promise<void> | undefined;
  const sourceReads = new SourceStatBatches(continueIndexing, undefined, {
    readSource: true, maxSourceBytes: indexLimits.maxFileSizeBytes,
  });
  const syntaxParser = await parser();
  const acceptFacts = (uri: string, facts: ProjectPhpFileFacts): void => {
    if (facts.doctrineMethods.length) doctrineFiles.set(uri, facts.doctrineMethods);
    if (facts.doctrineProperties.length) doctrinePropertyFiles.set(uri, facts.doctrineProperties);
    if (facts.doctrineRepositoryLookups.length) doctrineRepositoryLookupFiles.set(uri, facts.doctrineRepositoryLookups);
  };
  const pausedSourceScan = testMode && testPauseNextQueries.has('indexSourceScan');
  if (pausedSourceScan) await pauseTestQuery('indexSourceScan');
  const result = await indexComposerSources(root, {
    project,
    limits: indexLimits,
    readConcurrency: sourceOnly ? 128 : 32,
    inspectSource: sourceReads.inspect,
    verifyCachedSourceHash: sourceOnly,
    onProgress: (progress): void => {
      if (preparation) { preparation.files = progress.files; preparation.total = progress.total; }
      onProgress?.(progress);
    },
    includeDependencies: indexingMode === 'experimental' && !sourceOnly,
    shouldContinue: continueIndexing,
    uriForPath: (path) => indexedUriForPath(root, path),
    prepareSource: sourceOnly ? ({ uri, source, hash }): Promise<PreparedCandidate | undefined> => sourceWorkers!.prepare({
      uri, source, hash, names: [], mode: 'symbol', deferBodies: false, forceFull: true, includeProjectFacts: true,
    }) : undefined,
    onSource: async ({ uri, path, source, hash, prepared }) => {
      if (testPauseNextQueries.has('indexProjectSource')) await pauseTestQuery('indexProjectSource');
      if (projectCompleteRoots.has(root) && testPauseNextQueries.has('indexDependencySource')) await pauseTestQuery('indexDependencySource');
      lightEntries?.set(resolve(path), { hash, summary: createSourceCandidateSummary(source, false) });
      const open = documents.all().find((document) => sameFilesystemPath(pathForUri(document.uri), path)); const effectiveSource = open?.getText() ?? source;
      const candidate = !open && prepared && typeof prepared === 'object' && (prepared as PreparedCandidate).uri === uri
        && (prepared as PreparedCandidate).hash === hash ? prepared as PreparedCandidate : undefined;
      current.add(uri);
      if (workspace.source(uri) !== effectiveSource || workspace.implementationState(uri) !== 'loaded') {
        if (sourceOnly && candidate?.facts?.kind === 'full') workspace.updatePrepared(uri, effectiveSource, candidate.facts);
        else workspace.update(uri, effectiveSource, Boolean(open));
      }
      const facts = sourceOnly && candidate?.projectFacts && effectiveSource === source
        ? candidate.projectFacts : analyzeProjectPhpFileFacts(syntaxParser, uri, effectiveSource);
      acceptFacts(uri, facts);
      const snapshot = workspace.snapshotForPersistence(uri);
      return snapshot && effectiveSource === source ? createCachedProjectPhpFile(snapshot, facts, hash) : undefined;
    },
    cache: cacheDirectory ? {
      directory: cacheDirectory,
      version: semanticIndexCacheVersion(phpVersionForRoot(root)),
      finalizePayload: sourceOnly ? (payload): unknown => {
        // Compact the existing validated format; oversized entries retain the
        // ordinary representation rather than losing cache coverage.
        try { return compressCachedProjectPhpFile(payload as ReturnType<typeof createCachedProjectPhpFile>); }
        catch { return payload; }
      } : undefined,
      prepareRestore: sourceOnly ? (payload, { uri, hash }): Promise<PreparedCandidateRestore | undefined> =>
        sourceWorkers!.restore({ uri, hash, payload: { semantic: payload }, deferBodies: false }) : undefined,
      restore: (payload, { uri, path, hash }, prepared): boolean => {
        const started = testMode ? performance.now() : 0;
        const open = documents.all().find((document) => sameFilesystemPath(pathForUri(document.uri), path));
        const candidate = prepared && typeof prepared === 'object' && (prepared as PreparedCandidateRestore).kind === 'restored'
          && (prepared as PreparedCandidateRestore).uri === uri && (prepared as PreparedCandidateRestore).hash === hash
          ? prepared as PreparedCandidateRestore : undefined;
        const restored = !open && candidate?.semantic
          ? candidate.semantic : restoreCachedProjectPhpFile(decompressCachedProjectPhpFile(payload) ?? payload, uri, open?.getText());
        if (!restored) return false;
        if (testMode) restoreTiming.validateMs += performance.now() - started;
        const summaryStarted = testMode ? performance.now() : 0;
        lightEntries?.set(resolve(path), { hash, summary: createSourceCandidateSummary(restored.semantic.implementation.source, false) });
        if (testMode) restoreTiming.summaryMs += performance.now() - summaryStarted;
        const semanticStarted = testMode ? performance.now() : 0;
        if (open) {
          if (workspace.source(uri) !== open.getText() || workspace.implementationState(uri) !== 'loaded')
            workspace.update(uri, open.getText(), true);
        } else if (workspace.source(uri) !== restored.semantic.implementation.source || workspace.implementationState(uri) !== 'loaded') {
          if (!workspace.restoreDeclaration(restored.semantic, uri)) return false;
        }
        if (testMode) restoreTiming.semanticMs += performance.now() - semanticStarted;
        const factsStarted = testMode ? performance.now() : 0;
        current.add(uri); acceptFacts(uri, restored.facts);
        if (testMode) { restoreTiming.factsMs += performance.now() - factsStarted; restoreTiming.count += 1; }
        return true;
      },
    } : undefined,
    onProjectComplete: async (): Promise<void> => {
      if (!continueIndexing()) return;
      if (lightEntries?.size === current.size) {
        referenceLightSummaries.set(root, { epoch: projectEpochs.get(root) ?? 0, entries: lightEntries });
        connection.console.info(`[reference-progressive] light ready root=${root} files=${lightEntries.size}`);
      }
      await applyPendingFiles(); pendingRoots.clear();
      const projectCurrent = new Set(current);
      for (const stale of projectIndexedUrisByRoot.get(root) ?? []) if (!projectCurrent.has(stale) && !documents.get(stale)) workspace.remove(stale);
      projectIndexedUrisByRoot.set(root, projectCurrent);
      projectCompleteRoots.add(root);
      if (sourceOnly) {
        onPreparingReferenceFacts?.();
        indexedUrisByRoot.set(root, projectCurrent);
        doctrineMethodsByRoot.set(root, doctrineFiles);
        doctrinePropertiesByRoot.set(root, doctrinePropertyFiles);
        doctrineRepositoryLookupsByRoot.set(root, doctrineRepositoryLookupFiles);
        workspace.replaceExternalFacts(semanticFacts('doctrine', String(generation), {
          methods: mergedDoctrineMethods(doctrineFiles), properties: [...doctrinePropertyFiles.values()].flat(),
          literalMethodReturns: [...doctrineRepositoryLookupFiles.values()].flat(),
        }));
        sourceReadyTask = (async (): Promise<void> => {
          await refreshSemanticProviders(root, generation, workspace, continueIndexing, async () => {
            await loadCallableFacts(root, workspace);
            if (routeProviders.length && continueIndexing()) {
              try { await availableSymfonyRoutes(root, () => !continueIndexing()); }
              catch (error) { connection.console.warn(outputMessage(clientDiagnosticLanguage, 'routePrewarmFailed', String(error))); }
            }
            if (continueIndexing()) {
              referenceSourceReadyRoots.set(root, projectEpochs.get(root) ?? 0);
              preparation?.finish(true);
              connection.console.info(outputMessage(clientDiagnosticLanguage, 'referenceFactsReady', root));
              for (const open of documents.all()) {
                if (rootForUri(open.uri) !== root) continue;
                const pending = pendingReferenceSelections.get(open.uri);
                if (pending?.version === open.version) scheduleReferencePrewarm(open, root, workspace, pending.position);
              }
            }
          });
        })().catch((error: unknown) => connection.console.warn(outputMessage(clientDiagnosticLanguage, 'sourcePreparationFailed', String(error))));
      }
      for (const resolveReady of projectCompleteWaiters.get(root) ?? []) resolveReady();
      projectCompleteWaiters.delete(root);
      connection.console.info(outputMessage(clientDiagnosticLanguage, 'projectSourceIndexReady', String(projectCurrent.size), root,
        outputMessage(clientDiagnosticLanguage, sourceOnly ? 'referenceFactsPreparing' : indexingMode === 'experimental' ? 'dependencyIndexingContinues' : 'projectIndexComplete')));
    },
  }).finally(() => {
    sourceWorkers?.dispose();
    if (referenceSourceWorkers === sourceWorkers) referenceSourceWorkers = undefined;
  }).finally(() => sourceReads.close());
  if (result.projectComplete && continueIndexing()) {
    projectCompleteRoots.add(root);
    for (const resolveReady of projectCompleteWaiters.get(root) ?? []) resolveReady();
    projectCompleteWaiters.delete(root);
    const pausedFinalization = testMode && testPauseNextQueries.has('indexSourceFinalization');
    if (pausedFinalization) await pauseTestQuery('indexSourceFinalization');
    if (sourceOnly) {
      // Project sources were pruned at onProjectComplete. Queries can hydrate
      // vendor implementations while the source cache finishes writing; those
      // files are outside this scan and must survive its final publication.
      indexedUrisByRoot.set(root, new Set([...current, ...(indexedUrisByRoot.get(root) ?? [])]));
    } else {
      for (const stale of indexedUrisByRoot.get(root) ?? []) if (!current.has(stale) && !documents.get(stale)) workspace.remove(stale);
      indexedUrisByRoot.set(root, current);
    }
    if (pausedFinalization) connection.console.info(`[test-index-finalization-completed] root=${root}`);
    // Progressive preparation shares the bounded context scan with queries;
    // clearing here could discard its publication after the source cache commit.
    if (indexingMode !== 'progressive') interopContextsByRoot.delete(root);
    if (sourceOnly) await sourceReadyTask;
    else {
      doctrineMethodsByRoot.set(root, doctrineFiles);
      doctrinePropertiesByRoot.set(root, doctrinePropertyFiles);
      doctrineRepositoryLookupsByRoot.set(root, doctrineRepositoryLookupFiles);
      workspace.replaceExternalFacts(semanticFacts('doctrine', String(generation), {
        methods: mergedDoctrineMethods(doctrineFiles), properties: [...doctrinePropertyFiles.values()].flat(),
        literalMethodReturns: [...doctrineRepositoryLookupFiles.values()].flat(),
      }));
      await refreshSemanticProviders(root, generation, workspace, continueIndexing);
      await loadCallableFacts(root, workspace);
    }
    // A complete source scan is not yet a complete reference index: providers
    // may still contribute service, event, route and external type facts.
    if (result.complete && continueIndexing()) completeRoots.add(root);
    await Promise.all(documents.all().filter((candidate) => rootForUri(candidate.uri) === root).map((document) => publishDocumentDiagnostics(document)));
  }
  if (pausedSourceScan) connection.console.info(`[test-index-scan-completed] root=${root} warnings=${result.warnings.length}`);
  // Shutdown or a newer scan can invalidate the result while indexing awaits I/O.
  // Keep active-scan warnings, but do not publish abandoned results to the client.
  if (shuttingDown || generation !== indexingGeneration) return;
  connection.console.info(outputMessage(clientDiagnosticLanguage, 'phpFilesIndexed', String(result.files), String(result.bytes), String(result.cached), root, String(result.complete), String(workspace.deferredImplementationCount())));
  if (testMode) connection.console.info(`[index:restore-timing] ${JSON.stringify(restoreTiming)}`);
  for (const warning of result.warnings) connection.console.warn(warning);
  } finally {
    preparation?.finish(false);
    if (preparation && referenceSourcePreparations.get(root) === preparation) referenceSourcePreparations.delete(root);
    if (preparation && adoptedReferenceSourcePreparations.get(root) === preparation) adoptedReferenceSourcePreparations.delete(root);
  }
}

function mergedInteropContexts(root: string): ControllerTemplateContext[] {
  const contexts = [...(interopContextsByRoot.get(root)?.values() ?? [])].flat();
  const templates = [...new Set(contexts.map((item) => item.template))];
  return templates.flatMap((template) => {
    const merged = mergeControllerContexts(contexts.filter((item) => item.template === template));
    return merged ? [merged] : [];
  });
}

function serializedInteropType(type: string | undefined): SerializedPhpType {
  if (!type) return { kind: 'unknown', reason: 'missing member type' };
  const clean = type.replace(/\s+/g, '').replace(/^\?/, 'null|');
  const separator = clean.includes('|') ? '|' : clean.includes('&') ? '&' : undefined;
  if (separator) return { kind: separator === '|' ? 'union' : 'intersection', types: clean.split(separator).map(serializedInteropType) };
  const primitives = new Set(['bool', 'int', 'float', 'string', 'array', 'object', 'callable', 'iterable', 'resource', 'null', 'void', 'never', 'mixed']);
  return primitives.has(clean.toLowerCase())
    ? { kind: 'primitive', name: clean.toLowerCase() as Extract<SerializedPhpType, { kind: 'primitive' }>['name'] }
    : { kind: 'named', name: clean.replace(/^\\/, '') };
}

function namedInteropTypes(type: SerializedPhpType): string[] {
  if (type.kind === 'named') return [type.name];
  return type.kind === 'union' || type.kind === 'intersection' ? type.types.flatMap(namedInteropTypes) : [];
}

async function interopTypes(workspace: SemanticWorkspace, root: string, contexts: ControllerTemplateContext[]): Promise<Record<string, PhpInteropType>> {
  const pending = contexts.flatMap((context) => context.variables.flatMap((variable) => namedInteropTypes(variable.type)));
  const result: Record<string, PhpInteropType> = {};
  while (pending.length && Object.keys(result).length < 250) {
    const fqcn = pending.shift()!; if (result[fqcn]) continue;
    await hydrateCanonicalTypes(workspace, root, [fqcn]);
    const declaration = workspace.typeByFqcn(fqcn); if (!declaration) continue;
    const publicMembers = workspace.publicTypeMembers(fqcn);
    const propertyNames = new Set(publicMembers.filter((member) => member.kind === 'property').map((member) => member.name));
    const members = publicMembers.flatMap((member) => {
      if (member.kind !== 'method' && member.kind !== 'property') return [];
      const resolved = workspace.resolvedMemberReturnType(member); const type = serializedInteropType(resolved);
      pending.push(...namedInteropTypes(type));
      const getter = member.kind === 'method' && member.parameters.length === 0
        ? /^(?:get|is|has)([A-Z].*)$/.exec(member.name)?.[1] : undefined;
      const alias = getter ? `${getter[0]!.toLowerCase()}${getter.slice(1)}` : undefined;
      const memberSource = workspace.source(member.uri); const memberPosition = memberSource === undefined ? undefined : TextDocument.create(member.uri, 'php', 0, memberSource).positionAt(member.start);
      const location = { uri: member.uri, start: member.start, end: member.end, line: memberPosition?.line, character: memberPosition?.character, snapshotVersion: String(indexingGeneration) };
      const original = { name: member.name, kind: member.kind, type, signature: member.kind === 'method' ? `${member.name}(${member.parameters.map(displayPhpParameter).join(', ')})` : undefined, location };
      return alias && !propertyNames.has(alias) ? [original, { name: alias, kind: 'property' as const, type, location }] : [original];
    });
    result[fqcn] = { name: fqcn, members, location: { uri: declaration.uri, start: declaration.start, end: declaration.end, snapshotVersion: String(indexingGeneration) } };
  }
  return result;
}

function mayDeclareCompactFunction(source: string): boolean {
  return /\bfunction\b/i.test(source) && /\bcompact\b/i.test(source);
}

async function refreshInteropDocument(document: TextDocument): Promise<void> {
  const root = rootForUri(document.uri); if (!root) return;
  const version = document.version;
  if (testPauseNextQueries.has('interopDocument')) await pauseTestQuery('interopDocument');
  // Open/change notifications can reach this continuation after diagnostics
  // stopped for shutdown. Reuse the query cancellation boundary before setup.
  const workspace = await semanticForQueryRoot(root);
  const current = (): boolean => !shuttingDown && documents.get(document.uri) === document && document.version === version;
  if (!current()) return;
  const source = document.getText(); const snapshotVersion = String(version);
  const previouslyRelevant = compactFunctionDocumentUris.has(document.uri);
  const currentlyRelevant = mayDeclareCompactFunction(source);
  if (currentlyRelevant) compactFunctionDocumentUris.add(document.uri); else compactFunctionDocumentUris.delete(document.uri);
  const scopes = [{ uri: document.uri, source, snapshotVersion }];
  if (previouslyRelevant || currentlyRelevant) {
    for (const uri of interopContextsByRoot.get(root)?.keys() ?? []) {
      if (uri === document.uri) continue;
      const controllerSource = workspace.source(uri);
      if (controllerSource && /render|template/i.test(controllerSource)) {
        scopes.push({ uri, source: controllerSource, snapshotVersion: String(documents.get(uri)?.version ?? indexingGeneration) });
      }
    }
  }
  await runControllerContextProvider(root, indexingGeneration, workspace, current, scopes);
  if (!current()) return;
  connection.sendNotification('phpCompanion/interop/invalidated', { protocolVersion: INTEROP_PROTOCOL_VERSION, projectId: indexedUriForPath(root, root), snapshotVersion: String(indexingGeneration), changedUris: scopes.map((scope) => scope.uri) });
  if (testMode) connection.console.info(`[test-interop-document-refreshed] uri=${document.uri} version=${version}`);
}

async function refreshDoctrineDocument(root: string, uri: string, source: string, workspace: SemanticWorkspace): Promise<void> {
  if (testPauseNextQueries.has('declarationFacts')) await pauseTestQuery('declarationFacts');
  const byFile = doctrineMethodsByRoot.get(root) ?? new Map<string, DoctrineMethodFact[]>();
  const propertiesByFile = doctrinePropertiesByRoot.get(root) ?? new Map<string, DoctrineAssociationPropertyFact[]>();
  const lookupsByFile = doctrineRepositoryLookupsByRoot.get(root) ?? new Map<string, DoctrineRepositoryLookupFact[]>();
  const facts = analyzeProjectPhpFileFacts(await parser(), uri, source);
  const canonicalRepository = workspace.typeByFqcn('Doctrine\\ORM\\EntityRepository');
  byFile.set(uri, canonicalRepository?.uri === uri
    ? [...facts.doctrineMethods, ...doctrineQueryMethodFacts({
      uri: canonicalRepository.uri, start: canonicalRepository.start, end: canonicalRepository.end,
    })] : facts.doctrineMethods);
  propertiesByFile.set(uri, facts.doctrineProperties);
  lookupsByFile.set(uri, facts.doctrineRepositoryLookups);
  doctrineMethodsByRoot.set(root, byFile);
  doctrinePropertiesByRoot.set(root, propertiesByFile);
  doctrineRepositoryLookupsByRoot.set(root, lookupsByFile);
  workspace.replaceExternalFacts(semanticFacts('doctrine', String(indexingGeneration), {
    methods: mergedDoctrineMethods(byFile), properties: [...propertiesByFile.values()].flat(), literalMethodReturns: [...lookupsByFile.values()].flat(),
  }));
  if (testMode) connection.console.info(`[test-declaration-facts-refreshed] uri=${uri}`);
}

async function ensureDoctrineQueryFacts(root: string, workspace: SemanticWorkspace): Promise<void> {
  const repository = workspace.typeByFqcn('Doctrine\\ORM\\EntityRepository');
  if (!repository) return;
  if (![...(doctrineMethodsByRoot.get(root)?.values() ?? [])].some((methods) => methods.some((method) =>
    method.ownerFqcn.toLowerCase() === 'doctrine\\orm\\querybuilder' && method.name === 'getQuery'))) {
    const path = pathForUri(repository.uri);
    const source = workspace.source(repository.uri) ?? (path ? await readFile(path, 'utf8').catch(() => undefined) : undefined);
    if (source !== undefined) await refreshDoctrineDocument(root, repository.uri, source, workspace);
  }
  await hydrateCanonicalTypes(workspace, root, ['Doctrine\\ORM\\QueryBuilder', 'Doctrine\\ORM\\Query']);
  if (workspace.directDeclarationDependencies('Doctrine\\ORM\\Query').some((name) => name.toLowerCase() === 'doctrine\\orm\\abstractquery'))
    await hydrateCanonicalTypes(workspace, root, ['Doctrine\\ORM\\AbstractQuery']);
}

function removeDoctrineDocument(root: string, uri: string, workspace: SemanticWorkspace): void {
  const byFile = doctrineMethodsByRoot.get(root); byFile?.delete(uri);
  const propertiesByFile = doctrinePropertiesByRoot.get(root); propertiesByFile?.delete(uri);
  const lookupsByFile = doctrineRepositoryLookupsByRoot.get(root); lookupsByFile?.delete(uri);
  workspace.replaceExternalFacts(semanticFacts('doctrine', String(indexingGeneration), {
    methods: mergedDoctrineMethods(byFile), properties: [...(propertiesByFile?.values() ?? [])].flat(), literalMethodReturns: [...(lookupsByFile?.values() ?? [])].flat(),
  }));
}

async function provenOnDemandExternalMethodCalls<T extends { callable: string; start: number; end: number }>(workspace: SemanticWorkspace,
  root: string, document: TextDocument, candidates: T[], additionalProof: (item: T,
    uniqueAutoloadMethod: (callable: string, uri: string) => boolean) => boolean = () => true): Promise<T[]> {
  if (!candidates.length) return [];
  const candidateRevision = workspace.revision();
  const paused = testMode && testPauseNextQueries.has('constructorDiagnostics')
    && candidates.some(item => workspace.constructorCallSource(document.uri,item.start,item.end,item.callable));
  if (paused) await pauseTestQuery('constructorDiagnostics');
  const project = await composerProjectForRoot(root);
  if (!project?.inputEvidence?.complete) return [];
  const generated = await loadGeneratedClassmap(project);
  if (generated.kind === 'invalid') return [];
  const mappings = allPsr4Mappings(project);
  const canonicalAutoloadType = (type: TypeInfo): boolean => {
    if (type.uri.startsWith('php-companion-builtin:')) return true;
    const owner = type.fqcn, declarationPath = pathForUri(type.uri);
    const mappedPath = generated.kind === 'complete' ? generated.classes.get(owner.toLowerCase()) : undefined;
    if (mappedPath) return Boolean(declarationPath && resolve(mappedPath) === resolve(declarationPath));
    if (declarationPath && [...project.classmap, ...project.files,
      ...project.dependencies.flatMap((dependency) => [...dependency.classmap, ...dependency.files])]
      .some((base) => pathWithin(base, declarationPath))) return false;
    const expectedPaths = new Set(resolvePsr4Class(owner, mappings).map((path) => resolve(path)));
    return Boolean(declarationPath && expectedPaths.size === 1 && expectedPaths.has(resolve(declarationPath)));
  };
  const uniqueAutoloadMethod = (callable: string, uri: string): boolean => {
    const separator = callable.lastIndexOf('::'); if (separator < 0) return false;
    const owner = callable.slice(0,separator), shortName = owner.slice(owner.lastIndexOf('\\')+1);
    const declarations = workspace.typeDeclarationsNamed(shortName).filter(type => type.fqcn.toLowerCase() === owner.toLowerCase());
    return declarations.length === 1 && declarations[0]!.kind === 'class' && declarations[0]!.uri === uri
      && !uri.startsWith('php-companion-builtin:') && canonicalAutoloadType(declarations[0]!);
  };
  const proven = candidates.filter((item) => {
    const construction = workspace.constructorCallSource(document.uri,item.start,item.end,item.callable);
    if (construction) return workspace.revision() === candidateRevision
      && construction.signature.uri !== document.uri
      && !construction.signature.uri.startsWith('php-companion-builtin:')
      && construction.dependencies.every(type => type.uri === document.uri || canonicalAutoloadType(type))
      && additionalProof(item,uniqueAutoloadMethod);
    const separator = item.callable.lastIndexOf('::');
    const owner = item.callable.slice(0, separator);
    const callOpen = /^\s*\(/.exec(document.getText().slice(item.end));
    const signature = workspace.signature(document.uri, item.start)
      ?? (callOpen ? workspace.signature(document.uri, item.end + callOpen[0].length) : undefined);
    if (signature?.kind !== 'method' || signature.synthetic !== undefined
      || signature.uri === document.uri || signature.fqcn.toLowerCase() !== item.callable.toLowerCase()
      || !uniqueAutoloadMethod(item.callable, signature.uri)) return false;
    return additionalProof(item, uniqueAutoloadMethod)
      && (workspace.isFinalClass(owner) || signature.final === true
        || workspace.stableLocalExactObjectReceiver(document.uri, item.start, owner));
  });
  if (paused) connection.console.info(`[test-constructor-proof] revision=${candidateRevision} current=${workspace.revision()} proven=${proven.length}`);
  return proven;
}

async function provenOnDemandExternalArguments(workspace: SemanticWorkspace, root: string,
  document: TextDocument): Promise<ReturnType<SemanticWorkspace['incompatibleArguments']>> {
  const nativeSources = new Map<ReturnType<SemanticWorkspace['incompatibleArguments']>[number],
    NonNullable<ReturnType<SemanticWorkspace['nativeScalarReturnMethodCall']>>>();
  const candidates = workspace.incompatibleArguments(document.uri).filter((item) => {
    if (!item.callable.includes('::')) return false;
    if (workspace.directScalarLiteralArgument(document.uri, item.start, item.end, item.actualType)
      || workspace.directQuotedStringArgument(document.uri, item.start, item.end, item.actualType)
      || workspace.stableLocalScalarLiteralArgument(document.uri, item.start, item.end, item.actualType)) return true;
    const source = workspace.nativeScalarReturnMethodCall(document.uri, item.start, item.end, item.actualType)
      ?? workspace.stableLocalNativeScalarReturnArgument(document.uri, item.start, item.end, item.actualType);
    if (source) nativeSources.set(item, source);
    return Boolean(source);
  });
  return provenOnDemandExternalMethodCalls(workspace, root, document, candidates, (item, uniqueAutoloadMethod) => {
    const source = nativeSources.get(item);
    return !source || source.uri !== document.uri && uniqueAutoloadMethod(source.callable, source.uri);
  });
}

async function provenOnDemandExternalNamedArguments(workspace: SemanticWorkspace, root: string,
  document: TextDocument): Promise<ReturnType<SemanticWorkspace['unknownNamedArguments']>> {
  return provenOnDemandExternalMethodCalls(workspace, root, document,
    workspace.unknownNamedArguments(document.uri).filter((item) => item.callable.includes('::')));
}

async function provenOnDemandExternalMissingArguments(workspace: SemanticWorkspace, root: string,
  document: TextDocument): Promise<ReturnType<SemanticWorkspace['missingRequiredArguments']>> {
  return provenOnDemandExternalMethodCalls(workspace, root, document,
    workspace.missingRequiredArguments(document.uri).filter((item) => item.callable.includes('::')));
}

async function publishDocumentDiagnostics(document: TextDocument, coalesceMs = 0, onlyIfChanged = false,
  collect?: (diagnostics: Diagnostic[]) => void): Promise<void> {
  if (shuttingDown || (cliDiagnostics && !collect)) return;
  const diagnosticStarted = testMode ? performance.now() : 0;
  const version = document.version;
  if (coalesceMs > 0) {
    await new Promise<void>((resolve) => setTimeout(resolve, coalesceMs));
    if (documents.get(document.uri) !== document || document.version !== version) return;
  }
  let workspace: SemanticWorkspace;
  try { workspace = await semanticForUri(document.uri); }
  catch (error) { if (shuttingDown) return; throw error; }
  if (shuttingDown) return;
  const root = rootForUri(document.uri);
  const targetPhpVersion = phpVersionForUri(document.uri);
  const semanticTerminators = isSyntaxAvailable(targetPhpVersion, '8.1')
    ? workspace.neverReturningCalls(document.uri, !root || !completeRoots.has(root)) : [];
  const syntaxParser = await parser();
  if (shuttingDown) return;
  const namespace = await expectedNamespace(document.uri);
  if (shuttingDown || documents.get(document.uri) !== document || document.version !== version) return;
  const result = analyzePhpDocument(document, syntaxParser, targetPhpVersion, namespace, semanticTerminators, clientDiagnosticLanguage);
  const typeSymbolKinds = new Set<SymbolKind>([SymbolKind.Class, SymbolKind.Interface, SymbolKind.Struct, SymbolKind.Enum]);
  const documentPath = pathForUri(document.uri); const typeSymbols = result.symbols.filter((symbol) => typeSymbolKinds.has(symbol.kind));
  const primaryType = typeSymbols.length === 1 ? typeSymbols[0] : undefined;
  const project = root && documentPath && primaryType ? await composerProjectForRoot(root) : undefined;
  if (shuttingDown || documents.get(document.uri) !== document || document.version !== version) return;
  const classmapPath = Boolean(project && documentPath && !isAutoloadPathExcluded(project, documentPath)
    && [...project.classmap, ...project.files,
      ...project.dependencies.flatMap((dependency) => [...dependency.classmap, ...dependency.files])]
      .some((base) => pathWithin(base, documentPath)));
  if (documentPath && primaryType && namespace !== undefined && !classmapPath
    && result.diagnostics.every((diagnostic) => diagnostic.code !== 'php.syntax' && diagnostic.code !== 'php.namespace.psr4')) {
    const expectedName = basename(documentPath, '.php');
    if (primaryType.name !== expectedName) {
      const targetPath = resolve(dirname(documentPath), `${primaryType.name}.php`);
      result.diagnostics.push({
        range: primaryType.selectionRange, severity: DiagnosticSeverity.Warning, code: 'php.type.filename', source: 'SoPHP',
        message: diagnosticMessage(clientDiagnosticLanguage, 'filename', primaryType.name),
        data: { expectedUri: root ? indexedUriForPath(root, targetPath) : pathToFileURL(targetPath).toString() },
      });
    }
  }
  if (result.diagnostics.every((diagnostic) => diagnostic.code !== 'php.syntax')) result.diagnostics.push(...workspace.unusedImports(document.uri).map((item) => ({
    range: { start: document.positionAt(item.statementStart), end: document.positionAt(item.statementEnd) },
    severity: DiagnosticSeverity.Hint,
    tags: [DiagnosticTag.Unnecessary],
    code: 'php.import.unused',
    source: 'SoPHP',
    message: diagnosticMessage(clientDiagnosticLanguage, 'unusedImport',
      diagnosticMessage(clientDiagnosticLanguage, item.kind === 'class' ? 'importClass' : item.kind === 'function' ? 'importFunction' : 'importConst'), item.name),
    data: { statementStart: item.statementStart, statementEnd: item.statementEnd },
  })));
  result.diagnostics.push(...workspace.undefinedVariables(document.uri).map((variable) => ({
    range: { start: document.positionAt(variable.start), end: document.positionAt(variable.end) },
    severity: variable.reason === 'unbound-this' ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
    code: variable.reason === 'unbound-this' ? 'php.variable.unbound-this'
      : variable.scopeId === '@global' ? 'php.variable.possiblyUndefined' : 'php.variable.undefined',
    source: 'SoPHP',
    message: variable.reason === 'unbound-this'
      ? diagnosticMessage(clientDiagnosticLanguage, 'unboundThis')
      : diagnosticMessage(clientDiagnosticLanguage, variable.scopeId === '@global' ? 'possiblyUndefinedVariable' : 'undefinedVariable', variable.name),
  })));
  if (result.diagnostics.every((diagnostic) => diagnostic.code !== 'php.syntax')
    && SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.0')) result.diagnostics.push(...workspace.argumentOrderProblems(document.uri)
    .filter((problem) => !problem.minimumPhpVersion
      || SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf(problem.minimumPhpVersion))
    .map((problem) => ({
    range: { start: document.positionAt(problem.start), end: document.positionAt(problem.end) },
    severity: DiagnosticSeverity.Error,
    code: `php.argument.${problem.kind}`,
    source: 'SoPHP',
    message: problem.kind === 'duplicate-named'
      ? diagnosticMessage(clientDiagnosticLanguage, 'duplicateNamedArgument', String(problem.name))
      : problem.kind === 'unpack-after-named' ? diagnosticMessage(clientDiagnosticLanguage, 'unpackAfterNamed')
        : diagnosticMessage(clientDiagnosticLanguage, 'positionalAfterNamed'),
  })));
  if (result.diagnostics.every((diagnostic) => diagnostic.code !== 'php.syntax') && (!root || !completeRoots.has(root))) {
    result.diagnostics.push(...workspace.phpDocTypeConflicts(document.uri, true).map((conflict) => ({
      range: { start: document.positionAt(conflict.start), end: document.positionAt(conflict.end) },
      severity: DiagnosticSeverity.Warning,
      code: 'php.phpdoc.type-conflict',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'phpDocTypeConflict', conflict.subject, conflict.phpDocType, conflict.nativeType),
    })));
    if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.0')) result.diagnostics.push(...workspace.unknownNamedArguments(document.uri, true).map((call) => ({
      range: { start: document.positionAt(call.start), end: document.positionAt(call.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.argument.unknown-named',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'unknownNamedArgument', call.callable, call.name),
    })));
    if (root && indexingMode === 'onDemand'
      && SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.0')) {
      result.diagnostics.push(...(await provenOnDemandExternalNamedArguments(workspace, root, document)).map((call) => ({
        range: { start: document.positionAt(call.start), end: document.positionAt(call.end) },
        severity: DiagnosticSeverity.Error,
        code: 'php.argument.unknown-named',
        source: 'SoPHP',
        message: diagnosticMessage(clientDiagnosticLanguage, 'unknownNamedArgument', call.callable, call.name),
      })));
    }
    result.diagnostics.push(...workspace.missingRequiredArguments(document.uri, true).map((call) => ({
      range: { start: document.positionAt(call.start), end: document.positionAt(call.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.argument.missing-required',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, call.parameters.length === 1 ? 'missingArgument' : 'missingArguments',
        call.callable, call.parameters.map((name) => `$${name}`).join(', ')),
    })));
    if (root && indexingMode === 'onDemand') {
      result.diagnostics.push(...(await provenOnDemandExternalMissingArguments(workspace, root, document)).map((call) => ({
        range: { start: document.positionAt(call.start), end: document.positionAt(call.end) },
        severity: DiagnosticSeverity.Error,
        code: 'php.argument.missing-required',
        source: 'SoPHP',
        message: diagnosticMessage(clientDiagnosticLanguage, call.parameters.length === 1 ? 'missingArgument' : 'missingArguments',
          call.callable, call.parameters.map((name) => `$${name}`).join(', ')),
      })));
    }
    result.diagnostics.push(...workspace.incompatibleArguments(document.uri, true).map((argument) => ({
      range: { start: document.positionAt(argument.start), end: document.positionAt(argument.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.argument.type-mismatch',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'argumentTypeMismatch', argument.callable, argument.parameter, argument.expectedType, argument.actualType),
    })));
    if (root && indexingMode === 'onDemand') result.diagnostics.push(...(await provenOnDemandExternalArguments(workspace, root, document))
      .map((argument) => ({
        range: { start: document.positionAt(argument.start), end: document.positionAt(argument.end) },
        severity: DiagnosticSeverity.Error,
        code: 'php.argument.type-mismatch',
        source: 'SoPHP',
        message: diagnosticMessage(clientDiagnosticLanguage, 'argumentTypeMismatch',
          argument.callable, argument.parameter, argument.expectedType, argument.actualType),
      })));
  }
  const kindLabels = { class: 'kindClass', interface: 'kindInterface', trait: 'kindTrait', enum: 'kindEnum' } as const;
  if (result.diagnostics.every((diagnostic) => diagnostic.code !== 'php.syntax')) {
    if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.2')) result.diagnostics.push(...workspace.dynamicPropertyCreations(document.uri, !root || !completeRoots.has(root)).map((property) => ({
      range: { start: document.positionAt(property.start), end: document.positionAt(property.end) },
      severity: DiagnosticSeverity.Warning,
      code: 'php.property.dynamic-deprecated',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'dynamicProperty', property.ownerFqcn, property.name),
    })));
    if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.2')) result.diagnostics.push(...workspace.invalidAllowDynamicProperties(document.uri).map((item) => ({
      range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.attribute.invalid-allow-dynamic-properties',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'invalidAllowDynamicProperties',
        diagnosticMessage(clientDiagnosticLanguage, item.readonlyClass ? 'readonlyClassKind' : kindLabels[item.kind]), item.typeFqcn),
    })));
    result.diagnostics.push(...workspace.incompatibleReturns(document.uri, !root || !completeRoots.has(root)).map((returned) => ({
      range: { start: document.positionAt(returned.start), end: document.positionAt(returned.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.return.type-mismatch',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'returnTypeMismatch', returned.callable, returned.expectedType, returned.actualType),
    })));
    result.diagnostics.push(...workspace.incompatibleAssignments(document.uri, !root || !completeRoots.has(root)).map((assignment) => ({
      range: { start: document.positionAt(assignment.start), end: document.positionAt(assignment.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.assignment.type-mismatch',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'assignmentTypeMismatch', assignment.variable, assignment.expectedType, assignment.actualType),
    })));
  }
  if (result.diagnostics.every((diagnostic) => diagnostic.code !== 'php.syntax') && root && completeRoots.has(root)) {
    const disabledExtensions = new Set(disabledExtensionsForRoot(root));
    const catalog = disabledExtensions.size ? await phpExtensionSymbolCatalog(targetPhpVersion) : undefined;
    const disabledOwners = (owners: Set<ConfigurablePhpExtension> | undefined): ConfigurablePhpExtension[] => {
      if (!owners?.size || [...owners].some((extension) => !disabledExtensions.has(extension))) return [];
      return [...owners].sort();
    };
    const knownGlobalFunctions = new Set(catalog ? [...catalog.functions].filter(([fqcn, owners]) => !fqcn.includes('\\') && disabledOwners(owners).length).map(([fqcn]) => fqcn) : []);
    const knownGlobalConstants = new Set(catalog ? [...catalog.constants].filter(([fqcn, owners]) => !fqcn.includes('\\') && disabledOwners(owners).length).map(([fqcn]) => fqcn) : []);
    const unresolvedNewTypes = workspace.unresolvedNewTypes(document.uri);
    const unresolvedTypes = workspace.unresolvedTypeReferences(document.uri);
    const names = [...unresolvedNewTypes, ...unresolvedTypes].map(type => type.fqcn);
    const bootstrapTypes = await withBootstrapDeclarations(document, names, graph => new Set(names.filter(name => graph.typeByFqcn(name))));
    const unresolvedFunctions = workspace.unresolvedFunctions(document.uri, knownGlobalFunctions);
    const unresolvedConstants = workspace.unresolvedConstants(document.uri, knownGlobalConstants);
    const unavailableUses = new Map<string, { start: number; end: number; kind: 'type' | 'function' | 'constant'; fqcn: string; extensions: ConfigurablePhpExtension[] }>();
    const registerUnavailable = (kind: 'type' | 'function' | 'constant', item: { start: number; end: number; fqcn: string }, owners: Set<ConfigurablePhpExtension> | undefined): void => {
      const extensions = disabledOwners(owners); if (!extensions.length) return;
      unavailableUses.set(`${kind}:${item.start}:${item.end}`, { ...item, kind, extensions });
    };
    if (catalog) {
      for (const item of [...unresolvedNewTypes, ...unresolvedTypes]) registerUnavailable('type', item, catalog.types.get(item.fqcn.toLowerCase()));
      for (const item of unresolvedFunctions) registerUnavailable('function', item, catalog.functions.get(item.fqcn.toLowerCase()));
      for (const item of unresolvedConstants) registerUnavailable('constant', item, catalog.constants.get(item.fqcn));
    }
    const unavailableKeys = new Set(unavailableUses.keys());
    result.diagnostics.push(...unresolvedNewTypes.filter((type) => !bootstrapTypes?.has(type.fqcn) && !unavailableKeys.has(`type:${type.start}:${type.end}`)).map((type) => ({
      range: { start: document.positionAt(type.start), end: document.positionAt(type.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.type.unresolved',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'unresolvedType', type.fqcn),
    })));
    result.diagnostics.push(...unresolvedTypes.filter((type) => !bootstrapTypes?.has(type.fqcn) && !unavailableKeys.has(`type:${type.start}:${type.end}`)).map((type) => ({
      range: { start: document.positionAt(type.start), end: document.positionAt(type.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.type.unresolved',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'unresolvedType', type.fqcn),
    })));
    result.diagnostics.push(...unresolvedFunctions.filter((symbol) => !unavailableKeys.has(`function:${symbol.start}:${symbol.end}`)).map((symbol) => ({
      range: { start: document.positionAt(symbol.start), end: document.positionAt(symbol.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.function.unresolved',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'unresolvedFunction', symbol.fqcn),
    })));
    result.diagnostics.push(...unresolvedConstants.filter((symbol) => !unavailableKeys.has(`constant:${symbol.start}:${symbol.end}`)).map((symbol) => ({
      range: { start: document.positionAt(symbol.start), end: document.positionAt(symbol.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.constant.unresolved',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'unresolvedConstant', symbol.fqcn),
    })));
    result.diagnostics.push(...[...unavailableUses.values()].map((use) => {
      const reasons = use.extensions.map((extension) => ({ extension, ...disabledExtensionReason(root, extension) }));
      const source = [...new Set(reasons.map((reason) => reason.source))].join(' and ');
      const localizedSource = clientDiagnosticLanguage === 'en' ? source : [...new Set(reasons.flatMap((reason) => [
        ...(reason.setting ? [diagnosticMessage(clientDiagnosticLanguage, 'extensionSettingSource')] : []),
        ...(reason.composer ? [diagnosticMessage(clientDiagnosticLanguage, 'extensionComposerSource')] : []),
        ...(reason.runtime && reason.detectedRuntime ? [diagnosticMessage(clientDiagnosticLanguage, 'extensionRuntimeSource',
          reason.detectedRuntime.version, reason.detectedRuntime.sapi, reason.detectedRuntime.executable)] : []),
      ]))].join('、');
      const extensionNames = use.extensions.join(', ');
      return {
        range: { start: document.positionAt(use.start), end: document.positionAt(use.end) },
        severity: DiagnosticSeverity.Error,
        code: 'php.extension.unavailable',
        source: 'SoPHP',
        message: diagnosticMessage(clientDiagnosticLanguage, 'extensionUnavailable',
          diagnosticMessage(clientDiagnosticLanguage, use.kind === 'type' ? 'extensionType' : use.kind === 'function' ? 'extensionFunction' : 'extensionConstant'),
          use.fqcn, extensionNames, localizedSource),
        data: { kind: use.kind, fqcn: use.fqcn, extensions: reasons },
      };
    }));
    result.diagnostics.push(...workspace.unresolvedMembers(document.uri).map((member) => ({
      range: { start: document.positionAt(member.start), end: document.positionAt(member.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.member.unresolved',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'unresolvedMember',
        diagnosticMessage(clientDiagnosticLanguage, member.kind === 'method' ? 'memberMethod' : member.kind === 'property' ? 'memberProperty' : 'memberConstant'),
        member.ownerFqcn, member.name),
    })));
    result.diagnostics.push(...workspace.invalidStaticMemberAccesses(document.uri).map((member) => ({
      range: { start: document.positionAt(member.start), end: document.positionAt(member.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.member.non-static-access',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'nonStaticMember',
        diagnosticMessage(clientDiagnosticLanguage, member.kind === 'method' ? 'memberMethod' : member.kind === 'property' ? 'memberProperty' : 'memberConstant'),
        member.ownerFqcn, member.name),
    })));
    result.diagnostics.push(...workspace.inaccessibleMemberAccesses(document.uri).map((member) => ({
      range: { start: document.positionAt(member.start), end: document.positionAt(member.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.member.inaccessible',
      source: 'SoPHP',
      message: member.kind === 'property' && member.operation
        ? diagnosticMessage(clientDiagnosticLanguage, 'inaccessiblePropertyOperation',
          diagnosticMessage(clientDiagnosticLanguage, member.operation === 'read' ? 'propertyRead' : 'propertyWrite'),
          diagnosticMessage(clientDiagnosticLanguage, member.visibility === 'private' ? 'privateVisibility' : 'protectedVisibility'),
          diagnosticMessage(clientDiagnosticLanguage, member.static ? 'staticProperty' : 'memberProperty'), member.ownerFqcn, member.name)
        : diagnosticMessage(clientDiagnosticLanguage, 'inaccessibleMember',
          diagnosticMessage(clientDiagnosticLanguage, member.visibility === 'private' ? 'privateVisibility' : 'protectedVisibility'),
          diagnosticMessage(clientDiagnosticLanguage, member.kind === 'method' ? 'memberMethod' : member.kind === 'property' ? 'memberProperty' : 'memberConstant'),
          member.ownerFqcn, member.name),
    })));
    if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.4')) result.diagnostics.push(...workspace.invalidPropertyOperations(document.uri).map((property) => ({
      range: { start: document.positionAt(property.start), end: document.positionAt(property.end) },
      severity: DiagnosticSeverity.Error,
      code: `php.property.${property.reason}`,
      source: 'SoPHP',
      message: property.reason === 'indirect-modification'
        ? diagnosticMessage(clientDiagnosticLanguage, 'hookedIndirectModification', property.ownerFqcn, property.name)
        : property.reason === 'reference-assignment'
          ? diagnosticMessage(clientDiagnosticLanguage, 'hookedReferenceAssignment', property.ownerFqcn, property.name)
        : property.operation === 'read'
        ? diagnosticMessage(clientDiagnosticLanguage, 'hookedUnreadable', property.ownerFqcn, property.name)
        : diagnosticMessage(clientDiagnosticLanguage, 'hookedUnwritable', property.ownerFqcn, property.name),
    })));
    if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.4')) result.diagnostics.push(...workspace.invalidHookedObjectReferenceIterations(document.uri).map((iteration) => ({
      range: { start: document.positionAt(iteration.start), end: document.positionAt(iteration.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.property.reference-iteration',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'hookedReferenceIteration', iteration.ownerFqcn, iteration.propertyNames.map((name) => `$${name}`).join(', ')),
    })));
    result.diagnostics.push(...workspace.nullableMemberAccesses(document.uri).map((member) => ({
      range: { start: document.positionAt(member.start), end: document.positionAt(member.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.member.possibly-null',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'nullableMember', member.ownerFqcn, member.name),
      data: { operatorStart: member.operatorStart, operatorEnd: member.operatorEnd },
    })));
    result.diagnostics.push(...workspace.phpDocTypeConflicts(document.uri).map((conflict) => ({
      range: { start: document.positionAt(conflict.start), end: document.positionAt(conflict.end) },
      severity: DiagnosticSeverity.Warning,
      code: 'php.phpdoc.type-conflict',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'phpDocTypeConflict', conflict.subject, conflict.phpDocType, conflict.nativeType),
    })));
    result.diagnostics.push(...workspace.missingRequiredArguments(document.uri).map((call) => ({
      range: { start: document.positionAt(call.start), end: document.positionAt(call.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.argument.missing-required',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, call.parameters.length === 1 ? 'missingArgument' : 'missingArguments',
        call.callable, call.parameters.map((name) => `$${name}`).join(', ')),
    })));
    result.diagnostics.push(...workspace.incompatibleArguments(document.uri).map((argument) => ({
      range: { start: document.positionAt(argument.start), end: document.positionAt(argument.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.argument.type-mismatch',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'argumentTypeMismatch', argument.callable, argument.parameter, argument.expectedType, argument.actualType),
    })));
    if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.0')) result.diagnostics.push(...workspace.unknownNamedArguments(document.uri).map((call) => ({
      range: { start: document.positionAt(call.start), end: document.positionAt(call.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.argument.unknown-named',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'unknownNamedArgument', call.callable, call.name),
    })));
    result.diagnostics.push(...workspace.missingInterfaceImplementations(document.uri).filter((item) => !item.abstract).map((item) => ({
      range: { start: document.positionAt(item.classStart), end: document.positionAt(item.classEnd) },
      severity: DiagnosticSeverity.Error,
      code: 'php.interface.missing-method',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'missingInterfaceMethods', item.classFqcn, item.methods.map((method) => method.name).join(', ')),
    })));
    result.diagnostics.push(...workspace.missingAbstractImplementations(document.uri).filter((item) => !item.abstract).map((item) => ({
      range: { start: document.positionAt(item.classStart), end: document.positionAt(item.classEnd) },
      severity: DiagnosticSeverity.Error,
      code: 'php.class.missing-abstract-method',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'missingAbstractMethods', item.classFqcn, item.methods.map((method) => method.name).join(', ')),
    })));
    result.diagnostics.push(...workspace.incompatibleMethodOverrides(document.uri).map((item) => ({
      range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.method.incompatible-override',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'incompatibleOverride', item.method, item.inheritedMethod,
        diagnosticCompatibilityReason(clientDiagnosticLanguage, item.reason)),
    })));
    if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.4')) {
      result.diagnostics.push(...workspace.incompatiblePropertyOverrides(document.uri)
        .filter((item) => !item.minimumPhpVersion
          || SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf(item.minimumPhpVersion))
        .map((item) => ({
        range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
        severity: DiagnosticSeverity.Error,
        code: 'php.property.incompatible-override',
        source: 'SoPHP',
        message: diagnosticMessage(clientDiagnosticLanguage, 'incompatibleOverride', item.property, item.inheritedProperty,
          diagnosticCompatibilityReason(clientDiagnosticLanguage, item.reason)),
      })));
      result.diagnostics.push(...workspace.missingPropertyImplementations(document.uri).map((item) => ({
        range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
        severity: DiagnosticSeverity.Error,
        code: 'php.property.missing-implementation',
        source: 'SoPHP',
        message: diagnosticMessage(clientDiagnosticLanguage, 'missingPropertyImplementation', item.classFqcn, item.inheritedProperty,
          diagnosticCompatibilityReason(clientDiagnosticLanguage, item.reason)),
      })));
    }
    result.diagnostics.push(...workspace.invalidInheritances(document.uri)
      .filter((item) => item.reason === 'final-class' || SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.2'))
      .map((item) => ({
      range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
      severity: DiagnosticSeverity.Error,
      code: item.reason === 'final-class' ? 'php.inheritance.final-class' : 'php.inheritance.readonly-mismatch',
      source: 'SoPHP',
      message: item.reason === 'final-class' ? diagnosticMessage(clientDiagnosticLanguage, 'inheritFinalClass', item.type, item.parent)
        : diagnosticMessage(clientDiagnosticLanguage, 'inheritReadonlyMismatch',
          diagnosticMessage(clientDiagnosticLanguage, item.readonly ? 'readonlyClassLabel' : 'nonReadonlyClassLabel'), item.type,
          diagnosticMessage(clientDiagnosticLanguage, item.parentReadonly ? 'readonlyParentLabel' : 'nonReadonlyParentLabel'), item.parent),
      })));
    const relationLabels = { extend: 'relationExtend', implement: 'relationImplement', use: 'relationUse' } as const;
    result.diagnostics.push(...workspace.invalidTypeRelations(document.uri).map((item) => ({
      range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.inheritance.invalid-type-kind',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'invalidTypeRelation', item.owner,
        diagnosticMessage(clientDiagnosticLanguage, relationLabels[item.relation]), item.target,
        diagnosticMessage(clientDiagnosticLanguage, kindLabels[item.expectedKind]),
        diagnosticMessage(clientDiagnosticLanguage, kindLabels[item.actualKind])),
    })));
    result.diagnostics.push(...workspace.inheritanceCycles(document.uri).map((item) => ({
      range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.inheritance.cycle',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'inheritanceCycle', item.owner,
        diagnosticMessage(clientDiagnosticLanguage, item.relation === 'use' ? 'traitUseLabel' : 'inheritanceLabel'), item.target),
    })));
    if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.1')) result.diagnostics.push(...workspace.invalidEnumTraitProperties(document.uri).map((item) => ({
      range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.enum.invalid-member',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'enumTraitProperty', item.enumFqcn, item.traitFqcn, item.propertyOwner, item.propertyName),
    })));
    if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.2')) result.diagnostics.push(...workspace.invalidReadonlyTraitProperties(document.uri).map((item) => ({
      range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.readonly-class.invalid-trait',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'readonlyTraitProperty', item.classFqcn, item.traitFqcn, item.propertyOwner, item.propertyName),
    })));
    const overrideProperties = workspace.overridePropertyAttributes(document.uri);
    if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.0')
      && SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) < SUPPORTED_PHP_VERSIONS.indexOf('8.5')) {
      result.diagnostics.push(...overrideProperties.filter((item) => !item.composedFromTrait).map((item) => ({
        range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
        severity: DiagnosticSeverity.Error,
        code: 'php.version.unsupported',
        source: 'SoPHP',
        message: diagnosticMessage(clientDiagnosticLanguage, 'overridePropertyVersion', item.property, targetPhpVersion),
      })));
    } else if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.5')) {
      result.diagnostics.push(...overrideProperties.filter((item) => !item.declaredInTrait && !item.matchingParentProperty).map((item) => ({
        range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
        severity: DiagnosticSeverity.Error,
        code: 'php.attribute.invalid-override-property',
        source: 'SoPHP',
        message: diagnosticMessage(clientDiagnosticLanguage, 'overridePropertyMissing', item.property),
      })));
    }
    if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.5')) {
      result.diagnostics.push(...workspace.discardedNoDiscardReturns(document.uri).map((item) => ({
        range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
        severity: DiagnosticSeverity.Warning,
        code: 'php.return-value.discarded',
        source: 'SoPHP',
        message: diagnosticMessage(clientDiagnosticLanguage, 'noDiscardReturn', item.callable,
          item.message ? diagnosticMessage(clientDiagnosticLanguage, 'noDiscardMessage', item.message) : ''),
      })));
      const reasons = {
        'void-return': 'noDiscardVoid',
        'never-return': 'noDiscardNever',
        'magic-method': 'noDiscardMagic',
      } as const;
      result.diagnostics.push(...workspace.invalidNoDiscardDeclarations(document.uri).map((item) => ({
        range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
        severity: DiagnosticSeverity.Error,
        code: 'php.attribute.invalid-no-discard',
        source: 'SoPHP',
        message: diagnosticMessage(clientDiagnosticLanguage, 'noDiscardDeclaration', item.callable,
          diagnosticMessage(clientDiagnosticLanguage, reasons[item.reason])),
      })));
      result.diagnostics.push(...workspace.invalidNoDiscardTargets(document.uri).filter((item) => !item.delayedValidation).map((item) => ({
        range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
        severity: DiagnosticSeverity.Error,
        code: 'php.attribute.invalid-no-discard-target',
        source: 'SoPHP',
        message: diagnosticMessage(clientDiagnosticLanguage, 'invalidAttributeTarget', '#[NoDiscard]',
          diagnosticAttributeTarget(clientDiagnosticLanguage, item.target)),
      })));
    }
    if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.0')) {
      const deprecatedTargets = workspace.deprecatedAttributeTargets(document.uri);
      result.diagnostics.push(...deprecatedTargets.flatMap((item) => {
        const available = SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf(item.minimumPhpVersion);
        if (!available) return [{
          range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
          severity: DiagnosticSeverity.Error,
          code: 'php.version.unsupported',
          source: 'SoPHP',
          message: diagnosticMessage(clientDiagnosticLanguage, 'deprecatedTargetVersion',
            diagnosticAttributeTarget(clientDiagnosticLanguage, item.target), item.minimumPhpVersion, targetPhpVersion),
        }];
        return item.valid || (item.delayedValidation
          && SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.5')) ? [] : [{
          range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
          severity: DiagnosticSeverity.Error,
          code: 'php.attribute.invalid-deprecated-target',
          source: 'SoPHP',
          message: diagnosticMessage(clientDiagnosticLanguage, 'invalidAttributeTarget', '#[Deprecated]',
            diagnosticAttributeTarget(clientDiagnosticLanguage, item.target)),
        }];
      }));
    }
    result.diagnostics.push(...workspace.deprecatedSymbolUses(document.uri)
      .filter((item) => !item.attributeMinimumVersion
        || SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf(item.attributeMinimumVersion))
      .map((item) => ({
        range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
        severity: DiagnosticSeverity.Warning,
        tags: [DiagnosticTag.Deprecated],
        code: 'php.symbol.deprecated',
        source: 'SoPHP',
        message: diagnosticMessage(clientDiagnosticLanguage, 'deprecatedSymbol',
          diagnosticDeprecatedKind(clientDiagnosticLanguage, item.kind), item.symbol,
          item.since ? diagnosticMessage(clientDiagnosticLanguage, 'deprecatedSince', item.since) : '',
          item.message ? diagnosticMessage(clientDiagnosticLanguage, 'deprecatedMessage', item.message) : ''),
      })));
    if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.1')) result.diagnostics.push(...workspace.invalidEnumInterfaces(document.uri).map((item) => ({
      range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.enum.invalid-interface',
      source: 'SoPHP',
      message: item.reason === 'automatic-interface'
        ? diagnosticMessage(clientDiagnosticLanguage, 'enumAutomaticInterface', item.enumFqcn, item.prohibitedInterface)
        : item.reason === 'serializable'
          ? item.interfaceFqcn.toLowerCase() === 'serializable'
            ? diagnosticMessage(clientDiagnosticLanguage, 'enumSerializable', item.enumFqcn)
            : diagnosticMessage(clientDiagnosticLanguage, 'enumExtendsSerializable', item.enumFqcn, item.interfaceFqcn)
          : diagnosticMessage(clientDiagnosticLanguage, 'enumExtendsBackedEnum', item.enumFqcn, item.interfaceFqcn),
    })));
    result.diagnostics.push(...workspace.invalidInstantiations(document.uri).map((item) => ({
      range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.instantiation.invalid-target',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'invalidInstantiation',
        diagnosticMessage(clientDiagnosticLanguage, item.reason === 'abstract-class' ? 'kindAbstractClass' : kindLabels[item.reason]), item.target),
    })));
    result.diagnostics.push(...workspace.inaccessibleInstantiations(document.uri).map((item) => ({
      range: { start: document.positionAt(item.start), end: document.positionAt(item.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.instantiation.inaccessible-constructor',
      source: 'SoPHP',
      message: diagnosticMessage(clientDiagnosticLanguage, 'inaccessibleConstructor', item.visibility, item.constructor, item.target),
    })));
  }
  if (result.diagnostics.every((diagnostic) => diagnostic.code !== 'php.syntax')) {
    result.diagnostics.push(...workspace.readonlyPropertyAssignments(document.uri)
      .filter((assignment) => SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf(assignment.minimumPhpVersion)
        && (assignment.maximumPhpVersion === undefined || SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) <= SUPPORTED_PHP_VERSIONS.indexOf(assignment.maximumPhpVersion))).map((assignment) => ({
      range: { start: document.positionAt(assignment.start), end: document.positionAt(assignment.end) },
      severity: DiagnosticSeverity.Error,
      code: 'php.assignment.readonly-property',
      source: 'SoPHP',
      message: assignment.operation === 'reference-iteration'
        ? `Cannot iterate ${assignment.ownerFqcn} by reference because these visible properties are already initialized and readonly: ${(assignment.propertyNames ?? [assignment.name]).map((name) => `$${name}`).join(', ')}.`
        : diagnosticMessage(clientDiagnosticLanguage, 'readonlyPropertyModify', assignment.ownerFqcn, assignment.name),
      })));
  }
  if (documents.get(document.uri) === document && document.version === version) {
    const diagnostics = configuredDiagnostics(result.diagnostics);
    if (collect) { collect(diagnostics); return; }
    const serialized = JSON.stringify(diagnostics);
    const previous = lastPublishedDiagnostics.get(document.uri);
    if (onlyIfChanged && previous?.document === document && previous.version === version && previous.serialized === serialized) return;
    if (versionedDiagnostics) await connection.sendNotification('phpCompanion/versionedDiagnostics', { uri: document.uri, version, diagnostics });
    else await connection.sendDiagnostics({ uri: document.uri, version, diagnostics });
    lastPublishedDiagnostics.set(document.uri, { document, version, serialized });
    recordTestQueryDuration('diagnostics', diagnosticStarted);
    if (root && completeRoots.has(root)) scheduleCallableFactPersistence(root, workspace);
  }
}

function scheduleRelatedOpenDiagnostics(root: string, editedUri: string, changedSymbols: readonly string[] = []): void {
  // A changed declaration or inferred callable result can alter diagnostics in
  // another open file without changing that file's document version.
  const pending = relatedDiagnosticRefreshes.get(root);
  if (pending) clearTimeout(pending.timer);
  const editedUris = new Set<string>();
  const priorityNames = pending?.priorityNames ?? new Set<string>();
  editedUris.add(editedUri);
  for (const symbol of changedSymbols) {
    const member = symbol.lastIndexOf('::');
    const name = member >= 0 ? symbol.slice(member + 2).replace(/^\$/, '') : symbol.slice(symbol.lastIndexOf('\\') + 1);
    if (/^[a-z_][a-z_0-9]*$/i.test(name)) priorityNames.add(name.toLowerCase());
  }
  const timer = setTimeout(() => {
    relatedDiagnosticRefreshes.delete(root);
    const related = documents.all().filter((document) => document.languageId === 'php'
      && rootForUri(document.uri) === root && !editedUris.has(document.uri));
    if (priorityNames.size && priorityNames.size <= 64) {
      const pattern = new RegExp(`\\b(?:${[...priorityNames].join('|')})\\b`, 'i');
      const priority = new Map(related.map((document) => [document.uri, Number(pattern.test(document.getText()))]));
      related.sort((left, right) => (priority.get(right.uri) ?? 0) - (priority.get(left.uri) ?? 0));
    }
    void (async (): Promise<void> => {
      for (let start = 0; start < related.length; start += 4) {
        await Promise.all(related.slice(start, start + 4).map((document) => publishDocumentDiagnostics(document, 0, true)));
        await yieldToEventLoop();
      }
    })().catch((error: unknown) => {
      connection.console.warn(`Unable to refresh related PHP diagnostics: ${String(error)}`);
    });
  }, relatedDiagnosticRefreshMs);
  relatedDiagnosticRefreshes.set(root, { timer, editedUris, priorityNames });
}

function pathWithin(root: string, path: string): boolean {
  const child = relative(root, path);
  return child === '' || (child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child));
}

async function expectedNamespace(uri: string): Promise<string | undefined> {
  const path = pathForUri(uri); if (!path) return undefined;
  const root = rootForUri(uri);
  if (!root) return undefined;
  let mappings = projectMappingsByRoot.get(root);
  if (!mappings) {
    const project = await composerProjectForRoot(root);
    mappings = project ? allPsr4Mappings(project) : [];
    projectMappingsByRoot.set(root, mappings);
  }
  const candidates = resolvePsr4Namespaces(path, mappings);
  return candidates.length === 1 ? candidates[0] : undefined;
}

async function indexWorkspace(generation: number, changedComposerPaths?: readonly string[]): Promise<void> {
  const progress = supportsWorkDoneProgress ? await connection.window.createWorkDoneProgress() : undefined;
  const shouldContinue = (): boolean => generation === indexingGeneration && progress?.token.isCancellationRequested !== true;
  progress?.begin(progressMessage(clientDiagnosticLanguage, indexingMode === 'progressive' ? 'prepareReferences' : 'indexSymbols'), 0,
    progressMessage(clientDiagnosticLanguage, 'discoverProjects'), true);
  try {
    const discoveries = await Promise.all(workspaceFolderRoots.map((root) => discoverComposerRoots(root, { shouldContinue })));
    if (!shouldContinue()) return;
    const detachedSources = await Promise.all(discoveries.map((result, index) =>
      result.complete ? detachedSourcesForFolder(workspaceFolderRoots[index]!, result.roots) : []));
    if (!shouldContinue()) return;
    detachedComposerChecks.clear();
    detachedComposerSources.clear();
    detachedSources.forEach((sources, index) => detachedComposerSources.set(workspaceFolderRoots[index]!, sources));
    workspaceRoots = [...new Set(discoveries.flatMap((result, index) => result.roots.length ? result.roots : [workspaceFolderRoots[index]!]))];
    for (const result of discoveries) for (const warning of result.warnings) connection.console.warn(warning);
    const affectedFolders = changedComposerPaths && workspaceFolderRoots.filter((folder) =>
      changedComposerPaths.some((path) => pathWithin(folder, workspaceAliasPath(path))));
    let scanAllRoots = !affectedFolders?.length || discoveries.some((result) => !result.complete);
    if (!scanAllRoots && affectedFolders) {
      // A path repository in another folder can observe the changed manifest.
      // Keep the full refresh in that case instead of retaining stale dependency facts.
      for (const [root, cached] of composerProjectsByRoot) {
        if (affectedFolders.some((folder) => pathWithin(folder, root))) continue;
        const project = await cached.catch(() => undefined);
        if (!project) continue;
        for (const dependency of project.dependencies) {
          const target = await realpath(dependency.root).catch(() => dependency.root);
          if (affectedFolders.some((folder) => pathWithin(folder, workspaceAliasPath(target)))) { scanAllRoots = true; break; }
        }
        if (scanAllRoots) break;
      }
    }
    if (!shouldContinue()) return;
    const activeKeys = new Set(workspaceRoots.map((root) => `root:${root}`));
    for (const [key, candidate] of [...semanticWorkspaces]) {
      if (!key.startsWith('root:') || activeKeys.has(key)) continue;
      phpStormMetadataLoads.delete(key.slice('root:'.length));
      (await candidate).dispose(); semanticWorkspaces.delete(key);
      typeNameCatalogsByRoot.delete(key.slice('root:'.length));
      typeNameCatalogsByRoot.delete(`${key.slice('root:'.length)}\0project`);
      typeNameSearchesByRoot.delete(key.slice('root:'.length));
      projectShortTypeSearchesByRoot.delete(key.slice('root:'.length));
      nonPsr4TypeSearchesByRoot.delete(key.slice('root:'.length));
      classmapNamespacePathsByRoot.delete(key.slice('root:'.length));
      classmapNamespaceResultsByRoot.delete(key.slice('root:'.length));
      typeNameSearchEpochsByRoot.delete(key.slice('root:'.length));
      const oldRoot = key.slice('root:'.length); indexedUrisByRoot.delete(oldRoot); retainedClosedDocumentsByRoot.delete(oldRoot); projectIndexedUrisByRoot.delete(oldRoot); projectMappingsByRoot.delete(oldRoot); composerProjectsByRoot.delete(oldRoot); composerDisabledExtensionsByRoot.delete(oldRoot); builtinUriByRoot.delete(oldRoot); completeRoots.delete(oldRoot); projectCompleteRoots.delete(oldRoot); referenceSourceReadyRoots.delete(oldRoot); referenceLightSummaries.delete(oldRoot); for (const resolveReady of projectCompleteWaiters.get(oldRoot) ?? []) resolveReady(); projectCompleteWaiters.delete(oldRoot); interopContextsByRoot.delete(oldRoot); controllerContextScanEpochs.delete(oldRoot); controllerContextScanTasks.get(oldRoot)?.waiters.clear(); controllerContextScanTasks.delete(oldRoot); doctrineMethodsByRoot.delete(oldRoot); doctrinePropertiesByRoot.delete(oldRoot); doctrineRepositoryLookupsByRoot.delete(oldRoot); symfonyServiceCatalogByRoot.delete(oldRoot); symfonyParameterCatalogByRoot.delete(oldRoot); symfonyServiceConfigPathsByRoot.delete(oldRoot); symfonyServiceInputPathsByRoot.delete(oldRoot);
      const referenceRefreshTimer = progressiveRefreshTimers.get(oldRoot); if (referenceRefreshTimer) clearTimeout(referenceRefreshTimer); progressiveRefreshTimers.delete(oldRoot);
      for (const query of symfonyAutowireReferenceQueries.keys()) {
        if (query.startsWith(`${oldRoot}:`)) symfonyAutowireReferenceQueries.delete(query);
      }
      const refreshTimer = symfonyContainerRefreshTimers.get(oldRoot); if (refreshTimer) clearTimeout(refreshTimer); symfonyContainerRefreshTimers.delete(oldRoot);
    }
    for (const [key, candidate] of semanticWorkspaces) {
      if (key !== 'loose' && !key.startsWith('root:')) continue;
      const workspace = await candidate;
      for (const document of documents.all()) {
        const root = rootForUri(document.uri);
        if (key !== (root ? `root:${root}` : 'loose')) workspace.remove(document.uri);
      }
    }
    // Root discovery can move an already open file from a parent Composer
    // project into a newly added nested project without another didOpen event.
    for (const document of documents.all()) {
      if (document.languageId !== 'php') continue;
      const root = rootForUri(document.uri);
      const workspace = await (root ? semanticForRoot(root) : semanticForKey('loose'));
      if (workspace.source(document.uri) !== document.getText()) workspace.update(document.uri, document.getText(), true);
    }
    const rootsToIndex = scanAllRoots ? workspaceRoots : workspaceRoots.filter((root) =>
      affectedFolders!.some((folder) => pathWithin(folder, root)));
    let allReferencesReady = true;
    for (const [index, root] of rootsToIndex.entries()) {
      if (!shouldContinue()) return;
      progress?.report(Math.round(10 + (index / Math.max(1, rootsToIndex.length)) * 85),
        progressMessage(clientDiagnosticLanguage, 'indexRoot', root));
      let lastProgress = 0;
      await indexRoot(await semanticForRoot(root), root, generation, shouldContinue, (state) => {
        if (Date.now() - lastProgress < 250 && state.files !== state.total) return;
        lastProgress = Date.now();
        const ratio = state.files / Math.max(1, state.total);
        const percentage = state.phase === 'project' ? 10 + ratio * 50 : 60 + ratio * 35;
        progress?.report(Math.min(95, Math.round(percentage)), progressMessage(clientDiagnosticLanguage, 'indexState',
          progressMessage(clientDiagnosticLanguage, state.phase === 'project' ? 'projectPhase' : 'dependenciesPhase'),
          String(state.files), String(state.total), String(state.cached)));
      }, () => progress?.report(96, progressMessage(clientDiagnosticLanguage, 'prepareReferenceFacts')));
      if (indexingMode === 'progressive' && referenceSourceReadyRoots.get(root) !== (projectEpochs.get(root) ?? 0))
        allReferencesReady = false;
    }
    if (shouldContinue()) progress?.report(100, progressMessage(clientDiagnosticLanguage,
      indexingMode === 'progressive' ? allReferencesReady ? 'referencesReady' : 'referencesIncomplete' : 'indexReady'));
  } finally {
    try { await applyPendingFiles(); pendingRoots.clear(); } finally { scanFilesByRoot.clear(); progress?.done(); }
  }
}

function startIndexWorkspace(reason = 'semantic-query', changedComposerPaths?: readonly string[]): Promise<void> {
  if (activeIndexing) return activeIndexing;
  const generation = ++indexingGeneration;
  const started = Date.now();
  connection.console.info(`[index:${generation}] start reason=${reason}`);
  const running = indexWorkspace(generation, changedComposerPaths).finally(() => connection.console.info(`[index:${generation}] end elapsedMs=${Date.now() - started} pending=${pendingFiles.size}`));
  activeIndexing = running;
  const clear = (): void => { if (activeIndexing === running) activeIndexing = undefined; };
  void running.then(clear, clear);
  return running;
}

let watchedFileChanges: Promise<void> = Promise.resolve();
let pendingWatchedFileChanges = 0;

async function waitForQueryDependency(pending: Promise<void>, token: CancellationToken): Promise<boolean> {
  if (token.isCancellationRequested) return false;
  let cancellationSubscription: { dispose(): void } | undefined;
  const cancelled = new Promise<boolean>(resolveCancelled => {
    cancellationSubscription = token.onCancellationRequested(() => resolveCancelled(false));
  });
  try {
    return await Promise.race([pending.then(() => true), cancelled]) && !token.isCancellationRequested;
  } finally { cancellationSubscription?.dispose(); }
}

async function waitForWatchedFileChanges(token: CancellationToken): Promise<boolean> {
  while (!token.isCancellationRequested) {
    const pending = watchedFileChanges;
    if (!await waitForQueryDependency(pending, token)) return false;
    if (pending === watchedFileChanges) return true;
  }
  return false;
}

async function ensureCompleteRoot(root: string, isCancellationRequested: () => boolean): Promise<boolean> {
  if (indexingMode !== 'experimental') return false;
  await watchedFileChanges;
  if (completeRoots.has(root)) {
    await applyPendingFiles();
    return !isCancellationRequested() && completeRoots.has(root);
  }
  // A completed project scan can still have an intentionally partial dependency
  // index when a dependency exceeds a resource budget. Repeating the same bounded
  // scan cannot make that index complete and causes every conservative request to
  // restart a full workspace index.
  if (projectCompleteRoots.has(root)) return false;
  await (activeIndexing ?? startIndexWorkspace());
  return !isCancellationRequested() && completeRoots.has(root);
}

async function ensureProjectCompleteRoot(root: string, isCancellationRequested: () => boolean, retries = 1): Promise<boolean> {
  if (indexingMode === 'off') return false;
  await watchedFileChanges;
  if (projectCompleteRoots.has(root)) { await applyPendingFiles(); return !isCancellationRequested(); }
  const epoch = projectEpochs.get(root) ?? 0;
  const indexing = activeIndexing ?? startIndexWorkspace();
  if (!projectCompleteRoots.has(root)) await new Promise<void>((resolveReady) => {
    const waiters = projectCompleteWaiters.get(root) ?? new Set<() => void>(); projectCompleteWaiters.set(root, waiters);
    const timer = setInterval(() => { if (isCancellationRequested()) finish(); }, 25);
    const finish = (): void => { clearInterval(timer); waiters.delete(finish); if (!waiters.size) projectCompleteWaiters.delete(root); resolveReady(); };
    waiters.add(finish);
    void indexing.then(finish, finish);
    if (projectCompleteRoots.has(root)) finish();
  });
  if (!isCancellationRequested() && !projectCompleteRoots.has(root) && retries > 0
    && (projectEpochs.get(root) ?? 0) !== epoch) {
    // A watcher may supersede the first preparation while the caller waits.
    // Retry that changed source once; unchanged budget failures stay closed.
    await indexing;
    if (!isCancellationRequested()) return ensureProjectCompleteRoot(root, isCancellationRequested, retries - 1);
  }
  return !isCancellationRequested() && projectCompleteRoots.has(root);
}

function canonicalTypeRename(workspace: SemanticWorkspace, root: string, uri: string, offset: number, newName?: string, includePhpDoc = true): TypeRename | undefined {
  const candidates = workspace.typeCandidatesAt(uri, offset); if (!candidates.length) return undefined;
  const mappings = projectMappingsByRoot.get(root) ?? [];
  const expected = new Set(resolvePsr4Class(candidates[0]!.fqcn, mappings).map((candidate) => resolve(candidate)));
  const canonical = candidates.filter((candidate) => {
    const path = pathForUri(candidate.uri); return path ? expected.has(resolve(path)) : false;
  });
  const declarations = canonical.length ? canonical : candidates;
  return declarations.length === 1 ? workspace.typeRename(uri, offset, newName, includePhpDoc, declarations[0]!.uri) : undefined;
}

function canonicalTypeImportCandidates(workspace: SemanticWorkspace, root: string, uri: string, offset: number, name: string, requireUnresolved = true): Array<{ fqcn: string; uri: string; aliasRequired: boolean }> {
  if (requireUnresolved && workspace.typeCandidatesAt(uri, offset).length) return [];
  const mappings = projectMappingsByRoot.get(root) ?? [];
  const grouped = new Map<string, ReturnType<SemanticWorkspace['typeImportCandidates']>>();
  for (const candidate of workspace.typeImportCandidates(uri, offset, name)) {
    const key = candidate.fqcn.toLowerCase(); const group = grouped.get(key) ?? []; group.push(candidate); grouped.set(key, group);
  }
  return [...grouped.values()].flatMap((group) => {
    const expected = new Set(resolvePsr4Class(group[0]!.fqcn, mappings).map((candidate) => resolve(candidate)));
    const canonical = group.filter((candidate) => { const path = pathForUri(candidate.uri); return path ? expected.has(resolve(path)) : false; });
    const declarations = canonical.length ? canonical : group;
    return declarations.length === 1 ? [{ fqcn: declarations[0]!.fqcn, uri: declarations[0]!.uri, aliasRequired: declarations[0]!.aliasRequired }] : [];
  }).sort((left, right) => left.fqcn.localeCompare(right.fqcn));
}

function canonicalTypeDeclaration(workspace: SemanticWorkspace, root: string, fqcn: string): TypeInfo | undefined {
  const shortName = fqcn.slice(fqcn.lastIndexOf('\\') + 1);
  const candidates = workspace.typeDeclarationsNamed(shortName).filter((candidate) => candidate.fqcn.toLowerCase() === fqcn.toLowerCase());
  const mappings = projectMappingsByRoot.get(root) ?? []; const expected = new Set(resolvePsr4Class(fqcn, mappings).map((candidate) => resolve(candidate)));
  const canonical = candidates.filter((candidate) => { const path = pathForUri(candidate.uri); return path ? expected.has(resolve(path)) : false; });
  const declarations = canonical.length ? canonical : candidates;
  return declarations.length === 1 ? declarations[0] : undefined;
}

const projectEpochs = new Map<string, number>();
const candidateQueries = new Map<string, number>();
const candidateScanTasks = new Map<string, { epoch: number; workspace: SemanticWorkspace;
  waiters: Set<() => boolean>; isAbandoned: () => boolean; promise: Promise<boolean> }>();
type CandidateReadEvidence = { root: string; key: string; epoch: number;
  reads: ReadonlyMap<string, string>; skipped: ReadonlyMap<string, SkippedCandidateStamp> };
const referenceCandidateReads = new WeakMap<SemanticWorkspace, CandidateReadEvidence>();
const methodFreshnessEvidence = new WeakMap<SemanticWorkspace, Map<string, CandidateReadEvidence>>();
const restoredReferenceResults = new WeakMap<SemanticWorkspace, { proof: ReferenceResultProof; revision: string; epoch: number; generation: number }>();
let pendingReferenceWrite: (() => Promise<void>) | undefined;
let referenceWriteTask: Promise<void> | undefined;
function startReferenceWrite(): void {
  if (referenceWriteTask || !pendingReferenceWrite) return;
  referenceWriteTask = (async (): Promise<void> => {
    while (pendingReferenceWrite) {
      const write = pendingReferenceWrite; pendingReferenceWrite = undefined;
      try { await write(); } catch { /* Optional persistence never fails a query. */ }
    }
  })().finally(() => { referenceWriteTask = undefined; startReferenceWrite(); });
}
function referenceDocumentRevision(): string {
  return JSON.stringify(documents.all().map((document) => [document.uri, document.version]).sort());
}
function reusableReferenceMode(): boolean {
  return Boolean(cacheDirectory && referenceEngineInputs && indexingMode === 'onDemand' && !testDisablePersistentReferences
    && frameworkDocumentSnapshotsComplete && !frameworkDocumentSnapshots.size);
}
function referenceHasFrameworkProviders(): boolean {
  return Boolean(semanticProviders.length || routeProviders.length || symfonyRouteProviders.length);
}
function referenceFrameworkRevision(root: string, workspace: SemanticWorkspace): string {
  const events = externalSymfonyEventsByRoot.get(root);
  return referenceSourceHash(JSON.stringify({ semanticProviders, routeProviders, symfonyRouteProviders,
    containerFactsRevision, routeProviderCacheRevision, externalFacts: workspace.externalFactsIdentity(),
    services: symfonyServiceCatalog(root), subscriptions: events?.subscriptions, dispatches: events?.dispatches }));
}
function referenceFrameworkFingerprint(workspace: SemanticWorkspace,
  locations: readonly { uri: string; start: number; end: number }[]): string {
  return referenceSourceHash(JSON.stringify({ schema: 1, externalFacts: workspace.externalFactsIdentity(),
    locations: locations.map(({ uri, start, end }) => [uri, start, end]).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))) }));
}
function referenceLoadedSources(workspace: SemanticWorkspace): Array<{ uri: string; hash: string }> {
  return workspace.documentUris().map((uri) => ({ uri, hash: referenceSourceHash(workspace.source(uri) ?? '') }))
    .sort((a, b) => a.uri.localeCompare(b.uri));
}
function referenceEnvironment(root: string, project: ComposerProject, workspace: SemanticWorkspace, engineIdentity: string): string {
  return referenceSourceHash(JSON.stringify({ schema: 2, root, project, workspaceFolderLocations, engineIdentity, phpVersion: phpVersionForRoot(root),
    indexLimits, disabledExtensions: disabledExtensionsForRoot(root), externalFacts: workspace.externalFactsIdentity(),
    semanticProviders, routeProviders, symfonyRouteProviders, symfonyEnvironment: symfonyEnvironmentForRoot(root),
    documents: documents.all().map((document) => [document.uri, referenceSourceHash(document.getText())]).sort() }));
}
function bundledReferenceProviderFiles(): string[] | undefined {
  if (configuredSemanticProviders.length || configuredRouteProviders.length || symfonyRouteProviders.length
    || semanticProviders.length !== bundledSemanticProviders.length || routeProviders.length !== bundledRouteProviders.length) return undefined;
  const expected = new Map([
    ['php-companion.symfony.services', 'service-provider.js'],
    ['php-companion.symfony.events', 'event-provider.js'],
    ['php-companion.symfony.controller-contexts', 'controller-context-provider.js'],
    ['php-companion.symfony.static-routes', 'static-route-provider.js'],
  ]);
  const files = new Set<string>(); let bundleDirectory: string | undefined;
  for (const provider of [...semanticProviders, ...routeProviders]) {
    const name = expected.get(provider.providerId); const args = provider.args;
    if (!name || provider.command !== process.execPath || !args || args.length !== 5
      || basename(args[0]!) !== name || args[1] !== '--parser-core-wasm' || args[3] !== '--php-wasm'
      || basename(args[2]!) !== 'web-tree-sitter.wasm' || basename(args[4]!) !== 'tree-sitter-php.wasm') return undefined;
    const directory = dirname(resolve(args[0]!));
    if (bundleDirectory && directory !== bundleDirectory || dirname(resolve(args[2]!)) !== directory
      || dirname(resolve(args[4]!)) !== directory) return undefined;
    bundleDirectory = directory;
    for (const path of [args[0]!, args[2]!, args[4]!]) files.add(resolve(path));
  }
  return files.size ? [...files].sort() : undefined;
}
function referencePreProviderEnvironment(root: string, project: ComposerProject, engineIdentity: string): string {
  return referenceSourceHash(JSON.stringify({ schema: 1, root, project, workspaceFolderLocations, engineIdentity,
    phpVersion: phpVersionForRoot(root), indexLimits, disabledExtensions: disabledExtensionsForRoot(root),
    indexingMode, referenceRipgrepMode, experimentalReferenceClosure, symfonyEnvironment: symfonyEnvironmentForRoot(root),
    semanticProviders, routeProviders, symfonyRouteProviders,
    documents: documents.all().map((document) => [document.uri, referenceSourceHash(document.getText())]).sort() }));
}
function referenceSourceExclusion(project: ComposerProject): ((path: string, directory: boolean) => boolean) | undefined {
  return project.workspaceIndexExclusions
    ? (path, directory): boolean => isWorkspaceIndexPathExcluded(project, path, directory) : undefined;
}

function referenceQueryKey(uri: string, offset: number, includeDeclaration: boolean): string {
  return referenceSourceHash(JSON.stringify([uri, offset, includeDeclaration]));
}
async function restoreReferenceResult(root: string, workspace: SemanticWorkspace, uri: string, offset: number,
  includeDeclaration: boolean, sequence: number, cancelled: () => boolean,
  frameworkFingerprint?: string): Promise<ReferenceLocation[] | undefined> {
  const beforeProviders = referenceHasFrameworkProviders() && !frameworkFingerprint;
  if (!reusableReferenceMode() || projectCompleteRoots.has(root)
    || !beforeProviders && referenceHasFrameworkProviders() !== Boolean(frameworkFingerprint)
    || (!frameworkFingerprint && referenceCandidateReads.has(workspace))) return undefined;
  const key = referenceQueryKey(uri, offset, includeDeclaration);
  const engineIdentity = await initialReferenceEngineIdentity; if (!engineIdentity) return undefined;
  const project = await composerProjectForRoot(root); if (!project?.inputEvidence?.complete) return undefined;
  const environment = referenceEnvironment(root, project, workspace, engineIdentity);
  const providerImplementationFiles = beforeProviders ? bundledReferenceProviderFiles() : undefined;
  if (beforeProviders && !providerImplementationFiles) return undefined;
  const preProviderEnvironment = beforeProviders ? referencePreProviderEnvironment(root, project, engineIdentity) : undefined;
  const epoch = projectEpochs.get(root) ?? 0; const generation = indexingGeneration; const revision = referenceDocumentRevision();
  const current = (): boolean => reusableReferenceMode() && !cancelled() && sequence === querySequence
    && epoch === (projectEpochs.get(root) ?? 0) && generation === indexingGeneration && revision === referenceDocumentRevision();
  const supportsCurrentSources = (proof: ReferenceResultProof): boolean => {
    const proven = new Map(proof.loaded.map((source) => [source.uri, source.hash]));
    return referenceLoadedSources(workspace).every((source) => proven.get(source.uri) === source.hash);
  };
  const memory = restoredReferenceResults.get(workspace);
  if (!beforeProviders && memory?.proof.key === key && memory.proof.environment === environment
    && memory.proof.frameworkFingerprint === frameworkFingerprint && memory.epoch === epoch
    && memory.generation === generation && memory.revision === revision && current() && supportsCurrentSources(memory.proof)) {
    return structuredClone(memory.proof.locations);
  }
  const proof = await new ReferenceResultStore(cacheDirectory!).read(key);
  const beforeProvidersMatches = beforeProviders && proof?.frameworkFingerprint && proof.preProviderEnvironment === preProviderEnvironment
    && proof.containerInputEvidenceComplete === true && proof.routeInputEvidenceComplete === true
    && proof.eventProviderUsed === false && proof.providerImplementationFiles
    && JSON.stringify(proof.providerImplementationFiles) === JSON.stringify(providerImplementationFiles)
    && providerImplementationFiles!.every((path) => proof.additionalFiles.includes(path));
  if (!proof || (beforeProviders ? !beforeProvidersMatches
    : proof.environment !== environment || proof.frameworkFingerprint !== frameworkFingerprint)
    || !current() || !supportsCurrentSources(proof)) return undefined;
  if (await captureReferenceEngineIdentity(referenceEngineInputs!) !== engineIdentity || !current()) return undefined;
  const snapshot = await captureReferenceInputSnapshot({ sourceRoots: proof.sourceRoots, scopedSourceRoots: proof.scopedSourceRoots,
    excludeSourcePath: referenceSourceExclusion(project),
    includeFileStamps: proof.includeFileStamps, maxFileBytes: proof.scopedSourceRoots ? 16 * 1024 * 1024 : undefined,
    additionalFiles: proof.additionalFiles,
    context: proof.context, documents: documents.all().map((document) => ({ uri: document.uri, source: document.getText() })), shouldContinue: current });
  if (!snapshot || snapshot.fingerprint !== proof.fingerprint || !current()) return undefined;
  if (await captureReferenceEngineIdentity(referenceEngineInputs!) !== engineIdentity || !current()
    || (beforeProviders ? referencePreProviderEnvironment(root, project, engineIdentity) !== preProviderEnvironment
      || JSON.stringify(bundledReferenceProviderFiles()) !== JSON.stringify(providerImplementationFiles)
      : referenceEnvironment(root, project, workspace, engineIdentity) !== environment)
    || !supportsCurrentSources(proof)) return undefined;
  restoredReferenceResults.set(workspace, { proof, epoch, generation, revision });
  connection.console.info(`[reference-cache] restored count=${proof.locations.length}${beforeProviders ? ' beforeProviders=true' : ''}`);
  return structuredClone(proof.locations);
}

function prepareReferenceWrite(root: string, workspace: SemanticWorkspace, uri: string, offset: number,
  includeDeclaration: boolean, sequence: number, frameworkFingerprint?: string,
  queryHint?: ReferenceResultProof['queryHint'], eventProviderUsed = false): ((locations: ReferenceLocation[]) => void) | undefined {
  if (!reusableReferenceMode()) return undefined;
  if (referenceHasFrameworkProviders() !== Boolean(frameworkFingerprint)) return undefined;
  const candidates = referenceCandidateReads.get(workspace); if (!candidates || candidates.root !== root) return undefined;
  const epoch = projectEpochs.get(root) ?? 0; if (candidates.epoch !== epoch) return undefined;
  const generation = indexingGeneration; const revision = referenceDocumentRevision();
  const loaded = referenceLoadedSources(workspace); const externalFacts = workspace.externalFactsIdentity();
  const frameworkRevision = frameworkFingerprint ? referenceFrameworkRevision(root, workspace) : undefined;
  const attempted = referenceDependencyEvidence.get(workspace)?.snapshot() ?? [];
  if (referenceDependencyEvidence.has(workspace) && !referenceDependencyEvidence.get(workspace)!.snapshot()) return undefined;
  const current = (): boolean => reusableReferenceMode() && sequence === querySequence && generation === indexingGeneration
    && epoch === (projectEpochs.get(root) ?? 0) && revision === referenceDocumentRevision()
    && referenceCandidateReads.get(workspace) === candidates
    && (!frameworkRevision || referenceFrameworkRevision(root, workspace) === frameworkRevision);
  const semanticCurrent = (): boolean => {
    const ledger = referenceDependencyEvidence.get(workspace); const reads = ledger?.snapshot();
    return (!ledger || reads !== undefined) && current() && externalFacts === workspace.externalFactsIdentity()
      && JSON.stringify(loaded) === JSON.stringify(referenceLoadedSources(workspace))
      && JSON.stringify(attempted) === JSON.stringify(reads ?? []);
  };
  return (locations): void => {
    if (!semanticCurrent() || locations.length > 2_048) return;
    const result = structuredClone(locations);
    pendingReferenceWrite = async (): Promise<void> => {
      if (!semanticCurrent()) return;
      const project = await composerProjectForRoot(root); const engineIdentity = await initialReferenceEngineIdentity;
      if (!project?.inputEvidence?.complete || !engineIdentity || !semanticCurrent()) return;
      const environment = referenceEnvironment(root, project, workspace, engineIdentity);
      const metadata: ReferenceDependencyRead[] = project.inputEvidence.reads.map((read) => read.kind === 'missing' ? read
        : { ...read, uri: pathToFileURL(read.path).toString() });
      const reads: ReferenceDependencyRead[] = [...attempted];
      for (const file of loaded) {
        const path = pathForUri(file.uri);
        if (path) reads.push({ kind: 'source', path: resolve(path), uri: file.uri, hash: file.hash });
        else if (!isBuiltinDocumentUri(file.uri)) return;
      }
      const key = referenceQueryKey(uri, offset, includeDeclaration);
      const sourceRoots = projectAutoloadPaths(project);
      const providerImplementationFiles = frameworkFingerprint ? bundledReferenceProviderFiles() : undefined;
      const preProviderEnvironment = providerImplementationFiles
        ? referencePreProviderEnvironment(root, project, engineIdentity) : undefined;
      // These bounded roots preserve changes to conventional Symfony inputs
      // for an eventual pre-provider restore path. Provider output still has
      // to be recomputed before today's framework fingerprint can be checked.
      const routeInputs = routeProviderInputsByRoot.get(root);
      const validRouteInputs = routeInputs?.revision === routeProviderCacheRevision ? routeInputs : undefined;
      const scopedSourceRoots = frameworkFingerprint ? [
        { path: resolve(root, 'config'), extensions: ['*'] },
        { path: resolve(root, 'app/config'), extensions: ['*'] },
        { path: resolve(root, 'var/cache/dev'), extensions: ['.xml'] },
        ...[...(validRouteInputs?.directories ?? [])].map((path) => ({ path, extensions: ['*'] })),
      ] : undefined;
      const frameworkConfigFiles = frameworkFingerprint ? [...(symfonyServiceConfigPathsByRoot.get(root) ?? [])] : [];
      const frameworkAttemptedFiles = frameworkFingerprint ? [...(symfonyServiceInputPathsByRoot.get(root)?.paths ?? [])] : [];
      // Complete candidate reads are already covered by recursive source-root
      // discovery and content hashing. Keep explicit paths only for metadata,
      // dependencies and negative lookups outside that set.
      const additionalFiles = [...new Set([...metadata.map((read) => read.path),
        ...frameworkConfigFiles, ...frameworkAttemptedFiles, ...[...(validRouteInputs?.files ?? [])],
        ...(providerImplementationFiles ?? []),
        ...reads.map((read) => read.path).filter((path) => !candidates.reads.has(resolve(path)))])];
      const context = JSON.stringify({ schema: 1, key, environment, loaded, attempted,
        candidates: { key: candidates.key, reads: [...candidates.reads].sort(([a], [b]) => a.localeCompare(b)),
          skipped: [...candidates.skipped].sort(([a], [b]) => a.localeCompare(b)) } });
      const buffers = documents.all().map((document) => ({ uri: document.uri, source: document.getText() }));
      if (await captureReferenceEngineIdentity(referenceEngineInputs!) !== engineIdentity || !semanticCurrent()) return;
      if (!await skippedCandidateEvidenceMatches(candidates.skipped, current)) return;
      const snapshot = await captureReferenceInputSnapshot({ sourceRoots, scopedSourceRoots,
        excludeSourcePath: referenceSourceExclusion(project),
        includeFileStamps: Boolean(scopedSourceRoots), maxFileBytes: scopedSourceRoots ? 16 * 1024 * 1024 : undefined,
        additionalFiles, context, documents: buffers, shouldContinue: current });
      if (!snapshot || !semanticCurrent() || !referenceDependencyEvidenceMatches(snapshot, metadata, [])
        || !referenceDependencyEvidenceMatches(snapshot, reads, buffers)
        || !referenceCandidateEvidenceMatches(snapshot, candidates.reads,
          (path) => path.toLowerCase().endsWith('.php') && sourceRoots.some((sourceRoot) => pathWithin(sourceRoot, path))
            && !isAutoloadPathExcluded(project, path), candidates.skipped)
        || !await skippedCandidateEvidenceMatches(candidates.skipped, current)) return;
      if (await captureReferenceEngineIdentity(referenceEngineInputs!) !== engineIdentity || !semanticCurrent()
        || referenceEnvironment(root, project, workspace, engineIdentity) !== environment) return;
      if (await new ReferenceResultStore(cacheDirectory!).write({ schema: 1, key, environment, sourceRoots,
        ...(scopedSourceRoots ? { scopedSourceRoots, includeFileStamps: true } : {}), additionalFiles, context,
        ...(frameworkFingerprint ? { containerInputEvidenceComplete: symfonyServiceInputPathsByRoot.get(root)?.complete === true } : {}),
        ...(frameworkFingerprint ? { routeInputEvidenceComplete: validRouteInputs?.complete === true } : {}),
        ...(preProviderEnvironment ? { preProviderEnvironment, providerImplementationFiles, eventProviderUsed } : {}),
        loaded, ...(frameworkFingerprint ? { frameworkFingerprint } : {}), ...(queryHint ? { queryHint } : {}), fingerprint: snapshot.fingerprint,
        locations: result }, semanticCurrent)) connection.console.info(`[reference-cache] stored count=${result.length}`);
    };
    startReferenceWrite();
  };
}
const symfonyAutowireReferenceQueries = new Map<string, { epoch: number; references: Array<{ uri: string; source: string; start: number; end: number }> }>();
const controllerContextScanEpochs = new Map<string, number>();
interface ControllerContextScanTask {
  epoch: number;
  generation: number;
  waiters: Set<() => boolean>;
  promise: Promise<boolean>;
}
const controllerContextScanTasks = new Map<string, ControllerContextScanTask>();
function invalidateCandidates(uri: string, preservePreparedSource = false, changedUris: Iterable<string> = [uri]): void {
  if (testMode && documents.get(uri)) recordTestQueryDuration('candidateInvalidatedOpen', performance.now());
  invalidateContainerFacts();
  const root = rootForUri(uri); if (root) {
    const previousEpoch = projectEpochs.get(root) ?? 0;
    const epoch = previousEpoch + 1;
    projectEpochs.set(root, epoch);
    const sourceStillReady = indexingMode === 'progressive' && preservePreparedSource
      && referenceSourceReadyRoots.get(root) === previousEpoch;
    const activePreparation = indexingMode === 'progressive' && preservePreparedSource
      ? referenceSourcePreparations.get(root) : undefined;
    if (sourceStillReady) {
      referenceSourceReadyRoots.set(root, epoch);
      const light = referenceLightSummaries.get(root);
      if (light?.epoch === previousEpoch) {
        light.epoch = epoch;
        for (const changed of changedUris) {
          const path = pathForUri(changed); if (path) light.entries.delete(resolve(path));
        }
      }
    } else if (activePreparation?.epoch === previousEpoch) {
      // The active scan reads open buffers. Keep it alive while a user types;
      // restarting thousands of cached files for each edit starves References.
      activePreparation.epoch = epoch;
    } else {
      referenceSourceReadyRoots.delete(root);
      referenceLightSummaries.delete(root);
      if (indexingMode === 'progressive') scheduleProgressiveReferenceRefresh(root);
    }
  }
}
function reuseCandidateCoverageAfterOpenEdit(root: string, previousEpoch: number, document: TextDocument,
  workspace: SemanticWorkspace): void {
  if (indexingMode !== 'onDemand' || activeIndexing || documents.get(document.uri) !== document
    || workspace.source(document.uri) !== document.getText() || (projectEpochs.get(root) ?? 0) !== previousEpoch + 1) return;
  // A complete scan has covered unchanged files. The open file is fully updated
  // in this workspace; refresh its receiver evidence before reusing References.
  // Reference result persistence retains its own epoch-bound input proof.
  const implementationPrefix = `${root}:symbol:declarations:dependencies:`;
  const referencePrefix = `${root}:symbol:declarations:`;
  for (const [key, epoch] of candidateQueries) {
    if (epoch !== previousEpoch) continue;
    if (key.startsWith(implementationPrefix)) {
      candidateQueries.set(key, previousEpoch + 1);
      continue;
    }
    if (!key.startsWith(referencePrefix)) continue;
    const receiversByUri = candidateReceiverMethodsByUri.get(key);
    if (!receiversByUri) continue;
    const suffix = key.slice(referencePrefix.length).replace(/^exact:/, '');
    if (!suffix || suffix.startsWith('dependencies:')) continue;
    const names = new Set(suffix.split(','));
    receiversByUri.set(document.uri, workspace.assignedReceiverMethods(document.uri, names));
    const receivers = new Map<string, AssignedReceiverMethod>();
    for (const methods of receiversByUri.values()) for (const item of methods) {
      receivers.set(`${item.owner.toLowerCase()}::${item.method.toLowerCase()}`, item);
    }
    candidateReceiverMethods.set(key, [...receivers.values()]);
    candidateQueries.set(key, previousEpoch + 1);
  }
  const freshness = methodFreshnessEvidence.get(workspace);
  if (freshness) for (const [key, evidence] of freshness) {
    if (evidence.root === root && evidence.epoch === previousEpoch && candidateQueries.get(key) === previousEpoch + 1) {
      freshness.set(key, { ...evidence, epoch: previousEpoch + 1 });
    }
  }
  referenceCandidateReads.delete(workspace);
}
const progressiveRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
const progressiveMemoryDeferredRoots = new Set<string>();
function scheduleProgressiveReferenceRefresh(root: string): void {
  const previous = progressiveRefreshTimers.get(root); if (previous) clearTimeout(previous);
  const timer = setTimeout(() => {
    progressiveRefreshTimers.delete(root);
    void (async (): Promise<void> => {
      await activeIndexing?.catch(() => undefined);
      if (referenceSourceReadyRoots.get(root) === (projectEpochs.get(root) ?? 0)) return;
      if (process.memoryUsage().rss > referenceMemoryBudgetMiB * 1024 * 1024) {
        if (!progressiveMemoryDeferredRoots.has(root)) {
          progressiveMemoryDeferredRoots.add(root);
          connection.console.info(`[reference-progressive] refresh deferred root=${root} rssMiB=${Math.ceil(process.memoryUsage().rss / 1048576)} budgetMiB=${referenceMemoryBudgetMiB}`);
        }
        return;
      }
      progressiveMemoryDeferredRoots.delete(root);
      await startIndexWorkspace('progressive-source-change');
    })().catch((error: unknown) => connection.console.warn(outputMessage(clientDiagnosticLanguage, 'progressiveRefreshFailed', String(error))));
  }, 2_000);
  progressiveRefreshTimers.set(root, timer);
}
async function ripgrepCandidatePaths(project: ComposerProject, names: string[], executable: string,
  includeDependencies = false, minNameLength = 8, rootsOverride?: readonly string[], maxPaths?: number,
  wholeIdentifiers = false): Promise<(CandidatePaths & { complete: boolean }) | undefined> {
  // The portable search uses the same matcher as the project inventory.
  // ripgrep globs use different rules for extglobs and directory matches.
  if (project.workspaceIndexExclusions) return undefined;
  if (!names.length || names.length > 16 || names.some((name) => name.length < minNameLength || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))) return undefined;
  const paths = rootsOverride ?? (includeDependencies ? allAutoloadPaths(project) : projectAutoloadPaths(project));
  if (!paths.length) return undefined;
  // Compare with the actual search start. A one-second cushion treats freshly
  // created but unchanged project files as concurrent edits and can exhaust
  // a small candidate budget before any matching source is read.
  const startedAt = Date.now();
  return new Promise((done) => {
    const child = spawn(executable, ['--no-config', '--no-ignore', '--hidden', '--follow', '--text', '--files-with-matches', '--null', '--ignore-case',
      ...(wholeIdentifiers ? [] : ['--fixed-strings']), '--glob', '*.[pP][hH][pP]',
      ...names.flatMap((name) => ['-e', wholeIdentifiers ? `(?:^|[^A-Za-z0-9_])${name}(?:$|[^A-Za-z0-9_])` : name]),
      '--', ...paths], { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = []; let size = 0; let failed = false; let truncated = false; let pathCount = 0;
    const timer = setTimeout(() => { failed = true; child.kill(); }, 1_500);
    child.stdout.on('data', (chunk: Buffer) => {
      if (truncated || failed) return;
      size += chunk.length; if (size > 8 * 1024 * 1024) { failed = true; child.kill(); return; }
      chunks.push(chunk);
      if (maxPaths !== undefined) {
        for (const byte of chunk) if (byte === 0) pathCount += 1;
        if (pathCount >= maxPaths) { truncated = true; child.kill(); }
      }
    });
    child.once('error', () => { failed = true; });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (failed || !truncated && code !== 0 && code !== 1) { done(undefined); return; }
      done({ paths: new Set(Buffer.concat(chunks).toString('utf8').split('\0').filter(Boolean)
        .slice(0, maxPaths).map((path) => resolve(path))), startedAt, complete: !truncated });
    });
  });
}

function statReferenceSource(path: string): Promise<Stats> {
  return new Promise((done, reject) => statCallback(path, (error, info) => error ? reject(error) : done(info)));
}

function readReferenceSource(path: string): Promise<string> {
  return new Promise((done, reject) => readFileCallback(path, 'utf8', (error, source) => error ? reject(error) : done(source)));
}

/** Prepared facts avoid reparsing unchanged sources, but do not prove that the
 * current disk candidate set still matches the completed background scan. */
async function preparedReferenceCandidatesUnchanged(workspace: SemanticWorkspace, root: string,
  names: ReadonlySet<string>, cancelled: () => boolean): Promise<boolean> {
  const epoch = projectEpochs.get(root) ?? 0;
  const current = (): boolean => !shuttingDown && !cancelled() && (projectEpochs.get(root) ?? 0) === epoch
    && referenceSourceReadyRoots.get(root) === epoch;
  const project = await composerProjectForRoot(root);
  if (!project || !current()) return false;
  let reusable = false;
  try {
    const normalizedNames = [...names].sort();
    const sourceRoots = projectAutoloadPaths(project);
    // Keep non-ASCII names on the existing substring fallback. ASCII boundaries
    // also retain quoted names and conservatively include Unicode neighbours.
    const identifierPattern = normalizedNames.length && normalizedNames.every((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
      ? new RegExp(`(?<![A-Za-z0-9_])(?:${normalizedNames.join('|')})(?![A-Za-z0-9_])`, 'i') : undefined;
    const searched = referenceRipgrepMode === 'off' || referenceRipgrepMode === 'portable' ? undefined
      : await ripgrepCandidatePaths(project, normalizedNames, referenceRipgrepMode === 'system' ? '/usr/bin/rg' : 'rg',
        false, 1, undefined, indexLimits.maxFiles + 1, true);
    const candidates = searched?.complete ? searched : await portableCandidatePaths(sourceRoots,
      normalizedNames, project, current, Math.max(50_000, indexLimits.maxFiles), 8_000, true);
    if (!candidates || !current()) return false;
    const projectPaths = new Map<string, boolean>();
    const projectPath = (path: string): boolean => {
      const normalized = resolve(path);
      const cached = projectPaths.get(normalized); if (cached !== undefined) return cached;
      const included = sourceRoots.some((sourceRoot) => pathWithin(sourceRoot, normalized))
        && !isAutoloadPathExcluded(project, normalized);
      projectPaths.set(normalized, included);
      return included;
    };
    const paths = new Map([...candidates.paths].filter(projectPath).map((path) => [path, indexedUriForPath(root, path)]));
    // A previous candidate can lose the spelling or disappear entirely before
    // a watcher runs. Refresh that old source too, so a filtered scan cannot
    // leave its obsolete references in the semantic workspace.
    for (const uri of workspace.documentUris()) {
      const path = pathForUri(uri); if (!path || !projectPath(path)) continue;
      const source = workspace.source(uri);
      const searchableSource = identifierPattern ? source : source?.toLowerCase();
      if (searchableSource && (identifierPattern ? identifierPattern.test(searchableSource)
        : normalizedNames.some((name) => searchableSource.includes(name)))) paths.set(resolve(path), uri);
    }
    if (paths.size > indexLimits.maxFiles) return false;
    let unchanged = true; let bytes = 0;
    let openDocuments: readonly TextDocument[] = [];
    let openLocations: typeof workspaceFolderLocations | undefined;
    const openUrisByPath = new Map<string, string>();
    const pathKeys = new Map<string, string>();
    const openAt = (path: string): TextDocument | undefined => {
      const currentDocuments = documents.all();
      if (openLocations !== workspaceFolderLocations || currentDocuments.length !== openDocuments.length
        || currentDocuments.some((document, index) => document.uri !== openDocuments[index]?.uri)) {
        if (openLocations !== workspaceFolderLocations) pathKeys.clear();
        openDocuments = currentDocuments; openLocations = workspaceFolderLocations;
        openUrisByPath.clear();
        for (const document of currentDocuments) {
          const documentPath = pathForUri(document.uri); if (!documentPath) continue;
          const key = filesystemPathKey(workspaceAliasPath(documentPath));
          if (!openUrisByPath.has(key)) openUrisByPath.set(key, document.uri);
        }
      }
      let key = pathKeys.get(path);
      if (key === undefined) { key = filesystemPathKey(workspaceAliasPath(path)); pathKeys.set(path, key); }
      const uri = openUrisByPath.get(key);
      // Cache membership only. Text and document identity always come from
      // the live store, including buffers whose publication is still pending.
      return uri ? documents.get(uri) : undefined;
    };
    const entries = [...paths];
    // Bound both filesystem work and retained source to eight candidates.
    // All reads finish before publication, which stays ordered and rechecks
    // cancellation, budgets and any buffer opened during the batch.
    for (let start = 0; start < entries.length; start += 8) {
      if (!current()) return false;
      const checked = await Promise.all(entries.slice(start, start + 8).map(async ([path, uri]) => {
        if (!current()) return { kind: 'invalid' as const, path, uri };
        if (openAt(path)) return { kind: 'open' as const, path, uri };
        try {
          const info = await statReferenceSource(path);
          return info.isFile() && info.size <= indexLimits.maxFileSizeBytes
            ? { kind: 'source' as const, path, uri, size: info.size }
            : { kind: 'invalid' as const, path, uri };
        } catch (error) {
          return { kind: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' as const : 'invalid' as const, path, uri };
        }
      }));
      let reservedBytes = bytes;
      for (const entry of checked) {
        if (!current() || entry.kind === 'invalid') return false;
        if (entry.kind === 'source') reservedBytes += entry.size;
        if (reservedBytes > indexLimits.maxTotalBytes) return false;
      }
      const snapshots = await Promise.all(checked.map(async (entry) => {
        if (entry.kind !== 'source') return { ...entry, source: undefined };
        if (!current()) return { ...entry, kind: 'invalid' as const, source: undefined };
        try { return { ...entry, source: await readReferenceSource(entry.path) }; }
        catch { return { ...entry, kind: 'invalid' as const, source: undefined }; }
      }));
      for (const { kind, path, uri, source } of snapshots) {
        if (!current() || kind === 'invalid') return false;
        if (kind === 'open') continue;
        if (kind === 'missing') {
          if (!openAt(path) && workspace.source(uri) !== undefined) { workspace.remove(uri); unchanged = false; }
          continue;
        }
        if (source === undefined) return false;
        bytes += Buffer.byteLength(source);
        if (bytes > indexLimits.maxTotalBytes || Buffer.byteLength(source) > indexLimits.maxFileSizeBytes) return false;
        if (openAt(path)) continue;
        const previous = workspace.source(uri);
        if (previous !== source) {
          unchanged = false;
          if (previous !== undefined) workspace.update(uri, source);
        }
      }
    }
    reusable = unchanged && current();
    return reusable;
  } finally {
    // A subsequent candidate scan must search again rather than reuse a path
    // filter that predates this newly observed disk state.
    if (!reusable) candidatePathSearches.delete(project);
  }
}

async function methodCandidatePathsUnchanged(workspace: SemanticWorkspace, root: string, key: string,
  names: Set<string>, cancelled: () => boolean): Promise<boolean> {
  const checkStarted = performance.now();
  if (candidateQueries.get(key) !== (projectEpochs.get(root) ?? 0) || referenceRipgrepMode === 'off') return false;
  const normalizedNames = [...names].sort();
  if (normalizedNames.some((name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))) return false;
  const project = await composerProjectForRoot(root);
  const evidence = methodFreshnessEvidence.get(workspace)?.get(key);
  if (!project || !evidence || evidence.root !== root || evidence.key !== key
    || evidence.epoch !== (projectEpochs.get(root) ?? 0) || cancelled()) return false;
  const searchStarted = performance.now();
  const current = referenceRipgrepMode === 'portable' ? undefined
    : await ripgrepCandidatePaths(project, normalizedNames, referenceRipgrepMode === 'system' ? '/usr/bin/rg' : 'rg', false, 1);
  const candidates = current ?? await portableCandidatePaths(projectAutoloadPaths(project), normalizedNames,
    project, () => !cancelled(), Math.max(50_000, indexLimits.maxFiles));
  recordTestQueryDuration('methodReferenceFreshnessSearch', searchStarted);
  if (!candidates || candidates.paths.size > 256 || cancelled()) return false;
  const hashStarted = performance.now();
  for (const path of candidates.paths) {
    if (cancelled()) return false;
    const hash = evidence.reads.get(path);
    if (!hash) return false;
    let source: string;
    try { source = await readFile(path, 'utf8'); } catch { return false; }
    if (createHash('sha256').update(source).digest('hex') !== hash) return false;
  }
  recordTestQueryDuration('methodReferenceFreshnessHash', hashStarted);
  // A source that used to contain the method can lose it without a watcher
  // event. Open buffers already update the semantic workspace directly.
  for (const path of evidence.reads.keys()) {
    const uri = indexedUriForPath(root, path);
    if (documents.get(uri)) continue;
    const source = workspace.source(uri)?.toLowerCase();
    if (source && normalizedNames.some((name) => source.includes(name)) && !candidates.paths.has(path)) return false;
  }
  recordTestQueryDuration('methodReferenceFreshnessTotal', checkStarted);
  return !cancelled() && evidence.epoch === (projectEpochs.get(root) ?? 0);
}

async function performNamedCandidateScan(workspace: SemanticWorkspace, root: string, names: Set<string>, cancelled: () => boolean, retries: number,
  mode: 'symbol' | 'named-argument', deferBodies: boolean, prepareInWorkers: boolean, showProgress: boolean,
  forceFull = false, includeDependencies = false): Promise<boolean> {
  if (indexingMode === 'off') return false;
  const normalizedNames = [...names].sort();
  const exactSymbols = experimentalReferenceClosure && !forceFull && mode === 'symbol' && deferBodies;
  const exactPatterns = exactSymbols ? normalizedNames.map((name) => new RegExp(
    `(?<![\\p{L}\\p{N}_])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'iu')) : [];
  const namedArgumentPatterns = mode === 'named-argument' ? normalizedNames.map((name) => new RegExp(
    `(?:^|[^\\p{L}\\p{N}_])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|/\\*[\\s\\S]*?\\*/|//[^\\r\\n]*(?:\\r?\\n|$)|#[^\\r\\n]*(?:\\r?\\n|$))*:`, 'iu')) : [];
  const key = `${root}:${mode}:${deferBodies ? 'declarations' : 'full'}:${includeDependencies ? 'dependencies:' : ''}${exactSymbols ? 'exact:' : ''}${normalizedNames.join(',')}`;
  const epoch = projectEpochs.get(root) ?? 0;
  if (candidateQueries.get(key) === epoch) return true;
  connection.console.info(`[candidate-scan-start] mode=${mode} names=${normalizedNames.join(',')} root=${root} defer=${deferBodies} epoch=${epoch}`);
  candidateReceiverMethods.delete(key);
  candidateReceiverMethodsByUri.delete(key);
  referenceCandidateReads.delete(workspace);
  methodFreshnessEvidence.get(workspace)?.delete(key);
  const candidateReads = new Map<string, string>(); const skippedCandidateStamps = new Map<string, SkippedCandidateStamp>();
  let candidateReadsComplete = true;
  const recordCandidateRead = (path: string, hash: string): void => {
    if (!candidateReadsComplete) return;
    const normalized = resolve(path);
    if (!candidateReads.has(normalized) && candidateReads.size + skippedCandidateStamps.size >= 50_000) { candidateReadsComplete = false; return; }
    candidateReads.set(normalized, hash);
    skippedCandidateStamps.delete(normalized);
  };
  const started = Date.now(); let candidates = 0; let restoredCandidates = 0; let declarationCandidates = 0; let restoredDeclarations = 0; let preparedCandidates = 0; let preparedRestores = 0;
  const fullCandidateTypes = new Set<string>();
  const skippedExactSources: Array<{ uri: string; source: string }> = [];
  let skippedCachedExact = false;
  const scanBegan = testMode ? performance.now() : 0;
  const receiverMethods = new Map<string, AssignedReceiverMethod>();
  const receiverMethodsByUri = new Map<string, AssignedReceiverMethod[]>();
  const recordReceiverMethods = (uri: string, items: unknown): void => {
    if (!Array.isArray(items) || items.length > 10_000) return;
    const valid = items.filter((item) => item && typeof item.owner === 'string'
      && typeof item.method === 'string') as AssignedReceiverMethod[];
    receiverMethodsByUri.set(uri, valid);
    for (const item of valid) receiverMethods.set(`${item.owner.toLowerCase()}::${item.method.toLowerCase()}`, item);
  };
  let progress: Awaited<ReturnType<typeof connection.window.createWorkDoneProgress>> | undefined;
  let progressFinished = false;
  if (showProgress && supportsWorkDoneProgress) {
    void connection.window.createWorkDoneProgress().then((created) => {
      created.begin(progressMessage(clientDiagnosticLanguage, 'prepareQuery'), 0,
        progressMessage(clientDiagnosticLanguage, 'findCandidates'), true);
      if (progressFinished) created.done(); else progress = created;
    }).catch((error: unknown) => connection.console.warn(`PHP candidate progress could not start: ${String(error)}`));
  }
  try {
  if (testPauseNextQueries.has('candidateScanStart')) await pauseTestQuery('candidateScanStart');
  const projectStarted = performance.now();
  const project = await composerProjectForRoot(root);
  recordTestQueryDuration('candidateProject', projectStarted);
  const light = referenceLightSummaries.get(root);
  const usableLight = light?.epoch === epoch && mode === 'symbol'
    && normalizedNames.every((name) => /^[a-z_][a-z0-9_]*$/.test(name)) ? light.entries : undefined;
  const rgStarted = Date.now(); const prefilterStarted = performance.now();
  const canPrefilter = referenceRipgrepMode !== 'off' && !forceFull && project && mode === 'symbol'
    && normalizedNames.length > 0 && normalizedNames.length <= 16
    && normalizedNames.every((name) => name.length >= 8 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name));
  const pathSearchKey = `${includeDependencies ? 'dependencies:' : 'project:'}${referenceRipgrepMode}:${normalizedNames.join(',')}`;
  const existingPathSearches = canPrefilter ? candidatePathSearches.get(project) : undefined;
  let prefilterCandidates = existingPathSearches?.get(pathSearchKey);
  const cachedPathSearch = Boolean(prefilterCandidates);
  if (!prefilterCandidates && canPrefilter) {
    const rgCandidates = referenceRipgrepMode !== 'portable'
      ? await ripgrepCandidatePaths(project, normalizedNames, referenceRipgrepMode === 'system' ? '/usr/bin/rg' : 'rg', includeDependencies) : undefined;
    prefilterCandidates = rgCandidates ?? await portableCandidatePaths(
      includeDependencies ? allAutoloadPaths(project) : projectAutoloadPaths(project), normalizedNames,
      project, () => !cancelled(), Math.max(50_000, indexLimits.maxFiles));
  }
  recordTestQueryDuration('candidatePrefilter', prefilterStarted);
  if (prefilterCandidates) connection.console.info(`[reference-candidates] paths=${prefilterCandidates.paths.size} elapsedMs=${Date.now() - rgStarted} cached=${cachedPathSearch}`);
  const indexStarted = performance.now();
  let firstCandidateProgress = false;
  const statBatches = prefilterCandidates
    ? new SourceStatBatches(() => !cancelled() && progress?.token.isCancellationRequested !== true) : undefined;
  let scan: Awaited<ReturnType<typeof indexComposerSources>>;
  try { scan = await indexComposerSources(root, { project, includeDependencies, limits: indexLimits, readConcurrency: 128, yieldEvery: 100,
    inspectSource: statBatches?.inspect,
    skipSourceOutsideBudget: Boolean(prefilterCandidates),
    skipSource: prefilterCandidates ? (path, info): boolean => {
      const normalized = resolve(path);
      if (prefilterCandidates.paths.has(normalized) || info.mtimeMs >= prefilterCandidates.startedAt || info.ctimeMs >= prefilterCandidates.startedAt) return false;
      if (!skippedCandidateStamps.has(normalized) && candidateReads.size + skippedCandidateStamps.size >= 50_000) {
        candidateReadsComplete = false; return false;
      }
      skippedCandidateStamps.set(normalized, { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs });
      return true;
    } : undefined,
    shouldContinue: (): boolean => !cancelled() && progress?.token.isCancellationRequested !== true, uriForPath: (path) => indexedUriForPath(root, path),
    onProgress: (state): void => {
      if (!firstCandidateProgress) { firstCandidateProgress = true; recordTestQueryDuration('candidateInventory', indexStarted); }
      if (state.files % 100 === 0) progress?.report(Math.round(state.files / Math.max(1, state.total) * 100),
        progressMessage(clientDiagnosticLanguage, 'fileCount', String(state.files), String(state.total)));
    },
    prepareSource: prepareInWorkers ? ({ uri, path, source, hash }): Promise<PreparedCandidate | undefined> => {
      const cachedLight = usableLight?.get(resolve(path));
      if (!documents.get(uri) && cachedLight?.hash === hash && sourceCandidateSummaryDecision(cachedLight.summary, names,
        exactSymbols ? 'symbol' : 'substring-symbol') === 'skip') {
        return Promise.resolve({ id: 0, uri, hash, summary: cachedLight.summary, matches: false, declarationsOnly: false });
      }
      return exactSymbols
      && !exactPatterns.some((pattern) => pattern.test(source))
      ? Promise.resolve({ id: 0, uri, hash, summary: { schema: 1, complete: false, symbols: [], namedArguments: [] }, matches: false, declarationsOnly: false })
      : candidateWorkers.prepare({ uri, source, hash, names: normalizedNames, mode, deferBodies, exactSymbols });
    } : undefined,
    onSource: ({ uri, path, source, hash, prepared }) => {
      recordCandidateRead(path, hash);
      const open = documents.get(uri); const effective = open?.getText() ?? source;
      const candidate = !open && prepared && typeof prepared === 'object' && (prepared as PreparedCandidate).uri === uri
        && (prepared as PreparedCandidate).hash === hash ? prepared as PreparedCandidate : undefined;
      const summary = candidate?.summary ?? createSourceCandidateSummary(effective, mode === 'named-argument');
      const matches = candidate?.matches ?? (mode === 'named-argument'
        ? namedArgumentPatterns.some((pattern) => pattern.test(effective))
        : exactSymbols ? sourceCandidateSummaryDecision(summary, names, 'symbol') !== 'skip'
          : normalizedNames.some((name) => effective.toLowerCase().includes(name)));
      if (!matches && workspace.source(uri) !== undefined && workspace.source(uri) !== effective) {
        workspace.update(uri, effective, Boolean(open));
      }
      if (exactSymbols && !matches) {
        skippedExactSources.push({ uri, source: effective }); return undefined;
      }
      const declarationsOnly = matches && deferBodies && !open && mode === 'symbol'
        && sourceCandidateSummaryDecision(summary, names, 'symbol') === 'skip';
      let sourceReceiverMethods: AssignedReceiverMethod[] = [];
      if (matches) {
        if (candidate?.facts && candidate.facts.kind === (declarationsOnly ? 'declarations' : 'full')) {
          workspace.updatePrepared(uri, effective, candidate.facts); preparedCandidates += 1;
        }
        else if (declarationsOnly) workspace.updateDeclarations(uri, effective);
        else workspace.update(uri, effective, Boolean(open));
        if (!declarationsOnly && mode === 'symbol') {
          sourceReceiverMethods = workspace.assignedReceiverMethods(uri, names);
          recordReceiverMethods(uri, sourceReceiverMethods);
        }
        if (declarationsOnly) declarationCandidates += 1;
        if (exactSymbols && !declarationsOnly) {
          for (const declaration of workspace.sourceDeclarationSnapshot(uri)?.declaration.declarations ?? []) {
            if (!declaration.anonymous) fullCandidateTypes.add(declaration.fqcn);
          }
        }
        candidates += 1;
      }
      const snapshot = matches && !declarationsOnly && effective === source ? workspace.snapshotForPersistence(uri) : undefined;
      const declarationSnapshot = declarationsOnly ? workspace.sourceDeclarationSnapshot(uri) : undefined;
      const pending = cacheDirectory && (snapshot || declarationSnapshot)
        ? candidateWorkers.compress({ hash, snapshot: snapshot ?? declarationSnapshot!, declarationsOnly: !snapshot })
          .then((result) => {
            if (result?.kind === 'compressed' && (snapshot ? result.semantic : result.declarations)) return result;
            try {
              return snapshot
                ? { semantic: compressCachedProjectPhpFile(createCachedProjectPhpFile(snapshot,
                  { schema: 7, doctrineMethods: [], doctrineProperties: [], doctrineRepositoryLookups: [] }, hash)) }
                : { declarations: compressCachedSourceDeclaration(declarationSnapshot!, hash) };
            } catch { return {}; /* Oversized snapshots remain candidates and are reparsed next query. */ }
          }) : undefined;
      return effective === source ? { summary, pending, receiverMethods: sourceReceiverMethods } : undefined;
    },
    cache: cacheDirectory ? {
      directory: cacheDirectory, key: `${exactSymbols ? 'source-candidates-exact-test' : 'source-candidates'}${includeDependencies ? '-dependencies' : ''}`,
      version: 'source-candidates-v7',
      finalizePayload: async (payload): Promise<unknown> => {
        const entry = payload as { summary: ReturnType<typeof createSourceCandidateSummary>; receiverMethods?: AssignedReceiverMethod[]; pending?: Promise<{
          semantic?: ReturnType<typeof compressCachedProjectPhpFile>; declarations?: ReturnType<typeof compressCachedSourceDeclaration> }> };
        const compressed = await entry.pending;
        return { summary: entry.summary, receiverMethods: entry.receiverMethods, semantic: compressed?.semantic, declarations: compressed?.declarations };
      },
      prepareRestore: (payload, { uri, hash }): Promise<PreparedCandidateRestore | undefined> | undefined => {
        const entry = payload as { summary?: unknown } | null;
        const decision = sourceCandidateSummaryDecision(entry?.summary, names, mode === 'symbol' ? 'substring-symbol' : mode);
        return decision === 'source' && !documents.get(uri)
          ? candidateWorkers.restore({ uri, hash, payload, deferBodies }) : undefined;
      },
      restore: (payload, { uri, path, hash }, prepared): boolean | 'source' => {
        recordCandidateRead(path, hash);
        const entry = payload as { summary?: unknown; receiverMethods?: AssignedReceiverMethod[]; semantic?: unknown; declarations?: unknown } | null;
        const decision = sourceCandidateSummaryDecision(entry?.summary, names, mode === 'symbol' ? 'substring-symbol' : mode);
        if (decision === 'skip') { if (exactSymbols) skippedCachedExact = true; return true; }
        if (decision === 'rebuild' || documents.get(uri)) return decision === 'source' ? 'source' : false;
        const candidate = prepared && typeof prepared === 'object' && (prepared as PreparedCandidateRestore).kind === 'restored'
          && (prepared as PreparedCandidateRestore).uri === uri && (prepared as PreparedCandidateRestore).hash === hash
          ? prepared as PreparedCandidateRestore : undefined;
        const declarations = candidate?.declaration ?? (deferBodies ? restoreCachedSourceDeclaration(entry?.declarations, uri, hash) : undefined);
        if (declarations && workspace.restoreSourceDeclaration(declarations, uri)) {
          if (mode === 'symbol') recordReceiverMethods(uri, entry?.receiverMethods ?? []);
          if (candidate?.declaration) preparedRestores += 1;
          restoredCandidates += 1; restoredDeclarations += 1; return true;
        }
        const cached = candidate?.semantic ?? restoreCachedProjectPhpFile(decompressCachedProjectPhpFile(entry?.semantic), uri);
        if (cached?.checksums.source === hash && (deferBodies
          ? workspace.restoreDeclaration(cached.semantic, uri) : workspace.restore(cached.semantic, uri))) {
          if (mode === 'symbol') recordReceiverMethods(uri, entry?.receiverMethods ?? []);
          if (candidate?.semantic) preparedRestores += 1;
          restoredCandidates += 1; return true;
        }
        return 'source';
      },
    } : undefined,
  }); } finally { statBatches?.close(); }
  recordTestQueryDuration('candidateIndex', indexStarted);
  if (prefilterCandidates && !cachedPathSearch && project && !cancelled()
    && (includeDependencies ? scan.complete : scan.projectComplete) && (projectEpochs.get(root) ?? 0) === epoch) {
    const searches = existingPathSearches ?? new Map<string, CandidatePaths>();
    searches.delete(pathSearchKey); searches.set(pathSearchKey, prefilterCandidates);
    if (searches.size > 16) searches.delete(searches.keys().next().value!);
    if (!existingPathSearches) candidatePathSearches.set(project, searches);
  }
  // Include unsaved buffers even when their disk text doesn't mention the symbol.
  for (const document of documents.all().filter((item) => rootForUri(item.uri) === root && item.languageId === 'php')) workspace.update(document.uri, document.getText(), true);
  if (mode === 'symbol') for (const document of documents.all().filter((item) => rootForUri(item.uri) === root && item.languageId === 'php')) {
    recordReceiverMethods(document.uri, workspace.assignedReceiverMethods(document.uri, names));
  }
  if (exactSymbols) {
    const visited = new Set<string>(); const unresolvedDependencies = new Set<string>(); let frontier = [...fullCandidateTypes]; let loadedDependencies = 0;
    for (let depth = 0; depth < 32 && frontier.length; depth += 1) {
      const dependencies = [...new Set(frontier.flatMap((fqcn) => workspace.directDeclarationDependencies(fqcn)))]
        .filter((fqcn) => !visited.has(fqcn.toLowerCase()) && !workspace.typeByFqcn(fqcn));
      for (const fqcn of dependencies) visited.add(fqcn.toLowerCase());
      for (let start = 0; start < dependencies.length; start += 4) {
        if (cancelled()) return false;
        await hydrateCanonicalTypes(workspace, root, dependencies.slice(start, start + 4), true, 64);
      }
      const loaded = dependencies.filter((fqcn) => workspace.typeByFqcn(fqcn));
      for (const fqcn of dependencies) if (!workspace.typeByFqcn(fqcn)) unresolvedDependencies.add(fqcn);
      loadedDependencies += loaded.length; frontier = loaded;
    }
    connection.console.info(`[reference-closure] roots=${fullCandidateTypes.size} loaded=${loadedDependencies} unresolved=${visited.size - loadedDependencies} missing=${JSON.stringify([...unresolvedDependencies])}`);
    const unresolvedProjectType = [...unresolvedDependencies].some((fqcn) => project?.psr4.some((mapping) =>
      fqcn.toLowerCase().startsWith(mapping.prefix.toLowerCase())));
    const receiverOwners = [...new Set([...receiverMethods.values()].map((item) => item.owner))];
    for (let start = 0; start < receiverOwners.length; start += 16) {
      if (cancelled()) return false;
      await hydrateCanonicalTypes(workspace, root, receiverOwners.slice(start, start + 16), true, 64);
    }
    const unresolvedReceivers = receiverOwners.filter((fqcn) => !workspace.typeByFqcn(fqcn));
    const unresolvedProjectReceivers = unresolvedReceivers.filter((fqcn) => project?.psr4.some((mapping) =>
      fqcn.toLowerCase().startsWith(mapping.prefix.toLowerCase())));
    const nonPsr4Autoload = Boolean(project?.classmap.length || project?.files.length || project?.psr0.length);
    let possibleSkippedReceiverDeclaration = Boolean((prefilterCandidates || skippedCachedExact) && unresolvedProjectReceivers.length);
    if (!possibleSkippedReceiverDeclaration && unresolvedProjectReceivers.length) {
      const syntaxParser = await parser();
      for (const { uri, source } of skippedExactSources) {
        if (cancelled()) return false;
        if (!unresolvedProjectReceivers.some((fqcn) => source.toLowerCase().includes(fqcn.split('\\').at(-1)!.toLowerCase()))) continue;
        const parsed = syntaxParser.parseDeclarations(source, uri);
        try {
          if (parsed.tree.rootNode.hasError || parsed.declarations.some((declaration) =>
            unresolvedProjectReceivers.some((fqcn) => declaration.fqcn.toLowerCase() === fqcn.toLowerCase()))) {
            possibleSkippedReceiverDeclaration = true; break;
          }
        } finally { parsed.tree.delete(); }
      }
    }
    if (unresolvedProjectType || unresolvedDependencies.size && nonPsr4Autoload
      || possibleSkippedReceiverDeclaration || unresolvedReceivers.length && nonPsr4Autoload) {
      connection.console.info(`[reference-closure] falling back to full candidate scan for unresolved ${possibleSkippedReceiverDeclaration ? 'receiver declaration' : 'project declaration'}`);
      return performNamedCandidateScan(workspace, root, names, cancelled, retries, mode, deferBodies, prepareInWorkers, false, true, includeDependencies);
    }
  }
  connection.console.info(`[named-candidates] files=${scan.files} cached=${scan.cached} parsed=${candidates} restored=${restoredCandidates} declarations=${declarationCandidates} restoredDeclarations=${restoredDeclarations} prepared=${preparedCandidates} preparedRestores=${preparedRestores} elapsedMs=${Date.now() - started}`);
  if (testPauseNextQueries.has('candidateScanResult')) await pauseTestQuery('candidateScanResult');
  if (progress?.token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'typeQueryCancelled'));
  if (cancelled()) return false;
  if ((projectEpochs.get(root) ?? 0) !== epoch) {
    recordTestQueryDuration('candidateEpochRetry', scanBegan);
    await applyPendingFiles();
    return retries > 0 ? performNamedCandidateScan(workspace, root, names, cancelled, retries - 1,
      mode, deferBodies, prepareInWorkers, showProgress, forceFull, includeDependencies) : false;
  }
  if (!(includeDependencies ? scan.complete : scan.projectComplete)) return false;
  if (candidateReadsComplete && candidateReads.size + skippedCandidateStamps.size === scan.files) {
    const evidence = { root, key, epoch, reads: candidateReads, skipped: skippedCandidateStamps };
    referenceCandidateReads.set(workspace, evidence);
    if (mode === 'symbol' && deferBodies) {
      const freshness = methodFreshnessEvidence.get(workspace) ?? new Map<string, CandidateReadEvidence>();
      freshness.delete(key); freshness.set(key, evidence);
      while (freshness.size > 8) freshness.delete(freshness.keys().next().value!);
      methodFreshnessEvidence.set(workspace, freshness);
    }
  }
  candidateReceiverMethods.set(key, [...receiverMethods.values()]);
  candidateReceiverMethodsByUri.set(key, receiverMethodsByUri);
  candidateQueries.set(key, epoch); return true;
  } finally { progressFinished = true; progress?.done(); }
}

async function scanNamedCandidates(workspace: SemanticWorkspace, root: string, names: Set<string>, cancelled: () => boolean, retries = 2,
  mode: 'symbol' | 'named-argument' = 'symbol', deferBodies = false, prepareInWorkers = deferBodies,
  showProgress = true, includeDependencies = false): Promise<boolean> {
  if (cancelled()) return false;
  const epoch = projectEpochs.get(root) ?? 0;
  const key = `${root}:${mode}:${deferBodies ? 'declarations' : 'full'}:${includeDependencies ? 'dependencies:' : ''}${experimentalReferenceClosure && mode === 'symbol' && deferBodies ? 'exact:' : ''}${[...names].sort().join(',')}`;
  if (candidateQueries.get(key) === epoch) return true;
  let task = candidateScanTasks.get(key);
  if (!task || task.epoch !== epoch || task.workspace !== workspace) {
    const waiters = new Set<() => boolean>([cancelled]);
    let abandoned = false;
    // Once the scanner sees cancellation, a new waiter cannot restore its coverage.
    const isAbandoned = (): boolean => abandoned ||= [...waiters].every((isCancelled) => isCancelled());
    task = { epoch, workspace, waiters, isAbandoned, promise: Promise.resolve(false) };
    const running = task;
    task.promise = performNamedCandidateScan(workspace, root, names, isAbandoned, retries, mode, deferBodies, prepareInWorkers, showProgress,
      false, includeDependencies)
      .finally(() => { if (candidateScanTasks.get(key) === running) candidateScanTasks.delete(key); });
    candidateScanTasks.set(key, task);
  } else if (!task.isAbandoned()) task.waiters.add(cancelled);
  try {
    const ready = await new Promise<boolean>((done, fail) => {
      const timer = setInterval(() => { if (cancelled()) { clearInterval(timer); done(false); } }, 50);
      void task!.promise.then((value) => { clearInterval(timer); done(value); }, (error) => { clearInterval(timer); fail(error); });
    });
    if (!ready && !cancelled() && retries > 0 && (task.isAbandoned() || (projectEpochs.get(root) ?? 0) !== epoch)) {
      return scanNamedCandidates(workspace, root, names, cancelled, retries - 1, mode, deferBodies, prepareInWorkers,
        showProgress, includeDependencies);
    }
    return ready;
  } finally { task.waiters.delete(cancelled); task.isAbandoned(); }
}

const referencePrewarmTimers = new Map<string, ReturnType<typeof setTimeout>>();
const referencePrewarmRevisions = new Map<string, number>();
const referencePrewarmSelections = new Map<string, { version: number; epoch: number; line: number; character: number }>();
const pendingReferenceSelections = new Map<string, { version: number; position: { line: number; character: number } }>();
let activeReferenceRequest: { id: number; uri: string; version: number; position: { line: number; character: number } } | undefined;
const frameworkPrewarmTasks = new Map<string, { epoch: number; promise: Promise<void> }>();
let recentReferenceProofs: Promise<ReferenceResultProof[]> | undefined;
function sameReferenceToken(document: TextDocument, left: { line: number; character: number },
  right: { line: number; character: number }): boolean {
  const source = document.getText();
  const identifier = /[\p{L}\p{N}_]/u;
  const span = (position: { line: number; character: number }): string | undefined => {
    let offset = document.offsetAt(position);
    if (!identifier.test(source[offset] ?? '') && offset > 0 && identifier.test(source[offset - 1]!)) offset -= 1;
    if (!identifier.test(source[offset] ?? '')) return undefined;
    let start = offset; let end = offset + 1;
    while (start > 0 && identifier.test(source[start - 1]!)) start -= 1;
    while (end < source.length && identifier.test(source[end]!)) end += 1;
    return `${start}:${end}`;
  };
  const selected = span(left); return selected !== undefined && selected === span(right);
}
function cancelReferencePrewarm(uri: string): void {
  const timer = referencePrewarmTimers.get(uri); if (timer) clearTimeout(timer);
  referencePrewarmTimers.delete(uri);
  referencePrewarmSelections.delete(uri);
  referencePrewarmRevisions.set(uri, (referencePrewarmRevisions.get(uri) ?? 0) + 1);
}
async function selectedReferenceHint(document: TextDocument, root: string, workspace: SemanticWorkspace,
  position: { line: number; character: number }): Promise<ReferenceResultProof['queryHint'] | undefined> {
  const offset = document.offsetAt(position);
  const actual = document.positionAt(offset);
  if (actual.line !== position.line || actual.character !== position.character
    || workspace.referenceScope(document.uri, offset) !== 'project') return undefined;
  const promoted = workspace.closedPromotedPropertyRename(document.uri, offset);
  let type = promoted ? undefined : workspace.typeAt(document.uri, offset);
  let member = promoted || type ? undefined : workspace.referenceMemberAt(document.uri, offset);
  for (let depth = 0; depth < 4 && !promoted && !type && !member; depth += 1) {
    const loaded = await hydrateCanonicalTypes(workspace, root, [workspace.resolvedTypeNameAt(document.uri, offset),
      ...workspace.memberOwnerTypeNamesAt(document.uri, offset)].filter((fqcn): fqcn is string => Boolean(fqcn)));
    if (!loaded) break;
    type = workspace.typeAt(document.uri, offset);
    member = type ? undefined : workspace.referenceMemberAt(document.uri, offset);
  }
  const name = promoted?.name ?? type?.name ?? member?.name;
  if (!name) return undefined;
  const names = new Set([name.toLowerCase()]);
  if (type || member?.kind === 'method') names.add('dispatch');
  return { uri: document.uri, names: [...names].sort(), mode: promoted ? 'named-argument' : 'symbol',
    deferBodies: member?.kind === 'method' };
}
function scheduleReferencePrewarm(document: TextDocument, root: string, workspace: SemanticWorkspace,
  position?: { line: number; character: number }): void {
  const epoch = projectEpochs.get(root) ?? 0;
  const previousSelection = referencePrewarmSelections.get(document.uri);
  if (position && previousSelection?.version === document.version && previousSelection.epoch === epoch
    && previousSelection.line === position.line && previousSelection.character === position.character) return;
  cancelReferencePrewarm(document.uri);
  const reusableProofs = Boolean(cacheDirectory && reusableReferenceMode());
  const sourcePrepared = referenceSourceMode()
    && referenceSourceReadyRoots.get(root) === (projectEpochs.get(root) ?? 0);
  const selectedSourceOnly = Boolean(position && referenceSourceMode());
  if ((indexingMode !== 'onDemand' && !sourcePrepared && !selectedSourceOnly) || (!position && !reusableProofs)) return;
  const uri = document.uri; const version = document.version;
  if (position) referencePrewarmSelections.set(uri, { version, epoch, line: position.line, character: position.character });
  let sequence = querySequence;
  const revision = referencePrewarmRevisions.get(uri);
  const timer = setTimeout(() => {
    referencePrewarmTimers.delete(uri);
    void (async (): Promise<void> => {
      if (candidateScanTasks.size || frameworkPrewarmTasks.size || querySequence !== sequence
        || referencePrewarmRevisions.get(uri) !== revision) return;
      const open = documents.get(uri);
      if (!open || open.version !== version || querySequence !== sequence || (projectEpochs.get(root) ?? 0) !== epoch) return;
      const request = activeReferenceRequest;
      if (request?.uri === uri && request.version === version
        && (!position || sameReferenceToken(open, position, request.position))) return;
      const restored = restoredReferenceResults.get(workspace);
      // The open publisher can finish after References restores its proof.
      // Its idle warm-up must not scan that same unchanged query again. This
      // only suppresses background work; requests still validate every input.
      if (!position && restored?.epoch === epoch && restored.generation === indexingGeneration
        && restored.revision === referenceDocumentRevision() && restored.proof.queryHint?.uri === uri
        && restored.proof.loaded.some((source) => source.uri === uri
          && source.hash === referenceSourceHash(open.getText()))) return;
      const selected = position ? await selectedReferenceHint(open, root, workspace, position) : undefined;
      const proofs = selected || !reusableProofs ? [] : await (recentReferenceProofs ??= new ReferenceResultStore(cacheDirectory!).recent());
      const sourceHash = selected ? undefined : referenceSourceHash(open.getText());
      const hint = selected ?? proofs.find((proof) => proof.queryHint?.uri === uri
        && proof.loaded.some((source) => source.uri === uri && source.hash === sourceHash))?.queryHint;
      const cancelled = (): boolean => querySequence !== sequence || documents.get(uri)?.version !== version
        || (projectEpochs.get(root) ?? 0) !== epoch || referencePrewarmRevisions.get(uri) !== revision;
      let sharedRequestId = -1; let sharedRequest = false;
      const scanCancelled = (): boolean => {
        if (querySequence !== sequence) {
          const request = activeReferenceRequest;
          if (!request || request.id !== querySequence) return true;
          if (request.id !== sharedRequestId) {
            sharedRequestId = request.id;
            sharedRequest = Boolean(position && request.uri === uri && request.version === version
              && sameReferenceToken(open, position, request.position));
          }
          if (!sharedRequest) return true;
        }
        return documents.get(uri)?.version !== version || (projectEpochs.get(root) ?? 0) !== epoch
          || referencePrewarmRevisions.get(uri) !== revision;
      };
      if (selected && position && reusableProofs && referenceHasFrameworkProviders()) {
        const offset = open.offsetAt(position);
        const store = new ReferenceResultStore(cacheDirectory!);
        const providerFiles = bundledReferenceProviderFiles();
        const currentSourceHash = referenceSourceHash(open.getText());
        for (const includeDeclaration of [false, true]) {
          const proof = await store.read(referenceQueryKey(uri, offset, includeDeclaration));
          if (!proof?.preProviderEnvironment || proof.containerInputEvidenceComplete !== true
            || proof.routeInputEvidenceComplete !== true || proof.eventProviderUsed !== false
            || !providerFiles || JSON.stringify(proof.providerImplementationFiles) !== JSON.stringify(providerFiles)
            || !proof.loaded.some((source) => source.uri === uri && source.hash === currentSourceHash)) continue;
          const restored = await restoreReferenceResult(root, workspace, uri, offset, includeDeclaration, sequence, cancelled);
          if (restored && !cancelled()) {
            connection.console.info(`[reference-prewarm] persistent proof verified uri=${uri}`);
            return;
          }
        }
      }
      if (selectedSourceOnly && selected && activeIndexing && referenceSourceReadyRoots.get(root) !== epoch && !candidateScanTasks.size) {
        const preparation = referenceSourcePreparations.get(root);
        if (preparation?.epoch === epoch && preparation.total > 0 && preparation.files / preparation.total >= 0.5) {
          // Let the nearly complete source scan serve the selection and click.
          referencePrewarmSelections.delete(uri);
          return;
        }
        // A selected symbol is more useful than an unfinished all-source scan.
        // Cancel that scan before preparing the same conservative query the
        // first References request would run, so the click can share its work.
        sequence = ++querySequence;
        referenceSourceWorkers?.dispose(); referenceSourceWorkers = undefined;
        await activeIndexing?.catch(() => undefined);
      }
      if (!hint || candidateScanTasks.size || cancelled()) return;
      if (referenceSourceReadyRoots.get(root) !== epoch) connection.console.info(`[reference-prewarm] candidate scan starting uri=${uri}`);
      const ready = referenceSourceReadyRoots.get(root) === epoch || await scanNamedCandidates(workspace, root, new Set(hint.names), scanCancelled, 0,
        hint.mode, hint.deferBodies, hint.deferBodies, false);
      if (!ready || cancelled()) return;
      connection.console.info(`[reference-prewarm] ready uri=${uri}`);
      const stale = (): boolean => documents.get(uri)?.version !== version || (projectEpochs.get(root) ?? 0) !== epoch
        || referencePrewarmRevisions.get(uri) !== revision;
      if (referenceHasFrameworkProviders()) {
        const pending = frameworkPrewarmTasks.get(root);
        if (pending?.epoch === epoch) await pending.promise;
        else {
          const warm = { epoch, promise: Promise.resolve() as Promise<void> };
          warm.promise = Promise.all([
            ...(semanticProviders.some((provider) => provider.replacesContainerServices)
              && (!sourcePrepared || completeContainerFactsByRoot.get(root)?.revision !== containerFactsRevision
                || completeContainerFactsByRoot.get(root)?.generation !== indexingGeneration)
              ? [refreshSymfonyContainerFacts(root, indexingGeneration, workspace, () => !stale())] : []),
            ...(routeProviders.length ? [availableSymfonyRoutes(root, stale)] : []),
          ]).then(() => { if (!stale()) connection.console.info(`[reference-prewarm] framework ready uri=${uri}`); })
            .catch((error: unknown) => connection.console.warn(outputMessage(clientDiagnosticLanguage, 'frameworkPrewarmFailed', String(error))))
            .finally(() => { if (frameworkPrewarmTasks.get(root) === warm) frameworkPrewarmTasks.delete(root); });
          frameworkPrewarmTasks.set(root, warm);
          await warm.promise;
        }
      }
      if (!selected || !position || cancelled()) return;
      const current = documents.get(uri); if (!current) return;
      const selectedOffset = current.offsetAt(position);
      const selectedMethod = workspace.referenceMemberAt(uri, selectedOffset)?.kind === 'method';
      if (selectedMethod) {
        const scanKey = `${root}:symbol:declarations:${experimentalReferenceClosure ? 'exact:' : ''}${hint.names.join(',')}`;
        if (referenceSourceReadyRoots.get(root) === epoch) {
          if (!await hydratePreparedReferenceReceivers(workspace, root, new Set(hint.names), cancelled)) return;
        } else if (!await hydrateLoadedReferenceReceiverClosure(workspace, root, new Set(hint.names),
          candidateReceiverMethods.get(scanKey) ?? [], cancelled)) return;
      }
      if (cancelled()) return;
      const prewarmStarted = Date.now();
      const count = selectedMethod ? workspace.prewarmMethodReferences(uri, selectedOffset)
        : workspace.references(uri, selectedOffset, false).length;
      if (!cancelled()) connection.console.info(`[reference-prewarm] semantic count=${count} elapsedMs=${Date.now() - prewarmStarted} uri=${uri}`);
    })().catch((error: unknown) => connection.console.warn(outputMessage(clientDiagnosticLanguage, 'referencePrewarmFailed', String(error))));
  }, position ? 0 : 1_500);
  referencePrewarmTimers.set(uri, timer);
}

connection.onNotification('phpCompanion/prewarmReferenceAt', async (params: {
  uri?: unknown; version?: unknown; position?: { line?: unknown; character?: unknown } } | undefined) => {
  if (shuttingDown) return;
  if (typeof params?.uri !== 'string' || !Number.isSafeInteger(params.version)
    || !Number.isSafeInteger(params.position?.line) || !Number.isSafeInteger(params.position?.character)
    || (params.position?.line as number) < 0 || (params.position?.character as number) < 0) return;
  const position = { line: params.position!.line as number, character: params.position!.character as number };
  pendingReferenceSelections.set(params.uri, { version: params.version as number, position });
  const document = documents.get(params.uri);
  if (!document) return;
  const root = rootForUri(params.uri);
  if (!document || document.languageId !== 'php' || !root || document.version !== params.version) return;
  // JSON-RPC does not await notifications. A folder restart can stop this
  // server while semantic setup is pending, so handle that cancellation here.
  try {
    if (testPauseNextQueries.has('prewarmReferenceAt')) await pauseTestQuery('prewarmReferenceAt');
    const workspace = await semanticForUri(params.uri);
    if (shuttingDown || documents.get(params.uri)?.version !== params.version) return;
    // The text document can arrive before its semantic update finishes. Keep
    // the selection pending and let didOpen/didChange schedule it after update.
    if (workspace.source(params.uri) !== document.getText()) return;
    scheduleReferencePrewarm(document, root, workspace, position);
  } catch (error) {
    if (shuttingDown && error instanceof ResponseError && error.code === LSPErrorCodes.RequestCancelled) {
      if (testMode) connection.console.info(`[test-reference-selection-cancelled] uri=${params.uri}`);
      return;
    }
    connection.console.warn(outputMessage(clientDiagnosticLanguage, 'referencePrewarmFailed', String(error)));
  }
});

async function scanSymfonyPhpServiceReferences(root: string, serviceId: string, cancelled: () => boolean, retries = 2): Promise<Array<{ uri: string; source: string; start: number; end: number }> | undefined> {
  if (indexingMode === 'off') return undefined;
  const key = `${root}:${serviceId}`; const epoch = projectEpochs.get(root) ?? 0;
  const cached = symfonyAutowireReferenceQueries.get(key);
  if (cached?.epoch === epoch) return cached.references;
  const references: Array<{ uri: string; source: string; start: number; end: number }> = [];
  const candidates = new Map<string, string>();
  const candidateNames = new Set(['autowire', 'get']);
  const workspace = await semanticForRoot(root);
  await hydrateCanonicalTypes(workspace, root, [
    'Psr\\Container\\ContainerInterface',
    'Symfony\\Component\\DependencyInjection\\ContainerInterface',
  ]);
  const progress = supportsWorkDoneProgress ? await connection.window.createWorkDoneProgress() : undefined;
  progress?.begin(progressMessage(clientDiagnosticLanguage, 'findServiceReferences'), 0,
    progressMessage(clientDiagnosticLanguage, 'scanServiceUsages'), true);
  try {
    const scan = await indexComposerSources(root, {
      project: await composerProjectForRoot(root), includeDependencies: false, limits: indexLimits, readConcurrency: 32,
      shouldContinue: (): boolean => !cancelled() && progress?.token.isCancellationRequested !== true,
      uriForPath: (file) => indexedUriForPath(root, file),
      onProgress: (state): void => { if (state.files % 100 === 0) progress?.report(Math.round(state.files / Math.max(1, state.total) * 100),
        progressMessage(clientDiagnosticLanguage, 'fileCount', String(state.files), String(state.total))); },
      onSource: ({ uri, source }) => {
        const effective = documents.get(uri)?.getText() ?? source;
        const summary = createSourceCandidateSummary(source);
        const effectiveSummary = effective === source ? summary : createSourceCandidateSummary(effective);
        if (effective.includes(serviceId)
          && sourceCandidateSummaryDecision(effectiveSummary, candidateNames, 'symbol') === 'source') {
          workspace.update(uri, effective, Boolean(documents.get(uri))); candidates.set(uri, effective);
        }
        return summary;
      },
      cache: cacheDirectory ? {
        directory: cacheDirectory, key: 'source-candidates', version: 'source-candidates-v2',
        restore: (payload): boolean | 'source' => {
          const decision = sourceCandidateSummaryDecision(payload, candidateNames, 'symbol');
          return decision === 'skip' ? true : decision === 'source' ? 'source' : false;
        },
      } : undefined,
    });
    if (progress?.token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'serviceReferencesCancelled'));
    if (!scan.projectComplete || cancelled()) return undefined;
    for (const document of documents.all().filter((item) => item.languageId === 'php' && rootForUri(item.uri) === root)) {
      const source = document.getText();
      if (source.includes(serviceId)) { workspace.update(document.uri, source, true); candidates.set(document.uri, source); }
    }
    for (const [uri, source] of candidates) {
      for (const reference of symfonyAutowireServiceIdReferences(source)) if (reference.value === serviceId) {
        references.push({ uri, source, start: reference.start, end: reference.end });
      }
      for (let offset = source.indexOf(serviceId); offset >= 0; offset = source.indexOf(serviceId, offset + Math.max(1, serviceId.length))) {
        const reference = workspace.literalMethodArgumentAt(uri, offset, SYMFONY_CONTAINER_GET_METHODS);
        if (reference?.value === serviceId) references.push({ uri, source, start: reference.start, end: reference.end });
      }
    }
    if ((projectEpochs.get(root) ?? 0) !== epoch) {
      await applyPendingFiles();
      return retries > 0 ? scanSymfonyPhpServiceReferences(root, serviceId, cancelled, retries - 1) : undefined;
    }
    const unique = [...new Map(references.map((reference) => [`${reference.uri}:${reference.start}:${reference.end}`, reference])).values()]
      .sort((left, right) => left.uri.localeCompare(right.uri) || left.start - right.start);
    symfonyAutowireReferenceQueries.set(key, { epoch, references: unique });
    return unique;
  } finally { progress?.done(); }
}

const CONTROLLER_CONTEXT_CANDIDATE_NAMES = new Set(['render', 'template']);

async function ensureOnDemandControllerContexts(root: string, cancelled: () => boolean, retries = 2): Promise<boolean> {
  if (cancelled()) return false;
  const epoch = projectEpochs.get(root) ?? 0;
  let task = controllerContextScanTasks.get(root);
  if (!task || task.epoch !== epoch || task.generation !== indexingGeneration
    || [...task.waiters].every((isCancelled) => isCancelled())) {
    const waiters = new Set<() => boolean>([cancelled]);
    task = { epoch, generation: indexingGeneration, waiters, promise: Promise.resolve(false) };
    const running = task;
    task.promise = performOnDemandControllerContextScan(root, () => [...waiters].every((isCancelled) => isCancelled()))
      .finally(() => { if (controllerContextScanTasks.get(root) === running) controllerContextScanTasks.delete(root); });
    controllerContextScanTasks.set(root, task);
  } else task.waiters.add(cancelled);
  try {
    const ready = await new Promise<boolean>((done, fail) => {
      const timer = setInterval(() => { if (cancelled()) { clearInterval(timer); done(false); } }, 50);
      void task!.promise.then((value) => { clearInterval(timer); done(value); }, (error) => { clearInterval(timer); fail(error); });
    });
    if (!ready && !cancelled() && retries > 0
      && ((projectEpochs.get(root) ?? 0) !== epoch || task.generation !== indexingGeneration)) {
      return ensureOnDemandControllerContexts(root, cancelled, retries - 1);
    }
    return ready && !cancelled();
  } finally { task.waiters.delete(cancelled); }
}

async function performOnDemandControllerContextScan(root: string, cancelled: () => boolean): Promise<boolean> {
  const providers = semanticProviders.filter((provider) => provider.replacesControllerContexts);
  if (providers.length !== 1) { interopContextsByRoot.delete(root); return providers.length === 0; }
  const epoch = projectEpochs.get(root) ?? 0;
  if (controllerContextScanEpochs.get(root) === epoch) return true;
  const workspace = await semanticForRoot(root);
  const scopes = new Map<string, { uri: string; source: string; snapshotVersion: string }>();
  const progress = supportsWorkDoneProgress ? await connection.window.createWorkDoneProgress() : undefined;
  progress?.begin(progressMessage(clientDiagnosticLanguage, 'findControllerContexts'), 0,
    progressMessage(clientDiagnosticLanguage, 'scanControllerContexts'), true);
  try {
    const scan = await indexComposerSources(root, {
      project: await composerProjectForRoot(root), includeDependencies: false, limits: indexLimits, readConcurrency: 32,
      shouldContinue: (): boolean => !cancelled() && progress?.token.isCancellationRequested !== true,
      uriForPath: (file) => indexedUriForPath(root, file),
      onProgress: (state): void => { if (state.files % 100 === 0) progress?.report(Math.round(state.files / Math.max(1, state.total) * 100),
        progressMessage(clientDiagnosticLanguage, 'fileCount', String(state.files), String(state.total))); },
      onSource: ({ uri, source }) => {
        const summary = createSourceCandidateSummary(source);
        const open = documents.get(uri); const effective = open?.getText() ?? source;
        const effectiveSummary = open ? createSourceCandidateSummary(effective) : summary;
        if (sourceCandidateSummaryDecision(effectiveSummary, CONTROLLER_CONTEXT_CANDIDATE_NAMES, 'symbol') === 'source') {
          workspace.update(uri, effective, Boolean(open));
          scopes.set(uri, { uri, source: effective, snapshotVersion: String(open?.version ?? indexingGeneration) });
        }
        return summary;
      },
      cache: cacheDirectory ? {
        directory: cacheDirectory, key: 'source-candidates', version: 'source-candidates-v2',
        restore: (payload): boolean | 'source' => {
          const decision = sourceCandidateSummaryDecision(payload, CONTROLLER_CONTEXT_CANDIDATE_NAMES, 'symbol');
          return decision === 'skip' ? true : decision === 'source' ? 'source' : false;
        },
      } : undefined,
    });
    if (progress?.token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'controllerContextCancelled'));
    if (!scan.projectComplete || cancelled()) return false;
    for (const document of documents.all().filter((item) => item.languageId === 'php' && rootForUri(item.uri) === root)) {
      const source = document.getText();
      if (sourceCandidateSummaryDecision(createSourceCandidateSummary(source), CONTROLLER_CONTEXT_CANDIDATE_NAMES, 'symbol') === 'source') {
        workspace.update(document.uri, source, true);
        scopes.set(document.uri, { uri: document.uri, source, snapshotVersion: String(document.version) });
      } else scopes.delete(document.uri);
    }
    if ((projectEpochs.get(root) ?? 0) !== epoch) {
      await applyPendingFiles();
      return false;
    }
    const candidates = [...scopes.values()].sort((left, right) => left.uri.localeCompare(right.uri));
    if (candidates.length && !await runControllerContextProvider(root, indexingGeneration, workspace, () => !cancelled(), candidates)) return false;
    if (cancelled() || (projectEpochs.get(root) ?? 0) !== epoch) return false;
    const candidateUris = new Set(candidates.map((candidate) => candidate.uri));
    const current = interopContextsByRoot.get(root);
    for (const uri of current?.keys() ?? []) if (!candidateUris.has(uri)) current!.delete(uri);
    if (!candidates.length || current?.size === 0) interopContextsByRoot.delete(root);
    controllerContextScanEpochs.set(root, epoch);
    connection.console.info(`[controller-context-candidates] files=${scan.files} cached=${scan.cached} parsed=${candidates.length}`);
    return true;
  } finally { progress?.done(); }
}

function hasNewerOpenTypeSource(workspace: SemanticWorkspace, fqcn: string): boolean {
  const indexed = workspace.typeByFqcn(fqcn);
  if (!indexed) return false;
  const opened = documents.get(indexed.uri);
  return Boolean(opened && workspace.source(indexed.uri) !== opened.getText());
}

type TypeSourceSnapshot = { source: string; revision: number; fromBuffer: boolean };

async function readTypeSourceSnapshot(path: string, uri: string): Promise<TypeSourceSnapshot | undefined> {
  // This per-document revision survives close and advances on open/change/close.
  // Looking only for a currently open buffer misses an entire buffer lifecycle
  // while readFile still holds bytes from before a disk replacement.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const revision = referencePrewarmRevisions.get(uri) ?? 0;
    const opened = documents.get(uri);
    if (opened) return { source: opened.getText(), revision, fromBuffer: true };
    if (attempt > 0) {
      const information = await stat(path);
      if (!information.isFile() || information.size > indexLimits.maxFileSizeBytes) return undefined;
    }
    const source = await readFile(path, 'utf8');
    if (documents.get(uri) || (referencePrewarmRevisions.get(uri) ?? 0) === revision)
      return { source, revision, fromBuffer: false };
  }
  return undefined;
}

function selectTypeSourceSnapshot(uri: string, snapshot: TypeSourceSnapshot | undefined):
  { source: string; opened: TextDocument | undefined } | undefined {
  // Select again synchronously after the caller's await, before parsing/updating.
  const opened = documents.get(uri);
  if (opened) return { source: opened.getText(), opened };
  if (!snapshot || snapshot.fromBuffer || (referencePrewarmRevisions.get(uri) ?? 0) !== snapshot.revision) return undefined;
  return { source: snapshot.source, opened: undefined };
}

async function hydrateCanonicalTypes(workspace: SemanticWorkspace, root: string, typeNames: readonly string[], declarationsOnly = false,
  completeCandidateLimit = 16): Promise<boolean> {
  let evidence = referenceDependencyEvidence.get(workspace);
  if (!evidence) { evidence = new ReferenceDependencyEvidence(); referenceDependencyEvidence.set(workspace, evidence); }
  const project = await composerProjectForRoot(root);
  if (!projectMappingsByRoot.has(root)) projectMappingsByRoot.set(root, project ? allPsr4Mappings(project) : []);
  const psr0Mappings = project ? [...project.psr0, ...project.dependencies.flatMap((dependency) => dependency.psr0)] : [];
  const names = [...new Set(typeNames.map((fqcn) => fqcn.replace(/^\\/, ''))
    .filter((fqcn) => {
      if (!fqcn) return false;
      // A didOpen/didChange notification can precede its asynchronous semantic update.
      // Hydrate from the current buffer even when the old declaration is already indexed.
      return !workspace.typeByFqcn(fqcn) || hasNewerOpenTypeSource(workspace, fqcn);
    }))];
  const candidates = [...new Set(names.flatMap((fqcn) => [
    ...resolvePsr4Class(fqcn, projectMappingsByRoot.get(root) ?? []), ...resolvePsr0Class(fqcn, psr0Mappings),
  ]))];
  if (candidates.length > completeCandidateLimit) {
    evidence.reject();
    if (completeCandidateLimit > 16) throw new ResponseError(LSPErrorCodes.RequestFailed,
      protocolMessage(clientDiagnosticLanguage, 'typeHydrationBound'));
  }
  let loaded = false;
  for (const path of candidates.slice(0, completeCandidateLimit)) {
    try {
      const information = await stat(path);
      if (!information.isFile() || information.size > indexLimits.maxFileSizeBytes) { evidence.reject(); continue; }
      const targetUri = indexedUriForPath(root, path);
      const snapshot = await readTypeSourceSnapshot(path, targetUri);
      const current = selectTypeSourceSnapshot(targetUri, snapshot);
      if (!current) { evidence.reject(); continue; }
      const { source, opened } = current;
      if (declarationsOnly && !opened) workspace.updateDeclarations(targetUri, source);
      else workspace.update(targetUri, source, Boolean(opened));
      if (!declarationsOnly && workspace.typeByFqcn('Doctrine\\ORM\\EntityRepository')?.uri === targetUri)
        await refreshDoctrineDocument(root, targetUri, source, workspace);
      evidence.source(path, targetUri, source);
      indexedUrisByRoot.get(root)?.add(targetUri);
      loaded = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') evidence.missing(path);
      else evidence.reject();
      /* Missing or unreadable PSR-4 candidates remain unresolved. */
    }
  }
  return loaded;
}

function refreshStaleOpenTypeSourceAt(workspace: SemanticWorkspace, uri: string, offset: number,
  additionalTypeNames: readonly string[] = []): void {
  const typeNames = new Set([
    workspace.resolvedTypeNameAt(uri, offset),
    ...workspace.memberOwnerTypeNamesAt(uri, offset),
    ...additionalTypeNames,
  ]);
  // The indexed declaration already identifies the file. Refresh its live buffer
  // directly, including Composer classmap files without a PSR lookup path.
  const refreshedUris = new Set<string>();
  const refresh = (targetUri: string): void => {
    if (refreshedUris.has(targetUri)) return;
    refreshedUris.add(targetUri);
    const opened = documents.get(targetUri);
    if (opened && workspace.source(targetUri) !== opened.getText()) workspace.update(targetUri, opened.getText(), true);
  };
  for (const typeName of typeNames) {
    if (!typeName) continue;
    const indexed = workspace.typeByFqcn(typeName);
    if (!indexed) continue;
    refresh(indexed.uri);
    // An inherited member can come from a newer open parent or Trait buffer.
    // Reuse the bounded, known declaration hierarchy; this performs no file reads.
    for (const targetUri of workspace.declarationHierarchySourceUris(typeName) ?? []) refresh(targetUri);
  }
}

async function hydrateMemberOwnerChain(workspace: SemanticWorkspace, root: string, ownerNames: () => readonly string[],
  ready: () => boolean, cancelled: () => boolean): Promise<void> {
  let frontier = [...ownerNames()]; const visited = new Set<string>();
  for (let depth = 0; depth < 8 && frontier.length && !ready() && !cancelled(); depth += 1) {
    const candidates = frontier.filter((fqcn) => !visited.has(fqcn.toLowerCase()));
    if (!candidates.length) break;
    candidates.forEach((fqcn) => visited.add(fqcn.toLowerCase()));
    await hydrateCanonicalTypes(workspace, root, candidates);
    frontier = [...ownerNames(), ...candidates.flatMap((fqcn) => workspace.directDeclarationDependencies(fqcn))];
  }
}

async function hydrateReferenceReceivers(workspace: SemanticWorkspace, root: string, methods: readonly AssignedReceiverMethod[],
  names: ReadonlySet<string>, cancelled: () => boolean): Promise<void> {
  if (!methods.length) return;
  const hydrate = async (names: readonly string[]): Promise<void> => {
    const unique = [...new Set(names)];
    for (let start = 0; start < unique.length; start += 16) {
      if (cancelled()) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
      await hydrateCanonicalTypes(workspace, root, unique.slice(start, start + 16), true, 64);
    }
  };
  await hydrate(methods.map((item) => item.owner));
  let frontier = [...new Set(methods.map((item) => item.owner))];
  const visited = new Set<string>();
  for (let depth = 0; depth < 16 && frontier.length; depth += 1) {
    const parents = [...new Set(frontier.flatMap((name) => workspace.directDeclarationDependencies(name)))]
      .filter((name) => !visited.has(name.toLowerCase()));
    for (const name of parents) visited.add(name.toLowerCase());
    await hydrate(parents);
    frontier = parents.filter((name) => workspace.typeByFqcn(name));
  }
  // Keep every owner spelling for case-sensitive PSR lookup above. Once the
  // hierarchy is hydrated, native return lookup depends only on PHP's
  // case-insensitive owner/method identity, not on the individual call site.
  const uniqueMethods = new Map<string, AssignedReceiverMethod>();
  for (const item of methods) {
    const key = `${item.owner.toLowerCase()}::${item.method.toLowerCase()}`;
    if (!uniqueMethods.has(key)) uniqueMethods.set(key, item);
  }
  const returnedTypes = [...uniqueMethods.values()]
    .flatMap((item) => workspace.nativeMethodReturnTypeName(item.owner, item.method) ?? []);
  await hydrate(returnedTypes);
  for (const name of new Set(returnedTypes)) {
    if (cancelled()) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
    const uri = workspace.typeByFqcn(name)?.uri;
    if (!uri || workspace.implementationState(uri) !== 'deferred') continue;
    const source = workspace.source(uri);
    if (source && sourceCandidateSummaryDecision(createSourceCandidateSummary(source), names, 'symbol') !== 'skip') {
      // A declaration-only return type can itself contain target calls. Load
      // its implementation before the reference candidate set is finalized.
      workspace.update(uri, source);
    }
  }
}

async function hydrateLoadedReferenceReceiverClosure(workspace: SemanticWorkspace, root: string,
  names: ReadonlySet<string>, initial: readonly AssignedReceiverMethod[], cancelled: () => boolean): Promise<boolean> {
  const seen = new Set<string>();
  for (let pass = 0; pass < 16; pass += 1) {
    if (cancelled()) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
    const next = [...(pass === 0 ? initial : []), ...loadedReferenceReceiverMethods(workspace, root, names)]
      .filter((item) => {
        const key = `${item.owner.toLowerCase()}::${item.method.toLowerCase()}`;
        if (seen.has(key)) return false;
        seen.add(key); return true;
      });
    if (!next.length) return true;
    await hydrateReferenceReceivers(workspace, root, next, names, cancelled);
  }
  return false;
}

function loadedReferenceReceiverMethods(workspace: SemanticWorkspace, root: string, names: ReadonlySet<string>): AssignedReceiverMethod[] {
  const methods: AssignedReceiverMethod[] = [];
  for (const uri of workspace.documentUris()) {
    if (rootForUri(uri) !== root) continue;
    const source = workspace.source(uri);
    if (source && [...names].some((name) => source.toLowerCase().includes(name))) {
      methods.push(...(workspace.implementationState(uri) === 'loaded'
        ? workspace.assignedReceiverMethods(uri, names) : workspace.lexicalPropertyReceiverMethods(uri, names)));
    }
  }
  return methods;
}

async function hydratePreparedReferenceReceivers(workspace: SemanticWorkspace, root: string, names: ReadonlySet<string>,
  cancelled: () => boolean): Promise<boolean> {
  const patterns = [...names].map((name) => new RegExp(
    `(?<![\\p{L}\\p{N}_])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'iu'));
  const visited = new Set<string>();
  for (let pass = 0; pass < 16; pass += 1) {
    if (cancelled()) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
    const next = workspace.documentUris().filter((uri) => !visited.has(uri));
    if (!next.length) return true;
    const methods = next.filter((uri) => {
      const source = workspace.source(uri);
      return source === undefined || patterns.some((pattern) => pattern.test(source));
    }).flatMap((uri) => workspace.assignedReceiverMethods(uri, names));
    await hydrateReferenceReceivers(workspace, root, methods, names, cancelled);
    for (const uri of next) visited.add(uri);
  }
  connection.console.warn(outputMessage(clientDiagnosticLanguage, 'receiverClosureLimit', root));
  return false;
}

connection.onInitialize(async (params: InitializeParams): Promise<InitializeResult> => {
  clientDiagnosticLanguage = diagnosticLanguage(params.locale);
  const initialization = params.initializationOptions as { cliDiagnostics?: boolean; trustedWorkspace?: boolean; phpVersion?: unknown; phpVersions?: unknown; indexingMode?: unknown; referenceMemoryBudgetMiB?: unknown; cacheDirectory?: unknown; indexLimits?: unknown; disabledDiagnosticCodes?: unknown; diagnosticSeverity?: unknown; workspaceIndexExclusions?: unknown; semanticProviders?: unknown; bundledSemanticProviders?: unknown; routeProviders?: unknown; bundledRouteProviders?: unknown; symfonyRouteProviders?: unknown; phpExtensionAvailability?: unknown; frameworkDocumentSnapshots?: unknown; testMode?: unknown; testPortableTypeSearch?: unknown; testPauseNextQueries?: unknown; experimentalReferenceClosure?: unknown; experimentalReferenceSourceOnly?: unknown; experimentalRipgrepCandidates?: unknown; testDisablePersistentReferences?: unknown; manualRenameProvider?: unknown; versionedDiagnostics?: unknown } | undefined;
  cliDiagnostics = initialization?.cliDiagnostics === true;
  cliDiagnosticIndex = undefined;
  trustedWorkspace = initialization?.trustedWorkspace === true;
  if (initialization?.indexingMode === 'off' || initialization?.indexingMode === 'onDemand' || initialization?.indexingMode === 'progressive' || initialization?.indexingMode === 'experimental') indexingMode = initialization.indexingMode;
  versionedDiagnostics = initialization?.versionedDiagnostics === true;
  if (Number.isSafeInteger(initialization?.referenceMemoryBudgetMiB) && Number(initialization?.referenceMemoryBudgetMiB) >= 768
    && Number(initialization?.referenceMemoryBudgetMiB) <= 4096) referenceMemoryBudgetMiB = Number(initialization?.referenceMemoryBudgetMiB);
  if (typeof initialization?.cacheDirectory === 'string' && initialization.cacheDirectory !== '') cacheDirectory = initialization.cacheDirectory;
  const requestedLimits = initialization?.indexLimits as Partial<ProjectIndexLimits> | undefined;
  if (requestedLimits && Number.isSafeInteger(requestedLimits.maxFiles) && Number(requestedLimits.maxFiles) > 0
    && Number.isSafeInteger(requestedLimits.maxFileSizeBytes) && Number(requestedLimits.maxFileSizeBytes) > 0
    && Number.isSafeInteger(requestedLimits.maxTotalBytes) && Number(requestedLimits.maxTotalBytes) > 0) {
    indexLimits = requestedLimits as ProjectIndexLimits;
  }
  setDisabledDiagnosticCodes(initialization?.disabledDiagnosticCodes);
  setDiagnosticSeverityOverrides(initialization?.diagnosticSeverity);
  setConfiguredSemanticProviders(initialization?.semanticProviders);
  setBundledSemanticProviders(initialization?.bundledSemanticProviders);
  setConfiguredRouteProviders(initialization?.routeProviders);
  setBundledRouteProviders(initialization?.bundledRouteProviders);
  setSymfonyRouteProviders(initialization?.symfonyRouteProviders);
  testMode = initialization?.testMode === true;
  testPortableTypeSearch = testMode && initialization?.testPortableTypeSearch === true;
  testPauseNextQueries.clear();
  if (testMode && Array.isArray(initialization?.testPauseNextQueries)) {
    for (const method of initialization.testPauseNextQueries) {
      if (typeof method === 'string' && ['completion', 'typeCompletionCandidates', 'hover', 'hoverValueSources', 'signatureHelp', 'definition', 'refactorExtract', 'indexDependencySource', 'indexProjectSource', 'indexSourceFinalization', 'constructorDiagnostics'].includes(method)) testPauseNextQueries.add(method);
    }
  }
  experimentalReferenceClosure = testMode && initialization?.experimentalReferenceClosure === true;
  experimentalReferenceSourceOnly = indexingMode === 'experimental' && initialization?.experimentalReferenceSourceOnly === true;
  referenceRipgrepMode = initialization?.experimentalRipgrepCandidates === false ? 'off'
    : testMode && initialization?.experimentalRipgrepCandidates === 'portable' ? 'portable'
    : testMode && initialization?.experimentalRipgrepCandidates === true ? 'path'
      : process.platform === 'linux' ? 'system' : 'path';
  testDisablePersistentReferences = testMode && initialization?.testDisablePersistentReferences === true;
  supportsWorkDoneProgress = params.capabilities.window?.workDoneProgress === true;
  const uris = params.workspaceFolders?.map((folder) => folder.uri) ?? (params.rootUri ? [params.rootUri] : []);
  workspaceFolderLocations = (await Promise.all(uris.map(async (uri) => {
    const path = pathForUri(uri);
    return path ? { uri, path, physicalPath: await realpath(path).catch(() => undefined) } : undefined;
  }))).filter((location): location is { uri: string; path: string; physicalPath: string | undefined } => location !== undefined);
  workspaceFolderRoots = workspaceFolderLocations.map((location) => location.path);
  setWorkspaceIndexExclusions(initialization?.workspaceIndexExclusions);
  workspaceRoots = [...workspaceFolderRoots];
  composerRootChecks.clear();
  detachedComposerSources.clear();
  detachedComposerChecks.clear();
  setTargetPhpVersions(initialization?.phpVersions, initialization?.phpVersion);
  // The CLI resolves Composer owners for its input files even when it skips indexing.
  if (cliDiagnostics && indexingMode === 'off') workspaceRoots = [...new Set([...workspaceRoots, ...targetPhpVersionsByRoot.keys()])];
  setConfiguredExtensionAvailability(initialization?.phpExtensionAvailability);
  setFrameworkDocumentSnapshots(initialization?.frameworkDocumentSnapshots ?? { complete: true, documents: [] });
  // Build only the in-memory PHP builtins before accepting editor requests;
  // project sources remain on demand and do not start a reload-time index.
  await Promise.all(workspaceFolderRoots.map((root) => semanticForRoot(root)));
  return ({
  capabilities: {
    positionEncoding: 'utf-16',
    textDocumentSync: TextDocumentSyncKind.Incremental,
    documentSymbolProvider: true,
    workspaceSymbolProvider: true,
    completionProvider: { triggerCharacters: ['>', ':', '(', ',', '$'], resolveProvider: true },
    hoverProvider: true,
    definitionProvider: true,
    documentLinkProvider: { resolveProvider: false },
    selectionRangeProvider: true,
    typeDefinitionProvider: true,
    implementationProvider: true,
    typeHierarchyProvider: true,
    callHierarchyProvider: true,
    codeLensProvider: { resolveProvider: false },
    semanticTokensProvider: { legend: { tokenTypes: [...PHP_SEMANTIC_TOKEN_TYPES], tokenModifiers: [...PHP_SEMANTIC_TOKEN_MODIFIERS] }, full: true },
    inlayHintProvider: true,
    referencesProvider: true,
    ...(initialization?.manualRenameProvider === true ? {} : { renameProvider: { prepareProvider: true } }),
    signatureHelpProvider: { triggerCharacters: ['(', ','] },
    codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix, CodeActionKind.RefactorExtract, CodeActionKind.RefactorInline, CodeActionKind.RefactorRewrite, CodeActionKind.SourceOrganizeImports] },
  },
  serverInfo: { name: 'SoPHP Language Server', version: '0.1.0-alpha.1' },
  });
});

connection.onRequest('phpCompanion/diagnoseFile', async (params: { uri: string; compareCalls?: boolean }, token: CancellationToken) => {
  if (!cliDiagnostics) throw new ResponseError(LSPErrorCodes.RequestFailed, 'CLI diagnostics mode was not initialized.');
  const document = documents.get(params?.uri);
  if (!document || document.languageId !== 'php') throw new ResponseError(LSPErrorCodes.RequestFailed, 'Open a PHP document before diagnosing it.');
  if (indexingMode !== 'off') {
    cliDiagnosticIndex ??= startIndexWorkspace('cli-diagnostics');
    if (!await waitForQueryDependency(cliDiagnosticIndex, token)) throw new ResponseError(LSPErrorCodes.RequestCancelled, 'Diagnostics cancelled.');
  }
  if (!await waitForOpenSourcePublications(token)) throw new ResponseError(LSPErrorCodes.RequestCancelled, 'Diagnostics cancelled.');
  let diagnostics: Diagnostic[] | undefined;
  await publishDocumentDiagnostics(document, 0, false, result => { diagnostics = result; });
  if (diagnostics === undefined || token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, 'Diagnostics cancelled.');
  const root = rootForUri(document.uri);
  const calls = params.compareCalls ? (await semanticForUri(document.uri)).resolvedFunctionCalls(document.uri) : undefined;
  return { phpVersion: phpVersionForUri(document.uri), indexComplete: !!root && completeRoots.has(root), diagnostics, calls };
});

connection.onInitialized(() => {
  if (cliDiagnostics) return;
  if (indexingMode === 'experimental' || indexingMode === 'progressive') void startIndexWorkspace().catch((error) => connection.console.error(outputMessage(clientDiagnosticLanguage, 'projectIndexFailed', error instanceof Error ? error.message : String(error))));
  if (indexingMode === 'onDemand') void (async (): Promise<void> => {
    // Prepare builtins ahead of the first editor query without starting a project scan.
    // Bound startup work for multi-root workspaces; remaining roots stay lazy.
    for (const root of workspaceRoots.slice(0, 2)) {
      await semanticForRoot(root);
      if (testPauseNextQueries.has('startupWarmup')) await pauseTestQuery('startupWarmup');
      await yieldToEventLoop();
    }
  })().catch((error) => {
    if (shuttingDown && error instanceof ResponseError && error.code === LSPErrorCodes.RequestCancelled) {
      if (testMode) connection.console.info('[test-startup-warmup-cancelled]');
      return;
    }
    connection.console.warn(outputMessage(clientDiagnosticLanguage, 'semanticWarmupFailed', error instanceof Error ? error.message : String(error)));
  }).finally(() => { if (testMode) connection.console.info('[test-startup-warmup-finished]'); });
  void connection.client.register(DidChangeWatchedFilesNotification.type, { watchers: [
    { globPattern: '**/*.php' }, { globPattern: '**/.phpstorm.meta.php/**/*.php' }, { globPattern: '**/*.{yaml,yml}' },
    { globPattern: '**/composer.json' }, { globPattern: '**/composer.lock' },
    { globPattern: '**/config/**/*.xml' }, { globPattern: '**/var/cache/dev/*DebugContainer.xml' },
  ] }).catch((error) => connection.console.warn(outputMessage(clientDiagnosticLanguage, 'watcherRegistrationFailed', error instanceof Error ? error.message : String(error))));
});

connection.onRequest('phpCompanion/testCrash', (): boolean => {
  if (!testMode) return false;
  setTimeout(() => process.exit(70), 10);
  return true;
});

connection.onRequest('phpCompanion/testPauseNextQuery', (params: { method?: unknown }): boolean => {
  if (!testMode || typeof params?.method !== 'string'
    || !['addImport', 'planTypeImports', 'organizeImports', 'refactorExtract', 'rename', 'symfonyRename', 'hover', 'hoverValueSources', 'typeCompletionCandidates', 'importDiskRefresh', 'indexDependencySource', 'copyVerifiedSource', 'generationDiskRefresh', 'safeMoveDiskRefresh', 'moveMemberDiskRefresh', 'moveMemberValidationResult', 'constructorDiagnostics', 'openSourcePublication', 'prewarmReferenceAt', 'interopDocument', 'startupWarmup', 'declarationFacts', 'indexSourceScan', 'indexSourceFinalization', 'candidateScanStart', 'candidateScanResult'].includes(params.method)) return false;
  testPauseNextQueries.add(params.method);
  return true;
});

connection.onRequest('phpCompanion/testQueryState', (params: { method?: unknown; uri?: unknown }): { paused: boolean; version: number | null; epoch?: number } | null => {
  if (!testMode || typeof params?.method !== 'string' || typeof params.uri !== 'string') return null;
  return { paused: testPausedQueries.has(params.method), version: documents.get(params.uri)?.version ?? null,
    ...(['indexProjectSource', 'safeMoveDiskRefresh'].includes(params.method) ? { epoch: projectEpochs.get(rootForUri(params.uri) ?? '') ?? 0 } : {}) };
});

connection.onRequest('phpCompanion/testSemanticLifecycle', () => testMode ? ({
  shuttingDown, parserCreated: parserPromise !== undefined, workspaceCount: semanticWorkspaces.size,
  pendingBuiltinRoots: builtinRefreshesByRoot.size,
}) : null);

connection.onRequest('phpCompanion/testReleaseQuery', (params: { method?: unknown }): boolean => {
  if (!testMode || typeof params?.method !== 'string') return false;
  const release = testPausedQueries.get(params.method);
  if (!release) return false;
  testPausedQueries.delete(params.method);
  release();
  return true;
});

connection.onRequest('phpCompanion/testCopyImportEvidence', () => testMode ? testCopyImportEvidence : null);

connection.onRequest('phpCompanion/testQueryTimings', (params: { reset?: unknown } | undefined): Record<string, number[]> => {
  if (!testMode) return {};
  const result = Object.fromEntries([...testQueryDurations].map(([method, samples]) => [method, [...samples]]));
  if (params?.reset === true) testQueryDurations.clear();
  return result;
});

connection.onRequest('phpCompanion/testFrameworkSnapshotHashes', (): Record<string, string> => {
  if (!testMode) return {};
  return Object.fromEntries([...frameworkDocumentSnapshots].map(([uri, document]) =>
    [uri, createHash('sha256').update(document.source).digest('hex')]));
});

connection.onRequest('phpCompanion/testOnDemandClosedDocuments', (params: { uri?: unknown } | undefined): string[] => {
  if (!testMode || typeof params?.uri !== 'string') return [];
  const root = rootForUri(params.uri);
  return root ? [...(retainedClosedDocumentsByRoot.get(root)?.keys() ?? [])] : [];
});

connection.onRequest('phpCompanion/testMemoryUsage', (params: { collect?: unknown } | undefined): (NodeJS.MemoryUsage & { peakRssBytes: number }) | undefined => {
  if (!testMode) return undefined;
  if (params?.collect === true) (globalThis as { gc?: () => void }).gc?.();
  return { ...process.memoryUsage(), peakRssBytes: process.resourceUsage().maxRSS * 1024 };
});

function recordTestQueryDuration(method: string, started: number): void {
  if (!testMode) return;
  const samples = testQueryDurations.get(method) ?? [];
  if (samples.length >= 256) samples.shift();
  samples.push(performance.now() - started);
  testQueryDurations.set(method, samples);
}

function pauseTestQuery(method: string): Promise<void> | undefined {
  if (!testMode || !testPauseNextQueries.delete(method)) return undefined;
  return new Promise<void>((done) => {
    testPausedQueries.set(method, done);
    connection.console.info(`[test-query-paused] method=${method}`);
  });
}

connection.onRequest('phpCompanion/testWaitReferencePersistence', async (): Promise<boolean> => {
  if (!testMode) return false;
  while (referenceWriteTask) await referenceWriteTask;
  return true;
});

// Audit only: this endpoint neither restores nor publishes cached query results.
connection.onRequest('phpCompanion/testReferenceInputs', async (params: { uri?: unknown }, token) => {
  const unavailable = (reason: string): { captured: false; reason: string } => ({ captured: false, reason });
  if (!testMode || typeof params.uri !== 'string') return unavailable('disabled');
  const root = rootForUri(params.uri); if (!root) return unavailable('no-project');
  if (semanticProviders.length || routeProviders.length) return unavailable('provider-inputs-unproven');
  const workspace = await semanticForUri(params.uri);
  const dependencyReads = (): ReferenceDependencyRead[] | undefined => {
    const evidence = referenceDependencyEvidence.get(workspace); return evidence ? evidence.snapshot() : [];
  };
  const attempted = dependencyReads();
  if (!attempted) return unavailable('canonical-reads-incomplete');
  const project = await composerProjectForRoot(root); if (!project) return unavailable('no-composer');
  const engineIdentity = await initialReferenceEngineIdentity;
  if (referenceEngineInputs && (!engineIdentity || await captureReferenceEngineIdentity(referenceEngineInputs) !== engineIdentity)) return unavailable('engine-inputs-changed-or-unreadable');
  const candidates = referenceCandidateReads.get(workspace);
  if (!candidates || candidates.root !== root || candidates.epoch !== (projectEpochs.get(root) ?? 0)) return unavailable('candidate-reads-incomplete');
  if (!project.inputEvidence?.complete) return unavailable('composer-reads-incomplete');
  const metadata: ReferenceDependencyRead[] = project.inputEvidence.reads.map((read) => read.kind === 'missing' ? read
    : { ...read, uri: pathToFileURL(read.path).toString() });
  const generation = indexingGeneration; const epoch = projectEpochs.get(root);
  const revision = (): string => JSON.stringify(documents.all().map((document) => [document.uri, document.version]).sort());
  const initialRevision = revision();
  const stable = (): boolean => !token.isCancellationRequested && generation === indexingGeneration
    && epoch === projectEpochs.get(root) && initialRevision === revision() && !semanticProviders.length && !routeProviders.length;
  const buffers = documents.all().map((document) => ({ uri: document.uri, source: document.getText() }));
  const loadedSources = (): Array<{ uri: string; hash: string }> => workspace.documentUris().map((uri) => ({ uri,
    hash: referenceSourceHash(workspace.source(uri) ?? '') })).sort((left, right) => left.uri.localeCompare(right.uri));
  const loaded = loadedSources(); const reads: ReferenceDependencyRead[] = [...attempted];
  for (const file of loaded) {
    const path = pathForUri(file.uri);
    if (path) reads.push({ kind: 'source', path: resolve(path), uri: file.uri, hash: file.hash });
    else if (!isBuiltinDocumentUri(file.uri)) return unavailable('unmodeled-source');
  }
  const snapshot = await captureReferenceInputSnapshot({ sourceRoots: projectAutoloadPaths(project),
    excludeSourcePath: referenceSourceExclusion(project),
    additionalFiles: [...metadata.map((read) => read.path), ...reads.map((read) => read.path)],
    context: JSON.stringify({ schema: 1, engine: semanticIndexCacheVersion(phpVersionForRoot(root)), engineIdentity, project, indexLimits,
      disabledExtensions: disabledExtensionsForRoot(root), loaded, attempted,
      candidates: { key: candidates.key, reads: [...candidates.reads].sort(([left], [right]) => left.localeCompare(right)),
        skipped: [...candidates.skipped].sort(([left], [right]) => left.localeCompare(right)) } }), documents: buffers, shouldContinue: stable,
  });
  if (!snapshot || !stable()) return unavailable('inputs-changed-or-unreadable');
  if (!referenceDependencyEvidenceMatches(snapshot, metadata, [])) return unavailable('composer-snapshot-changed');
  if (!stable() || JSON.stringify(loaded) !== JSON.stringify(loadedSources())
    || JSON.stringify(attempted) !== JSON.stringify(dependencyReads())) return unavailable('semantic-state-changed');
  if (!referenceDependencyEvidenceMatches(snapshot, reads, buffers)) return unavailable('consumed-source-mismatch');
  if (referenceCandidateReads.get(workspace) !== candidates || !referenceCandidateEvidenceMatches(snapshot, candidates.reads,
    (path) => path.toLowerCase().endsWith('.php') && !isAutoloadPathExcluded(project, path), candidates.skipped)
    || !await skippedCandidateEvidenceMatches(candidates.skipped, stable)) return unavailable('candidate-snapshot-changed');
  if (referenceEngineInputs && await captureReferenceEngineIdentity(referenceEngineInputs) !== engineIdentity) return unavailable('engine-inputs-changed-or-unreadable');
  if (!stable()) return unavailable('inputs-changed-or-unreadable');
  if (referenceCandidateReads.get(workspace) !== candidates || JSON.stringify(loaded) !== JSON.stringify(loadedSources())
    || JSON.stringify(attempted) !== JSON.stringify(dependencyReads())) return unavailable('semantic-state-changed');
  return { captured: true, semanticCoverageVerified: false, engineVerified: Boolean(engineIdentity), files: snapshot.files.length,
    candidateSources: candidates.reads.size,
    loadedSources: loaded.length, canonicalSources: attempted.filter((read) => read.kind === 'source').length,
    missingLookups: attempted.filter((read) => read.kind === 'missing').length, fingerprint: snapshot.fingerprint };
});

connection.onRequest('phpCompanion/symfonyControllerDefinition', async (params: {
  textDocument?: { uri?: unknown; version?: unknown }; position?: unknown; source?: unknown;
}, token): Promise<Array<{ uri: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }>> => {
  const uri = params.textDocument?.uri; const position = params.position as { line?: unknown; character?: unknown } | undefined;
  if (typeof uri !== 'string' || !/\.ya?ml$/i.test(uri) || typeof params.source !== 'string'
    || params.source.length > indexLimits.maxFileSizeBytes || !position || !Number.isSafeInteger(position.line)
    || !Number.isSafeInteger(position.character) || Number(position.line) < 0 || Number(position.character) < 0
    || token.isCancellationRequested) return [];
  const root = rootForUri(uri); if (!root) return [];
  const document = TextDocument.create(uri, 'yaml', typeof params.textDocument?.version === 'number' ? params.textDocument.version : 0, params.source);
  const offset = document.offsetAt({ line: Number(position.line), character: Number(position.character) });
  const controller = symfonyYamlRouteControllerAt(uri, params.source, offset);
  if (controller) {
    if (externalSymfonyRoutes(uri)) return [];
    const sourcePath = pathForUri(uri);
    const conventionalRouteFile = sourcePath && ['config/routes.yaml', 'config/routes.yml']
      .includes(relative(root, sourcePath).split(sep).join('/'));
    if (!conventionalRouteFile) {
      const routes = await availableSymfonyRoutes(root, () => token.isCancellationRequested);
      if (token.isCancellationRequested || !routes.some((route) => route.controller?.uri === uri
        && route.controller.className === controller.className
        && route.controller.classStart === controller.classStart && route.controller.classEnd === controller.classEnd
        && route.controller.method === controller.method
        && route.controller.methodStart === controller.methodStart && route.controller.methodEnd === controller.methodEnd)) return [];
    }
    const workspace = await semanticForRoot(root);
    await hydrateCanonicalTypes(workspace, root, [controller.className]);
    if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'controllerNavigationCancelled'));
    const target = controller.method && controller.methodStart !== undefined && controller.methodEnd !== undefined
      && offset >= controller.methodStart && offset < controller.methodEnd
      ? workspace.publicInstanceMethod(controller.className, controller.method)
      : canonicalTypeDeclaration(workspace, root, controller.className);
    if (!target) return [];
    const targetPath = pathForUri(target.uri);
    const targetSource = documents.get(target.uri)?.getText() ?? workspace.source(target.uri)
      ?? (targetPath ? await readFile(targetPath, 'utf8').catch(() => undefined) : undefined);
    if (targetSource === undefined) return [];
    const targetDocument = documents.get(target.uri) ?? TextDocument.create(target.uri, 'php', 0, targetSource);
    return [{ uri: target.uri, range: { start: targetDocument.positionAt(target.start), end: targetDocument.positionAt(target.end) } }];
  }
  const sourcePath = pathForUri(uri); if (!sourcePath || !symfonyServiceConfigPathsByRoot.get(root)?.has(resolve(sourcePath))) return [];
  const parameterReference = symfonyYamlParameterReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root));
  if (parameterReference) {
    const parameter = uniqueSymfonyParameterRegistration(root, parameterReference.value); if (!parameter) return [];
    const targetPath = pathForUri(parameter.uri);
    const targetSource = (parameter.uri === uri ? params.source : frameworkDocumentSnapshots.get(parameter.uri)?.source)
      ?? documents.get(parameter.uri)?.getText() ?? (targetPath ? await readFile(targetPath, 'utf8').catch(() => undefined) : undefined);
    if (targetSource === undefined || token.isCancellationRequested) return [];
    const targetDocument = documents.get(parameter.uri) ?? TextDocument.create(parameter.uri, 'yaml', 0, targetSource);
    return [{ uri: parameter.uri, range: { start: targetDocument.positionAt(parameter.start), end: targetDocument.positionAt(parameter.end) } }];
  }
  const serviceReference = symfonyYamlServiceReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root));
  if (!serviceReference) return [];
  const target = uniqueSymfonyServiceRegistration(root, serviceReference.value); if (!target) return [];
  const workspace = await semanticForRoot(root);
  const targetPath = pathForUri(target.registrationUri);
  const targetSource = (target.registrationUri === uri ? params.source : frameworkDocumentSnapshots.get(target.registrationUri)?.source)
    ?? documents.get(target.registrationUri)?.getText() ?? workspace.source(target.registrationUri)
    ?? (targetPath ? await readFile(targetPath, 'utf8').catch(() => undefined) : undefined);
  if (targetSource === undefined || token.isCancellationRequested) return [];
  const languageId = target.registrationUri.endsWith('.php') ? 'php' : target.registrationUri.endsWith('.xml') ? 'xml' : 'yaml';
  const targetDocument = documents.get(target.registrationUri) ?? TextDocument.create(target.registrationUri, languageId, 0, targetSource);
  return [{ uri: target.registrationUri, range: { start: targetDocument.positionAt(target.registrationStart), end: targetDocument.positionAt(target.registrationEnd) } }];
});

connection.onRequest('phpCompanion/symfonyRouteControllerDefinition', async (params: {
  textDocument?: { uri?: unknown; version?: unknown }; position?: unknown; source?: unknown;
}, token): Promise<Array<{ uri: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }>> => {
  const uri = params.textDocument?.uri; const position = params.position as { line?: unknown; character?: unknown } | undefined;
  if (typeof uri !== 'string' || !/\.php$/i.test(uri) || typeof params.source !== 'string'
    || params.source.length > indexLimits.maxFileSizeBytes || !position || !Number.isSafeInteger(position.line)
    || !Number.isSafeInteger(position.character) || Number(position.line) < 0 || Number(position.character) < 0
    || token.isCancellationRequested) return [];
  const root = rootForUri(uri); const open = documents.get(uri);
  if (!root || !open || open.version !== params.textDocument?.version || open.getText() !== params.source) return [];
  if (!/\bRoutingConfigurator\b/u.test(params.source) || !/->controller\s*\(/u.test(params.source)) return [];
  const offset = open.offsetAt({ line: Number(position.line), character: Number(position.character) });
  const routes = await availableSymfonyRoutes(root, () => token.isCancellationRequested);
  if (token.isCancellationRequested || documents.get(uri)?.version !== open.version) return [];
  const sourcePath = pathForUri(uri);
  if (!sourcePath) return [];
  const controller = routes.flatMap((route) => route.controller
    && sameFilesystemPath(pathForUri(route.controller.uri), sourcePath) ? [route.controller] : [])
    .find((item) => offset >= item.classStart && offset < item.classEnd
      || item.methodStart !== undefined && item.methodEnd !== undefined && offset >= item.methodStart && offset < item.methodEnd);
  if (!controller || params.source.slice(controller.classStart, controller.classEnd) !== (controller.classSourceName ?? controller.className)
    || controller.method && (controller.methodStart === undefined || controller.methodEnd === undefined
      || params.source.slice(controller.methodStart, controller.methodEnd) !== controller.method)) return [];
  const workspace = await semanticForRoot(root);
  await hydrateCanonicalTypes(workspace, root, [controller.className]);
  if (token.isCancellationRequested || documents.get(uri)?.version !== open.version) return [];
  const target = controller.method && controller.methodStart !== undefined && controller.methodEnd !== undefined
    && offset >= controller.methodStart && offset < controller.methodEnd
    ? workspace.publicInstanceMethod(controller.className, controller.method)
    : canonicalTypeDeclaration(workspace, root, controller.className);
  if (!target) return [];
  const targetPath = pathForUri(target.uri);
  const source = documents.get(target.uri)?.getText() ?? workspace.source(target.uri)
    ?? (targetPath ? await readFile(targetPath, 'utf8').catch(() => undefined) : undefined);
  if (source === undefined || token.isCancellationRequested || documents.get(uri)?.version !== open.version) return [];
  const targetDocument = documents.get(target.uri) ?? TextDocument.create(target.uri, 'php', 0, source);
  return [{ uri: target.uri, range: { start: targetDocument.positionAt(target.start), end: targetDocument.positionAt(target.end) } }];
});

connection.onRequest('phpCompanion/symfonyServiceDefinition', async (params: {
  textDocument?: { uri?: unknown; version?: unknown }; position?: unknown; source?: unknown;
}, token): Promise<Array<{ uri: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }>> => {
  const uri = params.textDocument?.uri; const position = params.position as { line?: unknown; character?: unknown } | undefined;
  if (typeof uri !== 'string' || !/\.(?:xml|php)$/i.test(uri) || typeof params.source !== 'string'
    || params.source.length > indexLimits.maxFileSizeBytes || !position || !Number.isSafeInteger(position.line)
    || !Number.isSafeInteger(position.character) || Number(position.line) < 0 || Number(position.character) < 0
    || token.isCancellationRequested) return [];
  const root = rootForUri(uri); const sourcePath = pathForUri(uri);
  if (!root || !sourcePath) return [];
  const sourceIsPhp = /\.php$/i.test(uri);
  const sourceDocument = TextDocument.create(uri, sourceIsPhp ? 'php' : 'xml', typeof params.textDocument?.version === 'number' ? params.textDocument.version : 0, params.source);
  const offset = sourceDocument.offsetAt({ line: Number(position.line), character: Number(position.character) });
  if (sourceIsPhp) {
    // Ordinary PHP names cannot refer to service IDs. Check the supplied snapshot
    // before preparing container facts; Configurator IDs can also be Foo::class.
    const tree = (await parser()).parseTree(params.source, undefined, uri);
    try {
      let candidate: PhpSyntaxNode | null = tree.rootNode.descendantForIndex(offset);
      while (candidate && !['string', 'encapsed_string', 'class_constant_access_expression'].includes(candidate.type)) candidate = candidate.parent;
      // Keep the existing recovery behavior when unfinished syntax is ambiguous.
      if (!candidate && !tree.rootNode.hasError) return [];
    } finally { tree.delete(); }
  }
  if (!await ensureSymfonyContainerFactsForQuery(root, () => token.isCancellationRequested)) return [];
  const configSource = symfonyServiceConfigPathsByRoot.get(root)?.has(resolve(sourcePath)) === true;
  if (!sourceIsPhp && !configSource) return [];
  if (configSource) {
    const parameterReference = sourceIsPhp ? symfonyPhpParameterReferenceAt(await parser(), params.source, offset, symfonyEnvironmentForRoot(root))
      : symfonyXmlParameterReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root));
    if (parameterReference) {
      const parameter = uniqueSymfonyParameterRegistration(root, parameterReference.value); if (!parameter) return [];
      const targetPath = pathForUri(parameter.uri);
      const targetSource = (parameter.uri === uri ? params.source : frameworkDocumentSnapshots.get(parameter.uri)?.source)
        ?? documents.get(parameter.uri)?.getText() ?? (targetPath ? await readFile(targetPath, 'utf8').catch(() => undefined) : undefined);
      if (targetSource === undefined || token.isCancellationRequested) return [];
      const targetLanguage = /\.php$/i.test(parameter.uri) ? 'php' : /\.xml$/i.test(parameter.uri) ? 'xml' : 'yaml';
      const targetDocument = documents.get(parameter.uri) ?? TextDocument.create(parameter.uri, targetLanguage, 0, targetSource);
      return [{ uri: parameter.uri, range: { start: targetDocument.positionAt(parameter.start), end: targetDocument.positionAt(parameter.end) } }];
    }
  }
  const workspace = await semanticForRoot(root);
  const reference = sourceIsPhp ? (configSource ? symfonyPhpServiceReferenceAt(await parser(), params.source, offset, symfonyEnvironmentForRoot(root)) : undefined)
      ?? symfonyAutowireServiceIdAt(params.source, offset)
      ?? await provenSymfonyContainerServiceReference(sourceDocument, offset, workspace, root)
    : symfonyXmlServiceReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root)); if (!reference) return [];
  const target = uniqueSymfonyServiceRegistration(root, reference.value);
  if (!target || token.isCancellationRequested) return [];
  const targetPath = pathForUri(target.registrationUri);
  const targetSource = (target.registrationUri === uri ? params.source : frameworkDocumentSnapshots.get(target.registrationUri)?.source)
    ?? documents.get(target.registrationUri)?.getText() ?? workspace.source(target.registrationUri)
    ?? (targetPath ? await readFile(targetPath, 'utf8').catch(() => undefined) : undefined);
  if (targetSource === undefined) return [];
  const languageId = target.registrationUri.endsWith('.php') ? 'php' : target.registrationUri.endsWith('.xml') ? 'xml' : 'yaml';
  const targetDocument = documents.get(target.registrationUri) ?? TextDocument.create(target.registrationUri, languageId, 0, targetSource);
  return [{ uri: target.registrationUri, range: { start: targetDocument.positionAt(target.registrationStart), end: targetDocument.positionAt(target.registrationEnd) } }];
});

interface SymfonyServiceRenameParams {
  textDocument?: { uri?: unknown; version?: unknown }; position?: unknown; source?: unknown; newName?: unknown;
}

interface SymfonyRouteRenameParams {
  textDocument?: { uri?: unknown; version?: unknown }; position?: unknown; source?: unknown; newName?: unknown;
}

interface SymfonyRouteRenameBridgeResponse {
  complete: boolean;
  edits: Array<{ uri: string; start: number; end: number }>;
}

const ROUTE_NAME_PATTERN = /^[A-Za-z0-9_.:-]+$/;
const TWIG_SCAN_EXCLUDED_DIRECTORIES = new Set(['.git', '.hg', '.svn', '.idea', '.vscode', 'node_modules', 'vendor', 'var', 'cache', 'dist', 'build']);

async function projectMayContainTwig(root: string, cancelled: () => boolean): Promise<boolean | undefined> {
  const directories = [root]; let entries = 0;
  while (directories.length) {
    if (cancelled()) return undefined;
    const directory = directories.pop()!;
    let children: Dirent<string>[];
    try { children = await readdir(directory, { withFileTypes: true }); } catch { return undefined; }
    for (const child of children) {
      if (cancelled() || ++entries > indexLimits.maxFiles * 4) return undefined;
      if (child.isSymbolicLink()) return undefined;
      if (child.isDirectory()) {
        if (!TWIG_SCAN_EXCLUDED_DIRECTORIES.has(child.name)) directories.push(resolve(directory, child.name));
      } else if (child.isFile() && child.name.toLowerCase().endsWith('.twig')) return true;
    }
  }
  return false;
}

function isSymfonyRouteRenameBridgeResponse(value: unknown): value is SymfonyRouteRenameBridgeResponse {
  const response = value as Partial<SymfonyRouteRenameBridgeResponse> | null;
  return Boolean(response && typeof response.complete === 'boolean' && Array.isArray(response.edits) && response.edits.length <= 10_000
    && response.edits.every((edit) => edit && typeof edit.uri === 'string' && edit.uri.length > 0 && edit.uri.length <= 32_768
      && Number.isSafeInteger(edit.start) && Number(edit.start) >= 0 && Number.isSafeInteger(edit.end) && Number(edit.end) >= Number(edit.start)));
}

function addRenameSourceHash(hashes: Record<string, string>, uri: string, source: string): boolean {
  const hash = createHash('sha256').update(source).digest('hex');
  if (hashes[uri] !== undefined && hashes[uri] !== hash) return false;
  hashes[uri] = hash;
  return true;
}

async function symfonyServiceRenamePlan(params: SymfonyServiceRenameParams, cancelled: () => boolean): Promise<{
  serviceId: string; range: { start: { line: number; character: number }; end: { line: number; character: number } };
  changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>>;
  sourceHashes: Record<string, string>;
} | undefined> {
  const uri = params.textDocument?.uri; const position = params.position as { line?: unknown; character?: unknown } | undefined;
  if (typeof uri !== 'string' || !/\.(?:ya?ml|xml|php)$/i.test(uri) || typeof params.source !== 'string'
    || params.source.length > indexLimits.maxFileSizeBytes || !position || !Number.isSafeInteger(position.line)
    || !Number.isSafeInteger(position.character) || Number(position.line) < 0 || Number(position.character) < 0 || cancelled()) return undefined;
  const root = rootForUri(uri); const sourcePath = pathForUri(uri);
  if (!root || !sourcePath) return undefined;
  const isPhp = /\.php$/i.test(uri); const isXml = /\.xml$/i.test(uri);
  const configSource = symfonyServiceConfigPathsByRoot.get(root)?.has(resolve(sourcePath)) === true;
  const syntaxParser = isPhp && configSource ? await parser() : undefined;
  const sourceDocument = TextDocument.create(uri, isPhp ? 'php' : isXml ? 'xml' : 'yaml',
    typeof params.textDocument?.version === 'number' ? params.textDocument.version : 0, params.source);
  const offset = sourceDocument.offsetAt({ line: Number(position.line), character: Number(position.character) });
  const workspace = await semanticForRoot(root); if (cancelled()) return undefined;
  const attributeReference = isPhp ? symfonyAutowireServiceIdAt(params.source, offset) : undefined;
  const containerReference = isPhp ? await provenSymfonyContainerServiceReference(sourceDocument, offset, workspace, root) : undefined;
  if (!configSource && !attributeReference && !containerReference) return undefined;
  const reference = isPhp ? (configSource ? symfonyPhpServiceReferenceAt(syntaxParser!, params.source, offset, symfonyEnvironmentForRoot(root)) : undefined)
      ?? attributeReference ?? containerReference
    : isXml ? symfonyXmlServiceReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root)) : symfonyYamlServiceReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root));
  const declarationIds = symfonyServiceRegistrations(root)
    .filter((service) => sameFilesystemPath(pathForUri(service.registrationUri), sourcePath)
      && offset >= service.registrationStart && offset <= service.registrationEnd)
    .map((service) => service.id);
  const ids = new Set(reference ? [reference.value] : declarationIds);
  if (ids.size !== 1) return undefined;
  const serviceId = [...ids][0]!;
  if (!/^[A-Za-z_.\\][A-Za-z0-9_.\\-]*$/.test(serviceId)) return undefined;
  const target = uniqueSymfonyServiceRegistration(root, serviceId);
  if (!target) return undefined;
  const targetPath = pathForUri(target.registrationUri);
  const targetIsCurrent = sameFilesystemPath(targetPath, sourcePath);
  const targetSource = targetIsCurrent ? params.source : frameworkDocumentSnapshots.get(target.registrationUri)?.source
    ?? documents.get(target.registrationUri)?.getText() ?? (targetPath ? await readFile(targetPath, 'utf8').catch(() => undefined) : undefined);
  if (targetSource === undefined || targetSource.slice(target.registrationStart, target.registrationEnd) !== serviceId) {
    return undefined;
  }
  const targetLanguage = target.registrationUri.endsWith('.php') ? 'php' : target.registrationUri.endsWith('.xml') ? 'xml' : 'yaml';
  const targetDocument = targetIsCurrent ? sourceDocument
    : TextDocument.create(target.registrationUri, targetLanguage, documents.get(target.registrationUri)?.version ?? 0, targetSource);
  const newName = typeof params.newName === 'string' ? params.newName : serviceId;
  if (!/^[A-Za-z_.][A-Za-z0-9_.-]*$/.test(newName)) return undefined;
  const attributeReferences = await scanSymfonyPhpServiceReferences(root, serviceId, cancelled);
  if (!attributeReferences || cancelled()) return undefined;
  const changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>> = {
    [targetIsCurrent ? uri : target.registrationUri]: [{ range: { start: targetDocument.positionAt(target.registrationStart), end: targetDocument.positionAt(target.registrationEnd) }, newText: newName }],
  };
  const sourceHashes: Record<string, string> = {};
  if (!addRenameSourceHash(sourceHashes, targetIsCurrent ? uri : target.registrationUri, targetSource)) return undefined;
  for (const configPath of [...(symfonyServiceConfigPathsByRoot.get(root) ?? [])].sort()) {
    if (!/\.(?:ya?ml|xml|php)$/i.test(configPath)) continue;
    if (cancelled()) return undefined;
    const configUri = sameFilesystemPath(configPath, sourcePath) ? uri : indexedUriForPath(root, configPath);
    const source = configUri === uri ? params.source : frameworkDocumentSnapshots.get(configUri)?.source
      ?? documents.get(configUri)?.getText() ?? await readFile(configPath, 'utf8').catch(() => undefined);
    if (source === undefined || source.length > indexLimits.maxFileSizeBytes) {
      return undefined;
    }
    if (!addRenameSourceHash(sourceHashes, configUri, source)) return undefined;
    const configIsPhp = /\.php$/i.test(configPath); const configIsXml = /\.xml$/i.test(configPath);
    const document = configUri === uri ? sourceDocument
      : TextDocument.create(configUri, configIsPhp ? 'php' : configIsXml ? 'xml' : 'yaml', documents.get(configUri)?.version ?? 0, source);
    const references = configIsPhp ? symfonyPhpServiceReferences(syntaxParser ?? await parser(), source, symfonyEnvironmentForRoot(root))
      : configIsXml ? symfonyXmlServiceReferences(source, symfonyEnvironmentForRoot(root)) : symfonyYamlServiceReferences(source, symfonyEnvironmentForRoot(root));
    for (const candidate of references.filter((item) => item.value === serviceId)) {
      if (source.slice(candidate.start, candidate.end) !== serviceId) {
        return undefined;
      }
      (changes[configUri] ??= []).push({ range: { start: document.positionAt(candidate.start), end: document.positionAt(candidate.end) }, newText: newName });
    }
  }
  for (const candidate of attributeReferences) {
    if (candidate.source.slice(candidate.start, candidate.end) !== serviceId) return undefined;
    if (!addRenameSourceHash(sourceHashes, candidate.uri, candidate.source)) return undefined;
    const document = documents.get(candidate.uri) ?? TextDocument.create(candidate.uri, 'php', 0, candidate.source);
    (changes[candidate.uri] ??= []).push({
      range: { start: document.positionAt(candidate.start), end: document.positionAt(candidate.end) }, newText: newName,
    });
  }
  for (const [changeUri, edits] of Object.entries(changes)) changes[changeUri] = [...new Map(edits.map((edit) => [JSON.stringify(edit.range), edit])).values()];
  const selected = reference ?? { value: serviceId, start: target.registrationStart, end: target.registrationEnd };
  return { serviceId, range: { start: sourceDocument.positionAt(selected.start), end: sourceDocument.positionAt(selected.end) }, changes, sourceHashes };
}

async function symfonyRouteRenamePlan(params: SymfonyRouteRenameParams, cancelled: () => boolean): Promise<{
  routeName: string; range: { start: { line: number; character: number }; end: { line: number; character: number } };
  changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>>;
  sourceHashes: Record<string, string>;
} | undefined> {
  const uri = params.textDocument?.uri; const position = params.position as { line?: unknown; character?: unknown } | undefined;
  if (typeof uri !== 'string' || !/\.(?:ya?ml|xml|php)$/i.test(uri) || typeof params.source !== 'string'
    || params.source.length > indexLimits.maxFileSizeBytes || !position || !Number.isSafeInteger(position.line)
    || !Number.isSafeInteger(position.character) || Number(position.line) < 0 || Number(position.character) < 0 || cancelled()) return undefined;
  const root = rootForUri(uri); const sourcePath = pathForUri(uri);
  if (!root || !sourcePath || !pathWithin(root, sourcePath)) return undefined;
  const languageId = uri.endsWith('.php') ? 'php' : uri.endsWith('.xml') ? 'xml' : 'yaml';
  const sourceDocument = TextDocument.create(uri, languageId, typeof params.textDocument?.version === 'number' ? params.textDocument.version : 0, params.source);
  const offset = sourceDocument.offsetAt({ line: Number(position.line), character: Number(position.character) });
  const workspace = await semanticForRoot(root); if (cancelled()) return undefined;
  const routes = await availableSymfonyRoutes(root, cancelled); if (cancelled() || !routes.length) return undefined;
  const call = languageId === 'php' ? await provenSymfonyRouteCall(sourceDocument, offset, workspace) : undefined;
  const declarationNames = routes.filter((route) => sameFilesystemPath(pathForUri(route.uri ?? ''), sourcePath)
    && route.start !== undefined && route.end !== undefined
    && offset >= route.start && offset <= route.end).map((route) => route.name);
  const names = new Set(call ? [params.source.slice(call.start, call.end)] : declarationNames);
  if (names.size !== 1) return undefined;
  const routeName = [...names][0]!; const route = routes.find((candidate) => candidate.name === routeName);
  if (!route || !ROUTE_NAME_PATTERN.test(routeName) || !route.uri || route.start === undefined || route.end === undefined) return undefined;
  const declarationPath = pathForUri(route.uri);
  if (!declarationPath || !pathWithin(root, declarationPath)) return undefined;
  const declarationUri = indexedUriForPath(root, declarationPath);
  let declarationSource = sameFilesystemPath(sourcePath, declarationPath) ? params.source
    : documents.get(declarationUri)?.getText() ?? workspace.source(declarationUri) ?? documents.get(route.uri)?.getText() ?? workspace.source(route.uri);
  if (declarationSource === undefined) declarationSource = await readFile(declarationPath, 'utf8').catch(() => undefined);
  if (declarationSource === undefined || declarationSource.length > indexLimits.maxFileSizeBytes
    || declarationSource.slice(route.start, route.end) !== routeName) return undefined;
  const newName = typeof params.newName === 'string' ? params.newName : routeName;
  if (!ROUTE_NAME_PATTERN.test(newName) || newName !== routeName && routes.some((candidate) => candidate.name === newName)) return undefined;
  if (!await scanNamedCandidates(workspace, root, new Set([routeName.toLowerCase()]), cancelled)) return undefined;

  const edits: Array<{ uri: string; start: number; end: number; source: string; languageId: string }> = [
    { uri: declarationUri, start: route.start, end: route.end, source: declarationSource,
      languageId: declarationUri.endsWith('.php') ? 'php' : declarationUri.endsWith('.xml') ? 'xml' : 'yaml' },
  ];
  for (const candidateUri of workspace.documentUris()) {
    if (cancelled()) return undefined;
    const candidateSource = documents.get(candidateUri)?.getText() ?? workspace.source(candidateUri);
    if (!candidateSource?.includes(routeName) || externalSymfonyRoutes(candidateUri)) continue;
    const candidate = documents.get(candidateUri) ?? TextDocument.create(candidateUri, 'php', 0, candidateSource);
    for (let start = candidateSource.indexOf(routeName); start >= 0; start = candidateSource.indexOf(routeName, start + Math.max(1, routeName.length))) {
      const routeCall = await provenSymfonyRouteCall(candidate, start, workspace);
      if (routeCall && candidateSource.slice(routeCall.start, routeCall.end) === routeName) {
        edits.push({ uri: candidateUri, start: routeCall.start, end: routeCall.end, source: candidateSource, languageId: 'php' });
      }
    }
  }

  const twig = await projectMayContainTwig(root, cancelled);
  if (twig !== false) {
    let response: unknown;
    try {
      response = await connection.sendRequest('phpCompanion/resolveSymfonyRouteRename', {
        rootUri: indexedUriForPath(root, root), oldName: routeName, newName,
      });
    } catch { return undefined; }
    if (!isSymfonyRouteRenameBridgeResponse(response) || !response.complete) return undefined;
    for (const edit of response.edits) {
      const path = pathForUri(edit.uri);
      if (!path || !pathWithin(root, path) || !/\.twig$/i.test(path)) return undefined;
      const open = documents.get(edit.uri); let source = open?.getText();
      if (source === undefined) source = await readFile(path, 'utf8').catch(() => undefined);
      if (source === undefined || source.length > indexLimits.maxFileSizeBytes || source.slice(edit.start, edit.end) !== routeName) return undefined;
      edits.push({ uri: edit.uri, start: edit.start, end: edit.end, source, languageId: 'twig' });
    }
  }
  const unique = [...new Map(edits.map((edit) => [`${edit.uri}:${edit.start}:${edit.end}`, edit])).values()]
    .sort((left, right) => left.uri.localeCompare(right.uri) || left.start - right.start || left.end - right.end);
  for (let index = 1; index < unique.length; index += 1) {
    if (unique[index - 1]!.uri === unique[index]!.uri && unique[index]!.start < unique[index - 1]!.end) return undefined;
  }
  const changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>> = {};
  const sourceHashes: Record<string, string> = {};
  for (const edit of unique) {
    if (edit.source.slice(edit.start, edit.end) !== routeName) return undefined;
    if (!addRenameSourceHash(sourceHashes, edit.uri, edit.source)) return undefined;
    const target = documents.get(edit.uri) ?? TextDocument.create(edit.uri, edit.languageId, 0, edit.source);
    (changes[edit.uri] ??= []).push({ range: { start: target.positionAt(edit.start), end: target.positionAt(edit.end) }, newText: newName });
  }
  const selected = call ?? { start: route.start, end: route.end };
  return { routeName, range: { start: sourceDocument.positionAt(selected.start), end: sourceDocument.positionAt(selected.end) }, changes, sourceHashes };
}

function symfonyParameterDeclarationsAt(source: string, offset: number, sourceIsPhp: boolean, sourceIsXml: boolean,
  syntaxParser: PhpSyntaxParser | undefined, environment: string | undefined): Array<{ value: string; start: number; end: number }> {
  const declarations = sourceIsPhp ? symfonyPhpParameterDeclarations(syntaxParser!, source, environment)
    : sourceIsXml ? symfonyXmlParameterDeclarations(source, environment) : symfonyYamlParameterDeclarations(source, environment);
  return declarations.filter((declaration) => offset >= declaration.start && offset <= declaration.end);
}

function sameFilePath(left: string, right: string): boolean {
  const a = resolve(left); const b = resolve(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function symfonyParameterRenamePlan(params: SymfonyServiceRenameParams, cancelled: () => boolean): Promise<{
  parameterId: string; range: { start: { line: number; character: number }; end: { line: number; character: number } };
  changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>>;
  sourceHashes: Record<string, string>;
} | undefined> {
  const uri = params.textDocument?.uri; const position = params.position as { line?: unknown; character?: unknown } | undefined;
  if (typeof uri !== 'string' || !/\.(?:ya?ml|xml|php)$/i.test(uri) || typeof params.source !== 'string'
    || params.source.length > indexLimits.maxFileSizeBytes || !position || !Number.isSafeInteger(position.line)
    || !Number.isSafeInteger(position.character) || Number(position.line) < 0 || Number(position.character) < 0 || cancelled()) return undefined;
  const root = rootForUri(uri); const sourcePath = pathForUri(uri); if (!root || !sourcePath
    || symfonyServiceConfigPathsByRoot.get(root)?.has(resolve(sourcePath)) !== true) return undefined;
  const sourceIsXml = /\.xml$/i.test(uri); const sourceIsPhp = /\.php$/i.test(uri);
  const syntaxParser = sourceIsPhp ? await parser() : undefined;
  const document = TextDocument.create(uri, sourceIsPhp ? 'php' : sourceIsXml ? 'xml' : 'yaml', typeof params.textDocument?.version === 'number' ? params.textDocument.version : 0, params.source);
  const offset = document.offsetAt({ line: Number(position.line), character: Number(position.character) });
  const reference = sourceIsPhp ? symfonyPhpParameterReferenceAt(syntaxParser!, params.source, offset, symfonyEnvironmentForRoot(root))
    : sourceIsXml ? symfonyXmlParameterReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root)) : symfonyYamlParameterReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root));
  const declarations = reference ? [] : symfonyParameterDeclarationsAt(params.source, offset, sourceIsPhp,
    sourceIsXml, sourceIsPhp ? await parser() : undefined, symfonyEnvironmentForRoot(root));
  const ids = new Set(reference ? [reference.value] : declarations.map((declaration) => declaration.value)); if (ids.size !== 1) return undefined;
  const parameterId = [...ids][0]!; const target = uniqueSymfonyParameterRegistration(root, parameterId); if (!target) return undefined;
  const newName = typeof params.newName === 'string' ? params.newName : parameterId;
  if (!/^[A-Za-z0-9_.-]+$/.test(newName) || newName !== parameterId && symfonyParameterCatalog(root).some((parameter) => parameter.id === newName)) return undefined;
  const references = await scanSymfonyParameterReferences(root, parameterId, uri, params.source, cancelled); if (!references || cancelled()) return undefined;
  const targetPath = pathForUri(target.uri);
  const targetIsCurrent = !!targetPath && sameFilePath(sourcePath, targetPath);
  const localDeclaration = targetIsCurrent ? (sourceIsPhp ? symfonyPhpParameterDeclarations(syntaxParser!, params.source, symfonyEnvironmentForRoot(root))
    : sourceIsXml ? symfonyXmlParameterDeclarations(params.source, symfonyEnvironmentForRoot(root))
      : symfonyYamlParameterDeclarations(params.source, symfonyEnvironmentForRoot(root))).filter((candidate) => candidate.value === parameterId) : [];
  if (targetIsCurrent && localDeclaration.length !== 1) return undefined;
  const targetUri = targetIsCurrent ? uri : target.uri;
  const targetStart = localDeclaration[0]?.start ?? target.start; const targetEnd = localDeclaration[0]?.end ?? target.end;
  const targetSource = targetIsCurrent ? params.source
    : frameworkDocumentSnapshots.get(target.uri)?.source ?? documents.get(target.uri)?.getText()
      ?? (targetPath ? await readFile(targetPath, 'utf8').catch(() => undefined) : undefined);
  if (targetSource === undefined || targetSource.slice(targetStart, targetEnd) !== parameterId) return undefined;
  const edits = [{ uri: targetUri, source: targetSource, start: targetStart, end: targetEnd }, ...references];
  const unique = [...new Map(edits.map((edit) => [`${edit.uri}:${edit.start}:${edit.end}`, edit])).values()]
    .sort((left, right) => left.uri.localeCompare(right.uri) || left.start - right.start);
  const changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>> = {};
  const sourceHashes: Record<string, string> = {};
  for (const edit of unique) {
    if (edit.source.slice(edit.start, edit.end) !== parameterId) return undefined;
    if (!addRenameSourceHash(sourceHashes, edit.uri, edit.source)) return undefined;
    const targetDocument = edit.uri === uri ? document : documents.get(edit.uri)
      ?? TextDocument.create(edit.uri, /\.php$/i.test(edit.uri) ? 'php' : /\.xml$/i.test(edit.uri) ? 'xml' : 'yaml', 0, edit.source);
    (changes[edit.uri] ??= []).push({ range: { start: targetDocument.positionAt(edit.start), end: targetDocument.positionAt(edit.end) }, newText: newName });
  }
  const selected = reference ?? declarations[0]; if (!selected) return undefined;
  return { parameterId, range: { start: document.positionAt(selected.start), end: document.positionAt(selected.end) }, changes, sourceHashes };
}

connection.onRequest('phpCompanion/symfonyServicePrepareRename', async (params: SymfonyServiceRenameParams, token) => {
  const plan = await symfonyServiceRenamePlan(params, () => token.isCancellationRequested);
  return plan ? { range: plan.range, placeholder: plan.serviceId } : null;
});

connection.onRequest('phpCompanion/symfonyServiceRename', async (params: SymfonyServiceRenameParams, token) => {
  const plan = await symfonyServiceRenamePlan(params, () => token.isCancellationRequested);
  if (plan && testPauseNextQueries.has('symfonyRename')) await pauseTestQuery('symfonyRename');
  return plan ? { changes: plan.changes, phpCompanion: { sourceHashes: plan.sourceHashes } } : null;
});

connection.onRequest('phpCompanion/symfonyParameterPrepareRename', async (params: SymfonyServiceRenameParams, token) => {
  const plan = await symfonyParameterRenamePlan(params, () => token.isCancellationRequested);
  return plan ? { range: plan.range, placeholder: plan.parameterId } : null;
});

connection.onRequest('phpCompanion/symfonyParameterRename', async (params: SymfonyServiceRenameParams, token) => {
  const plan = await symfonyParameterRenamePlan(params, () => token.isCancellationRequested);
  if (plan && testPauseNextQueries.has('symfonyRename')) await pauseTestQuery('symfonyRename');
  return plan ? { changes: plan.changes, phpCompanion: { sourceHashes: plan.sourceHashes } } : null;
});

connection.onRequest('phpCompanion/symfonyRoutePrepareRename', async (params: SymfonyRouteRenameParams, token) => {
  const plan = await symfonyRouteRenamePlan(params, () => token.isCancellationRequested);
  return plan ? { range: plan.range, placeholder: plan.routeName } : null;
});

connection.onRequest('phpCompanion/symfonyRouteRename', async (params: SymfonyRouteRenameParams, token) => {
  const plan = await symfonyRouteRenamePlan(params, () => token.isCancellationRequested);
  if (plan && testPauseNextQueries.has('symfonyRename')) await pauseTestQuery('symfonyRename');
  return plan ? { changes: plan.changes, phpCompanion: { sourceHashes: plan.sourceHashes } } : null;
});

async function scanSymfonyParameterReferences(root: string, parameterId: string, currentUri: string, currentSource: string,
  cancelled: () => boolean): Promise<Array<{ uri: string; source: string; start: number; end: number }> | undefined> {
  const references: Array<{ uri: string; source: string; start: number; end: number }> = [];
  const currentPath = pathForUri(currentUri);
  const syntaxParser = await parser();
  for (const configPath of [...(symfonyServiceConfigPathsByRoot.get(root) ?? [])].filter((path) => /\.(?:ya?ml|xml|php)$/i.test(path)).sort()) {
    if (cancelled()) return undefined;
    const uri = currentPath && sameFilePath(configPath, currentPath) ? currentUri : pathToFileURL(configPath).toString();
    const source = uri === currentUri ? currentSource : frameworkDocumentSnapshots.get(uri)?.source
      ?? documents.get(uri)?.getText() ?? await readFile(configPath, 'utf8').catch(() => undefined);
    if (source === undefined || source.length > indexLimits.maxFileSizeBytes) return undefined;
    const candidates = /\.php$/i.test(configPath) ? symfonyPhpParameterReferences(syntaxParser, source, symfonyEnvironmentForRoot(root))
      : /\.xml$/i.test(configPath) ? symfonyXmlParameterReferences(source, symfonyEnvironmentForRoot(root)) : symfonyYamlParameterReferences(source, symfonyEnvironmentForRoot(root));
    for (const reference of candidates) if (reference.value === parameterId) {
      references.push({ uri, source, start: reference.start, end: reference.end });
    }
  }
  return [...new Map(references.map((reference) => [`${reference.uri}:${reference.start}:${reference.end}`, reference])).values()]
    .sort((left, right) => left.uri.localeCompare(right.uri) || left.start - right.start);
}

connection.onRequest('phpCompanion/symfonyServiceReferences', async (params: {
  textDocument?: { uri?: unknown; version?: unknown }; position?: unknown; source?: unknown; context?: { includeDeclaration?: unknown };
}, token): Promise<Array<{ uri: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }>> => {
  const uri = params.textDocument?.uri; const position = params.position as { line?: unknown; character?: unknown } | undefined;
  if (typeof uri !== 'string' || !/\.(?:ya?ml|xml|php)$/i.test(uri) || typeof params.source !== 'string'
    || params.source.length > indexLimits.maxFileSizeBytes || !position || !Number.isSafeInteger(position.line)
    || !Number.isSafeInteger(position.character) || Number(position.line) < 0 || Number(position.character) < 0
    || token.isCancellationRequested) return [];
  const root = rootForUri(uri); const sourcePath = pathForUri(uri);
  if (!root || !sourcePath) return [];
  const sourceIsXml = /\.xml$/i.test(uri); const sourceIsPhp = /\.php$/i.test(uri);
  const sourceDocument = TextDocument.create(uri, sourceIsPhp ? 'php' : sourceIsXml ? 'xml' : 'yaml',
    typeof params.textDocument?.version === 'number' ? params.textDocument.version : 0, params.source);
  const offset = sourceDocument.offsetAt({ line: Number(position.line), character: Number(position.character) });
  const knownConfig = symfonyServiceConfigPathsByRoot.get(root)?.has(resolve(sourcePath)) === true;
  const probableConfig = /^(?:app\/)?config\/(?:[^/]+\/)*(?:services|container)(?:_[^/]*)?\.(?:ya?ml|xml|php)$/i
    .test(relative(root, sourcePath).split(sep).join('/'));
  const workspaceBeforeIndex = await semanticForRoot(root);
  const lexicalReference = sourceIsPhp
    ? symfonyAutowireServiceIdAt(params.source, offset) ?? (workspaceBeforeIndex.literalMethodArgumentCandidateAt(uri, offset) ? true : undefined)
    : sourceIsXml ? symfonyXmlServiceReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root))
      ?? symfonyXmlParameterReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root))
      : symfonyYamlServiceReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root))
        ?? symfonyYamlParameterReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root));
  if (!knownConfig && !probableConfig && !lexicalReference) return [];
  if (!await ensureSymfonyContainerFactsForQuery(root, () => token.isCancellationRequested)) return [];
  if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'serviceReferencesCancelled'));
  const syntaxParser = sourceIsPhp ? await parser() : undefined;
  const configSource = symfonyServiceConfigPathsByRoot.get(root)?.has(resolve(sourcePath)) === true;
  if (!sourceIsPhp && !configSource) return [];
  if (configSource) {
    const parameterReference = sourceIsPhp ? symfonyPhpParameterReferenceAt(syntaxParser!, params.source, offset, symfonyEnvironmentForRoot(root))
      : sourceIsXml ? symfonyXmlParameterReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root))
      : symfonyYamlParameterReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root));
    const declarationIds = symfonyParameterDeclarationsAt(params.source, offset, sourceIsPhp, sourceIsXml,
      syntaxParser, symfonyEnvironmentForRoot(root)).map((declaration) => declaration.value);
    const parameterIds = new Set(parameterReference ? [parameterReference.value] : declarationIds);
    if (parameterIds.size === 1) {
      const parameterId = [...parameterIds][0]!; const target = uniqueSymfonyParameterRegistration(root, parameterId);
      if (!target) return [];
      const references = await scanSymfonyParameterReferences(root, parameterId, uri, params.source, () => token.isCancellationRequested);
      if (!references) return [];
      const locations = references.map((reference) => {
        const document = documents.get(reference.uri)
          ?? TextDocument.create(reference.uri, /\.php$/i.test(reference.uri) ? 'php' : /\.xml$/i.test(reference.uri) ? 'xml' : 'yaml', 0, reference.source);
        return { uri: reference.uri, range: { start: document.positionAt(reference.start), end: document.positionAt(reference.end) } };
      });
      if (params.context?.includeDeclaration === true) {
        const targetPath = pathForUri(target.uri); const source = target.uri === uri ? params.source
          : frameworkDocumentSnapshots.get(target.uri)?.source ?? documents.get(target.uri)?.getText()
            ?? (targetPath ? await readFile(targetPath, 'utf8').catch(() => undefined) : undefined);
        if (source === undefined) return [];
        const document = documents.get(target.uri)
          ?? TextDocument.create(target.uri, /\.php$/i.test(target.uri) ? 'php' : /\.xml$/i.test(target.uri) ? 'xml' : 'yaml', 0, source);
        locations.push({ uri: target.uri, range: { start: document.positionAt(target.start), end: document.positionAt(target.end) } });
      }
      return [...new Map(locations.map((location) => [JSON.stringify(location), location])).values()];
    }
  }
  const workspace = await semanticForRoot(root);
  const reference = sourceIsPhp ? (configSource ? symfonyPhpServiceReferenceAt(syntaxParser!, params.source, offset, symfonyEnvironmentForRoot(root)) : undefined)
      ?? symfonyAutowireServiceIdAt(params.source, offset)
      ?? await provenSymfonyContainerServiceReference(sourceDocument, offset, workspace, root)
    : sourceIsXml ? symfonyXmlServiceReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root)) : symfonyYamlServiceReferenceAt(params.source, offset, symfonyEnvironmentForRoot(root));
  const declarationIds = symfonyServiceRegistrations(root)
    .filter((service) => service.registrationUri === uri && offset >= service.registrationStart && offset <= service.registrationEnd)
    .map((service) => service.id);
  const ids = new Set(reference ? [reference.value] : declarationIds);
  if (ids.size !== 1) return [];
  const serviceId = [...ids][0]!; const target = uniqueSymfonyServiceRegistration(root, serviceId);
  if (!target) return [];
  const attributeReferences = await scanSymfonyPhpServiceReferences(root, serviceId, () => token.isCancellationRequested);
  if (!attributeReferences || token.isCancellationRequested) return [];
  const locations: Array<{ uri: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }> = [];
  for (const configPath of [...(symfonyServiceConfigPathsByRoot.get(root) ?? [])].sort()) {
    if (!/\.(?:ya?ml|xml|php)$/i.test(configPath)) continue;
    if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'serviceReferencesCancelled'));
    const configUri = resolve(configPath) === resolve(sourcePath) ? uri : pathToFileURL(configPath).toString();
    const source = configUri === uri ? params.source : frameworkDocumentSnapshots.get(configUri)?.source
      ?? documents.get(configUri)?.getText() ?? await readFile(configPath, 'utf8').catch(() => undefined);
    if (source === undefined || source.length > indexLimits.maxFileSizeBytes) continue;
    const configIsXml = /\.xml$/i.test(configPath); const configIsPhp = /\.php$/i.test(configPath);
    const document = configUri === uri ? sourceDocument : TextDocument.create(configUri, configIsPhp ? 'php' : configIsXml ? 'xml' : 'yaml', 0, source);
    const candidates = configIsPhp ? symfonyPhpServiceReferences(syntaxParser ?? await parser(), source, symfonyEnvironmentForRoot(root))
      : configIsXml ? symfonyXmlServiceReferences(source, symfonyEnvironmentForRoot(root)) : symfonyYamlServiceReferences(source, symfonyEnvironmentForRoot(root));
    for (const candidate of candidates) {
      if (candidate.value !== serviceId) continue;
      locations.push({ uri: configUri, range: { start: document.positionAt(candidate.start), end: document.positionAt(candidate.end) } });
    }
  }
  for (const candidate of attributeReferences) {
    const document = documents.get(candidate.uri) ?? TextDocument.create(candidate.uri, 'php', 0, candidate.source);
    locations.push({ uri: candidate.uri,
      range: { start: document.positionAt(candidate.start), end: document.positionAt(candidate.end) } });
  }
  if (params.context?.includeDeclaration === true) {
    const targetPath = pathForUri(target.registrationUri);
    const targetSource = target.registrationUri === uri ? params.source : frameworkDocumentSnapshots.get(target.registrationUri)?.source
      ?? documents.get(target.registrationUri)?.getText() ?? (targetPath ? await readFile(targetPath, 'utf8').catch(() => undefined) : undefined);
    if (targetSource !== undefined) {
      const languageId = target.registrationUri.endsWith('.php') ? 'php' : target.registrationUri.endsWith('.xml') ? 'xml' : 'yaml';
      const document = target.registrationUri === uri ? sourceDocument : TextDocument.create(target.registrationUri, languageId, 0, targetSource);
      locations.push({ uri: target.registrationUri,
        range: { start: document.positionAt(target.registrationStart), end: document.positionAt(target.registrationEnd) } });
    }
  }
  return [...new Map(locations.map((location) => [JSON.stringify(location), location])).values()];
});

connection.onRequest('phpCompanion/symfonyServiceCompletions', async (params: {
  textDocument?: { uri?: unknown; version?: unknown }; position?: unknown; source?: unknown;
}, token): Promise<{ isIncomplete: boolean; items: Array<{ label: string; detail: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }> }> => {
  const empty = { isIncomplete: false, items: [] };
  const uri = params.textDocument?.uri; const position = params.position as { line?: unknown; character?: unknown } | undefined;
  if (typeof uri !== 'string' || !/\.(?:ya?ml|xml|php)$/i.test(uri) || typeof params.source !== 'string'
    || params.source.length > indexLimits.maxFileSizeBytes || !position || !Number.isSafeInteger(position.line)
    || !Number.isSafeInteger(position.character) || Number(position.line) < 0 || Number(position.character) < 0
    || token.isCancellationRequested) return empty;
  const root = rootForUri(uri); const sourcePath = pathForUri(uri);
  if (!root || !sourcePath) return empty;
  await semanticForRoot(root);
  if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'serviceCompletionCancelled'));
  const sourceIsXml = /\.xml$/i.test(uri); const sourceIsPhp = /\.php$/i.test(uri);
  const document = TextDocument.create(uri, sourceIsPhp ? 'php' : sourceIsXml ? 'xml' : 'yaml', typeof params.textDocument?.version === 'number' ? params.textDocument.version : 0, params.source);
  const offset = document.offsetAt({ line: Number(position.line), character: Number(position.character) });
  const configSource = symfonyServiceConfigPathsByRoot.get(root)?.has(resolve(sourcePath)) === true;
  if (!sourceIsPhp && !configSource) return empty;
  if (configSource) {
    const parameter = sourceIsPhp ? symfonyPhpParameterReferencePrefixAt(await parser(), params.source, offset, symfonyEnvironmentForRoot(root))
      : sourceIsXml ? symfonyXmlParameterReferencePrefixAt(params.source, offset, symfonyEnvironmentForRoot(root))
      : symfonyYamlParameterReferencePrefixAt(params.source, offset, symfonyEnvironmentForRoot(root));
    if (parameter) {
      const matches = [...new Set(symfonyParameterCatalog(root).map((candidate) => candidate.id))]
        .filter((id) => id.startsWith(parameter.prefix) && uniqueSymfonyParameterRegistration(root, id));
      const limit = 200;
      return { isIncomplete: matches.length > limit, items: matches.slice(0, limit).map((id) => ({
        label: id, detail: 'Symfony parameter',
        range: { start: document.positionAt(parameter.start), end: document.positionAt(parameter.end) },
      })) };
    }
  }
  const workspace = await semanticForRoot(root);
  const attributeReference = sourceIsPhp ? symfonyAutowireServiceIdAt(params.source, offset) : undefined;
  const containerReference = sourceIsPhp ? await provenSymfonyContainerServiceReference(document, offset, workspace, root) : undefined;
  const reference = sourceIsPhp ? (configSource ? symfonyPhpServiceReferencePrefixAt(await parser(), params.source, offset, symfonyEnvironmentForRoot(root)) : undefined)
      ?? (attributeReference ? { prefix: params.source.slice(attributeReference.start, offset), start: attributeReference.start, end: attributeReference.end } : undefined)
      ?? containerReference
    : sourceIsXml ? symfonyXmlServiceReferencePrefixAt(params.source, offset, symfonyEnvironmentForRoot(root))
    : symfonyYamlServiceReferencePrefixAt(params.source, offset, symfonyEnvironmentForRoot(root));
  if (!reference) return empty;
  const matches = symfonyServiceCatalog(root).filter((service) => service.id.startsWith(reference.prefix))
    .filter((service) => uniqueSymfonyServiceRegistration(root, service.id) !== undefined);
  const limit = 200;
  return { isIncomplete: matches.length > limit, items: matches.slice(0, limit).map((service) => ({
    label: service.id, detail: `${service.className} (${service.origin}, ${service.public ? 'public' : 'private'})`,
    range: { start: document.positionAt(reference.start), end: document.positionAt(reference.end) },
  })) };
});

connection.onRequest('phpCompanion/interop/contexts', async (params: { rootUri?: unknown }, token): Promise<ControllerContextPayload | null> => {
  if (typeof params?.rootUri !== 'string') return null;
  // Watcher I/O may still be proving a no-op or applying a real change.
  await watchedFileChanges;
  if (token.isCancellationRequested) return null;
  const requestedPath = pathForUri(params.rootUri);
  const root = requestedPath && workspaceRoots.find((candidate) => sameFilesystemPath(candidate, requestedPath));
  if (!root) return null;
  const workspace = await semanticForRoot(root);
  const ready = indexingMode === 'experimental'
    ? await ensureCompleteRoot(root, () => token.isCancellationRequested)
    : indexingMode === 'onDemand' || indexingMode === 'progressive'
      ? await ensureOnDemandControllerContexts(root, () => token.isCancellationRequested)
      : false;
  if (!ready) return null;
  const projectId = indexedUriForPath(root, root);
  const contexts = mergedInteropContexts(root);
  return {
    hello: { protocolVersion: INTEROP_PROTOCOL_VERSION, providerId: 'php-companion', projectId, snapshotVersion: String(indexingGeneration), capabilities: ['controller-contexts', 'php-symbols', 'definitions', 'invalidation', 'rename-prepare'] },
    contexts,
    types: await interopTypes(workspace, root, contexts),
  };
});

connection.onRequest('phpCompanion/importCandidates', async (params: { textDocument?: { uri?: unknown }; position?: unknown; name?: unknown; context?: unknown }, token) => {
  const uri = params.textDocument?.uri; const document = typeof uri === 'string' ? documents.get(uri) : undefined; const root = typeof uri === 'string' ? rootForUri(uri) : undefined;
  if (!document || !root || typeof params.name !== 'string' || !params.position || token.isCancellationRequested
    || !await ensureProjectCompleteRoot(root, () => token.isCancellationRequested)) return [];
  const position = params.position as { line: number; character: number };
  const workspace = await semanticForUri(uri as string);
  const name = params.name;
  let candidates: ReturnType<typeof canonicalTypeImportCandidates> = [];
  if (!await refreshRefactorDiskSources(workspace, root, () => token.isCancellationRequested, 'importDiskRefresh', new Set([name.toLowerCase()]), () => {
      candidates = canonicalTypeImportCandidates(workspace, root, uri as string, document.offsetAt(position), name, params.context !== 'paste');
    })
    || documents.get(uri as string)?.version !== document.version) return [];
  return candidates;
});

connection.onRequest('phpCompanion/addImport', async (params: {
  textDocument?: { uri?: unknown }; position?: unknown; range?: { start?: unknown; end?: unknown }; name?: unknown; fqcn?: unknown; alias?: unknown;
}, token) => {
  const uri = params.textDocument?.uri; const document = typeof uri === 'string' ? documents.get(uri) : undefined; const root = typeof uri === 'string' ? rootForUri(uri) : undefined;
  if (!document || !root || typeof params.name !== 'string' || typeof params.fqcn !== 'string' || !params.position || !params.range?.start || !params.range.end
    || (params.alias !== undefined && typeof params.alias !== 'string') || token.isCancellationRequested
    || !await ensureProjectCompleteRoot(root, () => token.isCancellationRequested)) return null;
  const name = params.name; const fqcn = params.fqcn; const alias = params.alias as string | undefined;
  const position = params.position as { line: number; character: number }; const start = params.range.start as { line: number; character: number }; const end = params.range.end as { line: number; character: number };
  const startOffset = document.offsetAt(start); const endOffset = document.offsetAt(end); const source = document.getText();
  if (source.slice(startOffset, endOffset) !== name || alias !== undefined && !isValidPhpIdentifier(alias)) return null;
  const workspace = await semanticForUri(uri as string);
  const verified: { candidate?: ReturnType<typeof canonicalTypeImportCandidates>[number]; insertion?: ReturnType<SemanticWorkspace['importInsertion']> } = {};
  if (!await refreshRefactorDiskSources(workspace, root, () => token.isCancellationRequested, 'importDiskRefresh', new Set([name.toLowerCase()]), () => {
      verified.candidate = canonicalTypeImportCandidates(workspace, root, uri as string, document.offsetAt(position), name)
        .find(item => item.fqcn.toLowerCase() === fqcn.toLowerCase());
      if (verified.candidate && (!verified.candidate.aliasRequired || alias))
        verified.insertion = workspace.importInsertion(uri as string, document.offsetAt(position), verified.candidate.fqcn, 'class', alias);
    })
    || documents.get(uri as string)?.version !== document.version) return null;
  const { candidate, insertion } = verified; if (!candidate || !insertion) return null;
  const edits = [{ uri: uri as string, start: insertion.offset, end: insertion.offset, newText: insertion.text }];
  if (alias && alias !== name) edits.push({ uri: uri as string, start: startOffset, end: endOffset, newText: alias });
  const plan = createEditPlan(`Import ${candidate.fqcn}`, [{ uri: uri as string, version: document.version, length: source.length }], edits);
  const result = { changes: { [uri as string]: plan.textEdits.map((edit) => ({ range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) }, newText: edit.newText })) } };
  if (testPauseNextQueries.has('addImport')) await pauseTestQuery('addImport');
  return result;
});

async function checkedMoveMember(document: TextDocument, position: { line: number; character: number },
  targetClass: string, cancelled: () => boolean): Promise<{
    changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>>;
    phpCompanion: { sourceHashes: Record<string, string>; moveMember: { targetClass: string; callable: string; planHash: string } };
  } | null> {
  const uri = document.uri, version = document.version, sourceText = document.getText(), phpVersion = phpVersionForUri(uri), root = rootForUri(uri);
  if (!root || cancelled() || !Number.isSafeInteger(position.line) || !Number.isSafeInteger(position.character)
    || position.line < 0 || position.character < 0) return null;
  const offset = document.offsetAt(position), actual = document.positionAt(offset);
  if (actual.line !== position.line || actual.character !== position.character
    || !await ensureProjectCompleteRoot(root, cancelled)) return null;
  const workspace = await semanticForUri(uri);
  let plan: ReturnType<SemanticWorkspace['moveStaticMethod']>;
  const ready = await refreshRefactorDiskSources(workspace, root, cancelled, 'moveMemberDiskRefresh', undefined, () => {
    plan = workspace.moveStaticMethod(uri, offset, targetClass);
  });
  if (!ready || !plan || cancelled() || documents.get(uri) !== document || document.version !== version || document.getText() !== sourceText
    || rootForUri(uri) !== root || phpVersionForUri(uri) !== phpVersion
    || plan.edits.some(edit => rootForUri(edit.uri) !== root)) return null;
  const uris = [...new Set(plan.edits.map(edit => edit.uri))].sort();
  const sources = new Map<string, string>();
  const snapshots = uris.flatMap(target => {
    const source = documents.get(target)?.getText() ?? workspace.source(target);
    if (source === undefined) return [];
    sources.set(target, source);
    return [{ uri: target, version: documents.get(target)?.version ?? null, length: source.length }];
  });
  if (snapshots.length !== uris.length) return null;
  const editPlan = createEditPlan(`Move ${plan.callable} to ${plan.targetClass}`, snapshots, plan.edits);
  const changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>> = {};
  for (const edit of editPlan.textEdits) {
    const target = documents.get(edit.uri) ?? TextDocument.create(edit.uri, 'php', 0, sources.get(edit.uri)!);
    (changes[edit.uri] ??= []).push({ range: { start: target.positionAt(edit.start), end: target.positionAt(edit.end) }, newText: edit.newText });
  }
  const sourceHashes = Object.fromEntries([...sources].map(([target, source]) =>
    [target, createHash('sha256').update(source).digest('hex')]));
  const orderedEdits = [...editPlan.textEdits].sort((left, right) => left.uri.localeCompare(right.uri)
    || left.start - right.start || left.end - right.end || left.newText.localeCompare(right.newText));
  const planHash = createHash('sha256').update(JSON.stringify({ callable: plan.callable, targetClass: plan.targetClass,
    phpVersion, edits: orderedEdits, sourceHashes })).digest('hex');
  return { changes, phpCompanion: { sourceHashes, moveMember: { targetClass: plan.targetClass, callable: plan.callable, planHash } } };
}

connection.onRequest('phpCompanion/moveMember', async (params: {
  textDocument?: { uri?: unknown; version?: unknown }; position?: { line?: unknown; character?: unknown }; targetClass?: unknown;
}, token) => {
  const uri = params?.textDocument?.uri, position = params?.position;
  const document = typeof uri === 'string' ? documents.get(uri) : undefined;
  if (!document || params.textDocument?.version !== document.version || (typeof params.targetClass !== 'string' || !params.targetClass || params.targetClass.length > 1024)
    || !position || typeof position.line !== 'number' || typeof position.character !== 'number') return null;
  return checkedMoveMember(document, position as { line: number; character: number }, params.targetClass, () => token.isCancellationRequested);
});

connection.onRequest('phpCompanion/validateMoveMember', async (params: {
  textDocument?: { uri?: unknown; version?: unknown }; position?: { line?: unknown; character?: unknown };
  targetClass?: unknown; planHash?: unknown;
}, token) => {
  const uri = params?.textDocument?.uri, position = params?.position;
  const document = typeof uri === 'string' ? documents.get(uri) : undefined;
  if (!document || params.textDocument?.version !== document.version || (typeof params.targetClass !== 'string' || !params.targetClass || params.targetClass.length > 1024)
    || typeof params.planHash !== 'string' || !/^[a-f0-9]{64}$/u.test(params.planHash)
    || !position || typeof position.line !== 'number' || typeof position.character !== 'number') return false;
  const plan = await checkedMoveMember(document, position as { line: number; character: number },
    params.targetClass, () => token.isCancellationRequested);
  const valid = Boolean(plan && plan.phpCompanion.moveMember.planHash === params.planHash);
  // Test-only response latency after the genuine replan and verification complete.
  // A document can change in the editor before a previously valid reply arrives.
  if (testPauseNextQueries.has('moveMemberValidationResult')) await pauseTestQuery('moveMemberValidationResult');
  return valid;
});

connection.onRequest('phpCompanion/addMethodParameter', async (params: {
  textDocument?: { uri?: unknown }; position?: unknown; name?: unknown; type?: unknown; value?: unknown;
}, token) => {
  const uri = params.textDocument?.uri;
  const document = typeof uri === 'string' ? documents.get(uri) : undefined;
  const root = typeof uri === 'string' ? rootForUri(uri) : undefined;
  if (!document || !root || !params.position || typeof params.name !== 'string' || typeof params.type !== 'string'
    || typeof params.value !== 'string' || token.isCancellationRequested
    || !await ensureProjectCompleteRoot(root, () => token.isCancellationRequested)) return null;
  const workspace = await semanticForUri(uri as string);
  if (!await refreshRefactorDiskSources(workspace, root, () => token.isCancellationRequested, 'parameterDiskRefresh')
    || documents.get(uri as string)?.version !== document.version) return null;
  const plan = workspace.addMethodParameter(uri as string, document.offsetAt(params.position as { line: number; character: number }),
    params.name, params.type, params.value);
  if (!plan || token.isCancellationRequested) return null;
  const uris = [...new Set(plan.edits.map((edit) => edit.uri))];
  const sources = new Map<string, string>();
  const snapshots = uris.flatMap((target) => {
    const source = documents.get(target)?.getText() ?? workspace.source(target);
    if (source === undefined) return [];
    sources.set(target, source);
    return [{ uri: target, version: documents.get(target)?.version ?? null, length: source.length }];
  });
  if (snapshots.length !== uris.length) return null;
  const editPlan = createEditPlan(`Add parameter $${plan.parameter}`, snapshots, plan.edits);
  const changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>> = {};
  for (const edit of editPlan.textEdits) {
    const source = sources.get(edit.uri)!;
    const target = documents.get(edit.uri) ?? TextDocument.create(edit.uri, 'php', 0, source);
    (changes[edit.uri] ??= []).push({ range: { start: target.positionAt(edit.start), end: target.positionAt(edit.end) }, newText: edit.newText });
  }
  return { changes, phpCompanion: { sourceHashes: Object.fromEntries([...sources].map(([target, source]) =>
    [target, createHash('sha256').update(source).digest('hex')])), workspaceMethodFamily: plan.scope === 'workspace-method-family' } };
});

connection.onRequest('phpCompanion/removeMethodParameter', async (params: {
  textDocument?: { uri?: unknown }; position?: unknown;
}, token) => {
  const uri = params.textDocument?.uri;
  const document = typeof uri === 'string' ? documents.get(uri) : undefined;
  const root = typeof uri === 'string' ? rootForUri(uri) : undefined;
  if (!document || !root || !params.position || token.isCancellationRequested
    || !await ensureProjectCompleteRoot(root, () => token.isCancellationRequested)) return null;
  const workspace = await semanticForUri(uri as string);
  if (!await refreshRefactorDiskSources(workspace, root, () => token.isCancellationRequested, 'parameterDiskRefresh')
    || documents.get(uri as string)?.version !== document.version) return null;
  const plan = workspace.removeMethodParameter(uri as string, document.offsetAt(params.position as { line: number; character: number }));
  if (!plan || token.isCancellationRequested) return null;
  const uris = [...new Set(plan.edits.map((edit) => edit.uri))];
  const sources = new Map<string, string>();
  const snapshots = uris.flatMap((target) => {
    const source = documents.get(target)?.getText() ?? workspace.source(target);
    if (source === undefined) return [];
    sources.set(target, source);
    return [{ uri: target, version: documents.get(target)?.version ?? null, length: source.length }];
  });
  if (snapshots.length !== uris.length) return null;
  const editPlan = createEditPlan(`Remove parameter $${plan.parameter}`, snapshots, plan.edits);
  const changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>> = {};
  for (const edit of editPlan.textEdits) {
    const source = sources.get(edit.uri)!;
    const target = documents.get(edit.uri) ?? TextDocument.create(edit.uri, 'php', 0, source);
    (changes[edit.uri] ??= []).push({ range: { start: target.positionAt(edit.start), end: target.positionAt(edit.end) }, newText: edit.newText });
  }
  return { changes, phpCompanion: { sourceHashes: Object.fromEntries([...sources].map(([target, source]) =>
    [target, createHash('sha256').update(source).digest('hex')])), workspaceMethodFamily: plan.scope === 'workspace-method-family' } };
});

connection.onRequest('phpCompanion/methodParameterOrder', async (params: { textDocument?: { uri?: unknown }; position?: unknown }) => {
  const uri = params.textDocument?.uri; const document = typeof uri === 'string' ? documents.get(uri) : undefined;
  if (!document || !params.position) return null;
  const workspace = await semanticForUri(uri as string);
  return workspace.methodParameterOrder(uri as string, document.offsetAt(params.position as { line: number; character: number })) ?? null;
});

connection.onRequest('phpCompanion/reorderMethodParameters', async (params: {
  textDocument?: { uri?: unknown }; position?: unknown; targetIndex?: unknown;
}, token) => {
  const uri = params.textDocument?.uri;
  const document = typeof uri === 'string' ? documents.get(uri) : undefined;
  const root = typeof uri === 'string' ? rootForUri(uri) : undefined;
  if (!document || !root || !params.position || !Number.isInteger(params.targetIndex) || token.isCancellationRequested
    || !await ensureProjectCompleteRoot(root, () => token.isCancellationRequested)) return null;
  const workspace = await semanticForUri(uri as string);
  if (!await refreshRefactorDiskSources(workspace, root, () => token.isCancellationRequested, 'parameterDiskRefresh')
    || documents.get(uri as string)?.version !== document.version) return null;
  const plan = workspace.reorderMethodParameters(uri as string, document.offsetAt(params.position as { line: number; character: number }), params.targetIndex as number);
  if (!plan || token.isCancellationRequested) return null;
  const uris = [...new Set(plan.edits.map((edit) => edit.uri))];
  const sources = new Map<string, string>();
  const snapshots = uris.flatMap((target) => {
    const source = documents.get(target)?.getText() ?? workspace.source(target);
    if (source === undefined) return [];
    sources.set(target, source);
    return [{ uri: target, version: documents.get(target)?.version ?? null, length: source.length }];
  });
  if (snapshots.length !== uris.length) return null;
  const editPlan = createEditPlan(`Move parameter $${plan.parameter}`, snapshots, plan.edits);
  const changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>> = {};
  for (const edit of editPlan.textEdits) {
    const source = sources.get(edit.uri)!;
    const target = documents.get(edit.uri) ?? TextDocument.create(edit.uri, 'php', 0, source);
    (changes[edit.uri] ??= []).push({ range: { start: target.positionAt(edit.start), end: target.positionAt(edit.end) }, newText: edit.newText });
  }
  return { changes, phpCompanion: { sourceHashes: Object.fromEntries([...sources].map(([target, source]) =>
    [target, createHash('sha256').update(source).digest('hex')])), workspaceMethodFamily: plan.scope === 'workspace-method-family' } };
});

connection.onRequest('phpCompanion/copyTypeSymbols', async (params: { textDocument?: { uri?: unknown }; ranges?: unknown }, token) => {
  const uri = params.textDocument?.uri; const document = typeof uri === 'string' ? documents.get(uri) : undefined; const root = typeof uri === 'string' ? rootForUri(uri) : undefined;
  if (!document || !root || !Array.isArray(params.ranges) || params.ranges.length > 128 || token.isCancellationRequested) return [];
  if (!await ensureProjectCompleteRoot(root, () => token.isCancellationRequested)) { recordTestQueryDuration('copyImportProjectIncomplete', testMode ? performance.now() : 0); return []; }
  const ranges = params.ranges.flatMap((range): Array<{ start: number; end: number }> => {
    if (!range || typeof range !== 'object' || !('start' in range) || !('end' in range)) return [];
    return [{ start: document.offsetAt(range.start as { line: number; character: number }), end: document.offsetAt(range.end as { line: number; character: number }) }];
  });
  const workspace = await semanticForUri(uri as string);
  const symbols = workspace.typeCopySymbols(uri as string, ranges);
  if (!symbols.length) { recordTestQueryDuration('copyImportMissingSymbols', testMode ? performance.now() : 0); return []; }
  const names = new Set(symbols.map(symbol => symbol.fqcn.slice(symbol.fqcn.lastIndexOf('\\') + 1).toLowerCase()));
  let copied: ReturnType<SemanticWorkspace['typeCopySymbols']> = [];
  if (!await refreshRefactorDiskSources(workspace, root, () => token.isCancellationRequested, 'importDiskRefresh', names, () => {
      copied = workspace.typeCopySymbols(uri as string, ranges).filter(symbol => canonicalTypeDeclaration(workspace, root, symbol.fqcn));
      if (testMode && !copied.length) testCopyImportEvidence = {
        symbols: workspace.typeCopySymbols(uri as string, ranges),
        declarations: [...names].flatMap(name => workspace.typeDeclarationsNamed(name)),
        sources: symbols.flatMap(symbol => resolvePsr4Class(symbol.fqcn, projectMappingsByRoot.get(root) ?? []))
          .map(path => ({ path, stamp: verifiedDiskSources.get(workspace)?.get(path),
            source: workspace.source(indexedUriForPath(root, path)), state: workspace.implementationState(indexedUriForPath(root, path)) })),
      };
    })
    || documents.get(uri as string)?.version !== document.version) { recordTestQueryDuration('copyImportRefreshRejected', testMode ? performance.now() : 0); return []; }
  if (testPauseNextQueries.has('copyVerifiedSource')) await pauseTestQuery('copyVerifiedSource');
  if (!copied.length) recordTestQueryDuration('copyImportMissingDeclaration', testMode ? performance.now() : 0);
  return copied;
});

connection.onRequest('phpCompanion/planTypeImports', async (params: { textDocument?: { uri?: unknown }; position?: unknown; symbols?: unknown }, token) => {
  const uri = params.textDocument?.uri; const document = typeof uri === 'string' ? documents.get(uri) : undefined; const root = typeof uri === 'string' ? rootForUri(uri) : undefined;
  if (!document || !root || !params.position || !Array.isArray(params.symbols) || !params.symbols.length || params.symbols.length > 128
    || token.isCancellationRequested || !await ensureProjectCompleteRoot(root, () => token.isCancellationRequested)) return null;
  const symbols = params.symbols.flatMap((symbol): Array<{ fqcn: string; sourceAlias: string; alias?: string }> => {
    if (!symbol || typeof symbol !== 'object' || !('fqcn' in symbol) || typeof symbol.fqcn !== 'string'
      || !('sourceAlias' in symbol) || typeof symbol.sourceAlias !== 'string'
      || ('alias' in symbol && symbol.alias !== undefined && typeof symbol.alias !== 'string')) return [];
    return [{ fqcn: symbol.fqcn, sourceAlias: symbol.sourceAlias, ...('alias' in symbol && typeof symbol.alias === 'string' ? { alias: symbol.alias } : {}) }];
  });
  if (symbols.length !== params.symbols.length) return null;
  const workspace = await semanticForUri(uri as string);
  const names = new Set(symbols.map(symbol => symbol.fqcn.slice(symbol.fqcn.lastIndexOf('\\') + 1).toLowerCase()));
  const verified: { plan?: ReturnType<SemanticWorkspace['planTypeImports']> } = {};
  if (!await refreshRefactorDiskSources(workspace, root, () => token.isCancellationRequested, 'importDiskRefresh', names, () => {
      if (symbols.every(symbol => canonicalTypeDeclaration(workspace, root, symbol.fqcn)))
        verified.plan = workspace.planTypeImports(uri as string, document.offsetAt(params.position as { line: number; character: number }), symbols);
    })
    || documents.get(uri as string)?.version !== document.version) return null;
  const plan = verified.plan; if (!plan) return null;
  const edit = plan.text ? createEditPlan('Add pasted type imports', [{ uri: uri as string, version: document.version, length: document.getText().length }], [
    { uri: uri as string, start: plan.offset, end: plan.offset, newText: plan.text },
  ]) : undefined;
  const result = { replacements: plan.replacements, conflict: plan.conflict,
    edit: edit ? { changes: { [uri as string]: edit.textEdits.map((item) => ({ range: { start: document.positionAt(item.start), end: document.positionAt(item.end) }, newText: item.newText })) } } : undefined };
  if (testPauseNextQueries.has('planTypeImports')) await pauseTestQuery('planTypeImports');
  return result;
});

connection.onRequest('phpCompanion/unresolvedTypeNames', async (params: { textDocument?: { uri?: unknown } }, token) => {
  const uri = params.textDocument?.uri; const document = typeof uri === 'string' ? documents.get(uri) : undefined; const root = typeof uri === 'string' ? rootForUri(uri) : undefined;
  if (!document || !root || token.isCancellationRequested || !await ensureProjectCompleteRoot(root, () => token.isCancellationRequested)) return [];
  const workspace = await semanticForUri(uri as string);
  const names = new Set(workspace.typeCopySymbols(uri as string, [{ start: 0, end: document.getText().length }])
    .map(symbol => symbol.fqcn.slice(symbol.fqcn.lastIndexOf('\\') + 1).toLowerCase()));
  let unresolved: ReturnType<SemanticWorkspace['unresolvedTypeNames']> = [];
  if (!await refreshRefactorDiskSources(workspace, root, () => token.isCancellationRequested, 'importDiskRefresh', names, () => { unresolved = workspace.unresolvedTypeNames(uri as string); })
    || documents.get(uri as string)?.version !== document.version) return [];
  return unresolved.map((item) => ({ name: item.name, position: document.positionAt(item.start) }));
});

async function fileOperationDestinationAvailable(oldPath: string, newPath: string): Promise<boolean> {
  try { await lstat(newPath); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
  if (resolve(oldPath).toLowerCase() !== resolve(newPath).toLowerCase()) return false;
  // A lookup under another spelling may resolve to the source on an
  // insensitive filesystem. An independent exact destination is occupied.
  const entries = await readdir(dirname(oldPath)).catch(() => undefined);
  return Boolean(entries?.includes(basename(oldPath)) && !entries.includes(basename(newPath)));
}

connection.onRequest('phpCompanion/planSafeMove', async (params: { moves?: unknown; includeFileOperations?: unknown; requireCompleteIndex?: unknown }, token) => {
  if (!Array.isArray(params.moves) || !params.moves.length || params.moves.length > 128 || token.isCancellationRequested) return { error: 'Safe Move requires between 1 and 128 PHP files.' };
  const moves = params.moves.flatMap((move): Array<{ oldUri: string; newUri: string; source?: string }> => {
    if (!move || typeof move !== 'object' || !('oldUri' in move) || typeof move.oldUri !== 'string'
      || !('newUri' in move) || typeof move.newUri !== 'string'
      || ('source' in move && typeof move.source !== 'string')) return [];
    return [{ oldUri: move.oldUri, newUri: move.newUri, ...('source' in move ? { source: move.source as string } : {}) }];
  });
  if (moves.length !== params.moves.length) return { error: 'Safe Move received an invalid file pair.' };
  const root = rootForUri(moves[0]!.oldUri);
  if (!root || moves.some((move) => rootForUri(move.oldUri) !== root || rootForUri(move.newUri) !== root)) {
    return { error: 'Safe Move requires every source and destination to belong to the same Composer project.' };
  }
  // Capture the source and destination state before completing a potentially
  // slow project index. VS Code can finish an Explorer rename while another
  // will-rename participant is still running, so the old path is not a stable
  // source of truth after the first await in this request.
  const capturedMoves: Array<{ oldUri: string; newUri: string; oldPath: string; newPath: string; source: string; open: boolean }> = [];
  for (const move of moves) {
    const oldPath = pathForUri(move.oldUri); const newPath = pathForUri(move.newUri);
    if (!oldPath || !newPath || !oldPath.toLowerCase().endsWith('.php') || !newPath.toLowerCase().endsWith('.php')) return { error: 'Safe Move only supports PHP files with filesystem-backed URIs.' };
    const document = documents.get(move.oldUri);
    let diskSource: string | undefined;
    try { diskSource = await readFile(oldPath, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || move.source === undefined) return { error: `Cannot move ${oldPath}: source file is unavailable.` };
    }
    const source = move.source ?? document?.getText() ?? diskSource;
    if (source === undefined) return { error: `Cannot move ${oldPath}: source file is unavailable.` };
    if (diskSource !== undefined && source !== diskSource && document?.getText() !== source) {
      return { error: `Cannot move PHP types: source snapshot for ${oldPath} is stale.` };
    }
    if (params.includeFileOperations !== false && !await fileOperationDestinationAvailable(oldPath, newPath)) {
      return { error: `Cannot move ${oldPath}: destination is occupied or unavailable.` };
    }
    capturedMoves.push({ oldUri: move.oldUri, newUri: move.newUri, oldPath, newPath, source, open: Boolean(document) });
  }
  const moveEventDeadline = Date.now() + 120_000;
  for (const move of capturedMoves) {
    plannedSafeMovePaths.set(filesystemPathKey(move.oldPath), moveEventDeadline);
    plannedSafeMovePaths.set(filesystemPathKey(move.newPath), moveEventDeadline);
  }
  if (indexingMode === 'off') return { error: 'Safe Move requires project indexing to be enabled.' };
  const workspace = await semanticForRoot(root);
  const project = await composerProjectForRoot(root); const mappings = project ? allPsr4Mappings(project) : [];
  projectMappingsByRoot.set(root, mappings);
  if (!await refreshRefactorDiskSources(workspace, root, () => token.isCancellationRequested, 'safeMoveDiskRefresh')) {
    return { error: 'Safe Move source scan was incomplete or changed; retry the move.' };
  }
  for (const document of documents.all().filter((candidate) => rootForUri(candidate.uri) === root && candidate.languageId === 'php')) {
    workspace.update(document.uri, document.getText(), true);
  }
  const semanticMoves: Array<{ oldUri: string; newUri: string; newNamespace: string }> = [];
  for (const move of capturedMoves) {
    if (move.oldUri !== move.newUri) workspace.remove(move.newUri);
    workspace.update(move.oldUri, move.source, move.open);
    const { oldPath, newPath } = move;
    const declarations = workspace.workspaceTypes().filter((item) => item.uri === move.oldUri);
    if (!declarations.length || declarations.some((declaration) => !resolvePsr4Class(declaration.fqcn, mappings).some((candidate) => resolve(candidate) === resolve(oldPath)))) {
      return { error: `Cannot move ${oldPath}: its declarations do not match Composer PSR-4 paths.` };
    }
    const sourceMappings = mappings.filter((mapping) => declarations.every((declaration) =>
      resolvePsr4Class(declaration.fqcn, [mapping]).some((candidate) => resolve(candidate) === resolve(oldPath))));
    const preferredNamespaces = resolvePsr4Namespaces(newPath, sourceMappings);
    const namespaces = preferredNamespaces.length ? preferredNamespaces : resolvePsr4Namespaces(newPath, mappings);
    if (namespaces.length !== 1) return { error: `Cannot move ${newPath}: destination does not resolve to one Composer PSR-4 namespace.` };
    semanticMoves.push({ ...move, newNamespace: namespaces[0]! });
  }
  const result = workspace.planTypeMoves(semanticMoves); if (!result.plan) return { error: result.error };
  const originalUri = new Map(moves.map((move) => [move.newUri, move.oldUri]));
  const planningSources = new Map(result.plan.touchedSourceUris.map((uri) => [uri, workspace.source(uri)]));
  const capturedSourceUris = new Set(capturedMoves.map((move) => move.oldUri));
  for (const uri of result.plan.touchedSourceUris) {
    const source = planningSources.get(uri); const path = pathForUri(uri);
    if (source === undefined || !path) return { error: `Safe Move is missing the current source for ${uri}.` };
    if (capturedSourceUris.has(uri)) continue;
    const open = documents.get(uri);
    if (open?.getText() === source) continue;
    try {
      if (await readFile(path, 'utf8') !== source) return { error: `Cannot move PHP types: save related file ${path} first.` };
    } catch { return { error: `Cannot move PHP types: related file ${path} is unavailable.` }; }
  }
  const editedUris = [...new Set(result.plan.edits.map((edit) => edit.uri))];
  const snapshots = editedUris.flatMap((uri) => {
    const sourceUri = originalUri.get(uri) ?? uri; const source = planningSources.get(sourceUri);
    return source === undefined ? [] : [{ uri, version: originalUri.has(uri) ? null : documents.get(uri)?.version ?? null, length: source.length }];
  });
  if (snapshots.length !== editedUris.length) return { error: 'Safe Move could not create complete source snapshots.' };
  try {
    const plan = createEditPlan('Move PHP types', snapshots, result.plan.edits,
      params.includeFileOperations === false ? [] : moves.map((move) => ({ kind: 'rename' as const, oldUri: move.oldUri, newUri: move.newUri })));
    const changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>> = {};
    for (const edit of plan.textEdits) {
      const sourceUri = originalUri.get(edit.uri) ?? edit.uri; const source = planningSources.get(sourceUri); if (source === undefined) return { error: `Safe Move is missing ${sourceUri}.` };
      const target = TextDocument.create(edit.uri, 'php', 0, source);
      (changes[edit.uri] ??= []).push({ range: { start: target.positionAt(edit.start), end: target.positionAt(edit.end) }, newText: edit.newText });
    }
    const edit = plan.fileOperations.length ? { documentChanges: [
      ...plan.fileOperations.map((operation) => operation.kind === 'rename'
        ? { kind: 'rename' as const, oldUri: operation.oldUri, newUri: operation.newUri, options: { overwrite: false } }
        : operation),
      ...Object.entries(changes).map(([uri, edits]) => ({ textDocument: { uri, version: null }, edits })),
    ] } : { changes };
    return { edit, sources: Object.fromEntries(editedUris.map((uri) => [originalUri.get(uri) ?? uri, planningSources.get(originalUri.get(uri) ?? uri)!])), declarations: result.plan.declarations, reconciliation: semanticMoves.map((move) => ({
      oldUri: move.oldUri, newUri: move.newUri, newNamespace: move.newNamespace, sourceUris: result.plan!.touchedSourceUris,
      declarations: result.plan!.declarations.filter((item) => item.oldUri === move.oldUri).map(({ oldFqcn, newFqcn }) => ({ oldFqcn, newFqcn })),
    })) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
});

connection.onRequest('phpCompanion/reconcileSafeMove', async (params: { moves?: unknown }, token) => {
  if (!Array.isArray(params.moves) || !params.moves.length || params.moves.length > 128 || token.isCancellationRequested) return { error: 'Safe Move reconciliation requires between 1 and 128 PHP files.' };
  const moves = params.moves.flatMap((move): Array<{ oldUri: string; newUri: string; newNamespace: string; sourceUris: string[]; declarations: Array<{ oldFqcn: string; newFqcn: string }> }> => {
    if (!move || typeof move !== 'object' || !('oldUri' in move) || typeof move.oldUri !== 'string'
      || !('newUri' in move) || typeof move.newUri !== 'string' || !('newNamespace' in move) || typeof move.newNamespace !== 'string'
      || !('sourceUris' in move) || !Array.isArray(move.sourceUris) || !move.sourceUris.every((uri: unknown): uri is string => typeof uri === 'string')
      || !('declarations' in move) || !Array.isArray(move.declarations)) return [];
    const declarations = move.declarations.flatMap((item: unknown): Array<{ oldFqcn: string; newFqcn: string }> => item && typeof item === 'object'
      && 'oldFqcn' in item && typeof item.oldFqcn === 'string' && 'newFqcn' in item && typeof item.newFqcn === 'string'
      ? [{ oldFqcn: item.oldFqcn, newFqcn: item.newFqcn }] : []);
    return declarations.length === move.declarations.length ? [{ oldUri: move.oldUri, newUri: move.newUri, newNamespace: move.newNamespace, sourceUris: move.sourceUris, declarations }] : [];
  });
  if (moves.length !== params.moves.length) return { error: 'Safe Move reconciliation received invalid declaration identities.' };
  const root = rootForUri(moves[0]!.newUri);
  if (!root || moves.some((move) => rootForUri(move.newUri) !== root)) return { error: 'Safe Move reconciliation requires one Composer project.' };
  const workspace = await semanticForRoot(root);
  const movedUri = (sourceUri: string): string | undefined => {
    const sourcePath = pathForUri(sourceUri);
    if (!sourcePath) return undefined;
    return moves.find((move) => sameFilesystemPath(pathForUri(move.oldUri), sourcePath))?.newUri;
  };
  const sourceUris = [...new Set(moves.flatMap((move) => move.sourceUris))];
  // The drive-letter casing in VS Code file-operation URIs can differ from the
  // URI produced while indexing on Windows. Match filesystem identities before
  // removing and remapping the old semantic entry.
  for (const sourceUri of sourceUris) if (movedUri(sourceUri)) workspace.remove(sourceUri);
  for (const move of moves) workspace.remove(move.oldUri);
  for (const sourceUri of sourceUris) {
    if (token.isCancellationRequested) return { error: 'Safe Move reconciliation was cancelled.' };
    const uri = movedUri(sourceUri) ?? sourceUri; const path = pathForUri(uri);
    if (!path) return { error: `Safe Move reconciliation cannot read ${uri}.` };
    const document = documents.all().find((candidate) => sameFilesystemPath(pathForUri(candidate.uri), path));
    try { workspace.update(uri, document?.getText() ?? await readFile(path, 'utf8'), Boolean(document)); }
    catch { return { error: `Safe Move reconciliation cannot read ${path}.` }; }
  }
  const result = workspace.planTypeMoveReconciliation(moves);
  if (!result.plan) return { error: result.error };
  const uris = [...new Set(result.plan.edits.map((edit) => edit.uri))];
  const snapshots = uris.flatMap((uri) => { const source = workspace.source(uri); return source === undefined ? [] : [{ uri, version: documents.get(uri)?.version ?? null, length: source.length }]; });
  if (snapshots.length !== uris.length) return { error: 'Safe Move reconciliation could not create complete source snapshots.' };
  try {
    const plan = createEditPlan('Reconcile moved PHP types', snapshots, result.plan.edits); const changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>> = {};
    for (const edit of plan.textEdits) {
      const source = workspace.source(edit.uri); if (source === undefined) return { error: `Safe Move reconciliation is missing ${edit.uri}.` };
      // Offsets and positions must use the same semantic snapshot.
      const target = TextDocument.create(edit.uri, 'php', 0, source);
      (changes[edit.uri] ??= []).push({ range: { start: target.positionAt(edit.start), end: target.positionAt(edit.end) }, newText: edit.newText });
    }
    return { edit: { changes }, sources: Object.fromEntries(uris.map((uri) => [uri, workspace.source(uri)!])) };
  } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
});

connection.onDidChangeConfiguration(async ({ settings }) => {
  const phpCompanion = (settings as { phpCompanion?: { diagnostics?: { disabledCodes?: unknown; severity?: unknown }; semanticProviders?: unknown; routeProviders?: unknown } } | undefined)?.phpCompanion;
  const previousDiagnostics = JSON.stringify({ disabled: [...disabledDiagnosticCodes].sort(), severity: [...diagnosticSeverityOverrides].sort(([left], [right]) => left.localeCompare(right)) });
  const previousRouteProviders = JSON.stringify(routeProviders);
  setDisabledDiagnosticCodes(phpCompanion?.diagnostics?.disabledCodes);
  setDiagnosticSeverityOverrides(phpCompanion?.diagnostics?.severity);
  setConfiguredRouteProviders(phpCompanion?.routeProviders);
  const diagnosticsChanged = previousDiagnostics !== JSON.stringify({ disabled: [...disabledDiagnosticCodes].sort(), severity: [...diagnosticSeverityOverrides].sort(([left], [right]) => left.localeCompare(right)) });
  const routeProvidersChanged = previousRouteProviders !== JSON.stringify(routeProviders);
  const previousProviders = JSON.stringify(semanticProviders);
  await enqueueSemanticProviderChange(() => setConfiguredSemanticProviders(phpCompanion?.semanticProviders));
  const providersChanged = previousProviders !== JSON.stringify(semanticProviders);
  if ((routeProvidersChanged || diagnosticsChanged) && !providersChanged) await Promise.all(documents.all().filter((document) => document.languageId === 'php').map((document) => publishDocumentDiagnostics(document)));
});

const pendingFiles = new PendingChanges<{ uri: string; root: string }>();
const pendingRoots = new Set<string>();
const scanFilesByRoot = new Map<string, Set<string>>();
async function applyPendingFiles(containerRefreshRoots = new Set<string>()): Promise<void> {
  const controllerScopesByRoot = new Map<string, Array<{ uri: string; source: string; snapshotVersion: string }>>();
  const completedByRoot = new Map<string, string[]>();
  await pendingFiles.drain(async (_key, { uri, root }) => {
    const path = pathForUri(uri); if (!path) return;
    const workspace = await semanticForRoot(root);
    let source: string | undefined;
    try { source = await readFile(path, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        connection.console.warn(`[index:delta] unavailable uri=${uri}: ${error instanceof Error ? error.message : String(error)}`);
      }
      // An unavailable disk source must not poison the coalesced watcher queue.
      // Remove its old facts below, or retain a current open buffer if present.
    }
    const currentRoot = rootForUri(uri);
    if (!currentRoot) return;
    if (currentRoot !== root) {
      pendingFiles.set(_key, { uri: indexedUriForPath(currentRoot, path), root: currentRoot });
      return;
    }
    const physicalPath = indexingMode === 'onDemand' ? await physicalFilesystemPath(path) : undefined;
    const samePhysicalFile = async (candidateUri: string): Promise<boolean> => {
      const candidatePath = pathForUri(candidateUri);
      if (!candidatePath) return false;
      if (sameFilesystemPath(candidatePath, path)) return true;
      if (!physicalPath || basename(candidatePath).toLowerCase() !== basename(path).toLowerCase()) return false;
      const candidatePhysical = await physicalFilesystemPath(candidatePath);
      return Boolean(candidatePhysical && filesystemPathKey(candidatePhysical) === filesystemPathKey(physicalPath));
    };
    // Recheck after I/O: didOpen/didChange may have arrived during the read.
    const matchingOpen: TextDocument[] = [];
    for (const document of documents.all()) if (await samePhysicalFile(document.uri)) matchingOpen.push(document);
    matchingOpen.sort((left, right) => (openContentSequences.get(right.uri) ?? 0) - (openContentSequences.get(left.uri) ?? 0));
    const open = matchingOpen[0];
    const targetUri = open?.uri ?? uri;
    const previousSource = workspace.source(targetUri);
    const aliasUris: string[] = [];
    if (physicalPath) for (const aliasUri of workspace.documentUris()) {
      if (aliasUri === targetUri) continue;
      const aliasPath = pathForUri(aliasUri);
      if (!aliasPath || basename(aliasPath).toLowerCase() !== basename(path).toLowerCase()
        || !await samePhysicalFile(aliasUri)) continue;
      aliasUris.push(aliasUri);
    }
    const finalRoot = rootForUri(uri);
    if (finalRoot !== root) {
      if (finalRoot) pendingFiles.set(_key, { uri: indexedUriForPath(finalRoot, path), root: finalRoot });
      return;
    }
    source = (open && documents.get(open.uri))?.getText() ?? source;
    for (const aliasUri of aliasUris) {
      retainedClosedDocumentsByRoot.get(root)?.delete(aliasUri);
      indexedUrisByRoot.get(root)?.delete(aliasUri);
      projectIndexedUrisByRoot.get(root)?.delete(aliasUri);
      scanFilesByRoot.get(root)?.delete(aliasUri);
      workspace.remove(aliasUri);
      interopContextsByRoot.get(root)?.delete(aliasUri);
      removeDoctrineDocument(root, aliasUri, workspace);
    }
    retainedClosedDocumentsByRoot.get(root)?.delete(targetUri);
    if (source === undefined) {
      workspace.remove(targetUri); scanFilesByRoot.get(root)?.delete(targetUri); indexedUrisByRoot.get(root)?.delete(targetUri); projectIndexedUrisByRoot.get(root)?.delete(targetUri);
      interopContextsByRoot.get(root)?.delete(targetUri); externalSymfonyEventsByRoot.delete(root); removeDoctrineDocument(root, targetUri, workspace);
      containerRefreshRoots.add(root);
      if (indexingMode === 'onDemand') scheduleRelatedOpenDiagnostics(root, targetUri);
    } else {
      const update = workspace.update(targetUri, source, Boolean(open)); scanFilesByRoot.get(root)?.add(targetUri);
      const indexed = indexedUrisByRoot.get(root) ?? new Set<string>(); indexed.add(targetUri); indexedUrisByRoot.set(root, indexed);
      if (update.kind !== 'none') {
        externalSymfonyEventsByRoot.delete(root);
        const scopes = controllerScopesByRoot.get(root) ?? [];
        scopes.push({ uri: targetUri, source, snapshotVersion: String(indexingGeneration) });
        controllerScopesByRoot.set(root, scopes);
      }
      if (update.kind === 'declaration') {
        containerRefreshRoots.add(root); await refreshDoctrineDocument(root, targetUri, source, workspace);
        if (indexingMode === 'onDemand') scheduleRelatedOpenDiagnostics(root, targetUri,
          [...update.changedTypes, ...update.changedCallables]);
      }
    }
    const composerFunctionFile = (await composerProjectForRoot(root))?.files.some((file) => sameFilesystemPath(file, path));
    if (previousSource !== source && (composerFunctionFile
      || mayDeclareCompactFunction(previousSource ?? '') || mayDeclareCompactFunction(source ?? ''))) {
      const scopes = controllerScopesByRoot.get(root) ?? [];
      const included = new Set(scopes.map((scope) => scope.uri));
      for (const controllerUri of interopContextsByRoot.get(root)?.keys() ?? []) {
        if (controllerUri === targetUri || included.has(controllerUri)) continue;
        const controllerSource = workspace.source(controllerUri);
        if (!controllerSource || !/render|template/i.test(controllerSource)) continue;
        scopes.push({ uri: controllerUri, source: controllerSource, snapshotVersion: String(documents.get(controllerUri)?.version ?? indexingGeneration) });
        included.add(controllerUri);
      }
      if (scopes.length) controllerScopesByRoot.set(root, scopes);
    }
    const completed = completedByRoot.get(root) ?? []; completed.push(uri); completedByRoot.set(root, completed);
  });
  for (const [root, scopes] of controllerScopesByRoot) {
    if (await runControllerContextProvider(root, indexingGeneration, await semanticForRoot(root), () => true, scopes)) {
      connection.sendNotification('phpCompanion/interop/invalidated', { protocolVersion: INTEROP_PROTOCOL_VERSION,
        projectId: indexedUriForPath(root, root), snapshotVersion: String(indexingGeneration), changedUris: scopes.map((scope) => scope.uri) });
    }
  }
  for (const root of containerRefreshRoots) {
    if (projectCompleteRoots.has(root)) await refreshSymfonyContainerFacts(root, indexingGeneration, await semanticForRoot(root), () => true);
  }
  for (const uris of completedByRoot.values()) for (const uri of uris) connection.console.info(`[index:delta] complete uri=${uri}`);
}
async function isUnchangedKnownClosedPhpFile(root: string, uri: string, path: string): Promise<boolean> {
  if (activeIndexing) return false;
  const hasPossibleOpenAlias = (): boolean => documents.all().some((document) => {
    const openedPath = pathForUri(document.uri);
    return Boolean(openedPath && basename(openedPath).toLowerCase() === basename(path).toLowerCase());
  });
  if (hasPossibleOpenAlias()) return false;
  const workspacePromise = semanticWorkspaces.get(`root:${root}`);
  const workspace = await workspacePromise;
  const targetUri = workspace?.source(uri) !== undefined ? uri : indexedUriForPath(root, path);
  const previous = workspace?.source(targetUri);
  if (!workspace || previous === undefined) return false;
  try {
    const metadata = await stat(path);
    if (!metadata.isFile() || metadata.size > indexLimits.maxFileSizeBytes) return false;
    const physicalPath = await physicalFilesystemPath(path);
    if (!physicalPath || !sameFilesystemPath(physicalPath, path)) return false;
    const current = await readFile(path);
    return current.equals(Buffer.from(previous, 'utf8')) && workspace.source(targetUri) === previous
      && semanticWorkspaces.get(`root:${root}`) === workspacePromise
      && rootForUri(uri) === root && !activeIndexing && !hasPossibleOpenAlias();
  } catch { return false; }
}

async function processWatchedFileChanges(changes: readonly { uri: string; type: number }[]): Promise<void> {
  const changedComposerPaths: string[] = [];
  const containerRefreshRoots = new Set<string>();
  for (const change of changes) {
    const path = pathForUri(change.uri); if (!path) continue;
    const root = rootForUri(change.uri);
    if (root && workspaceIndexExclusions.size && path.toLowerCase().endsWith('.php')
      && !isPlannedSafeMovePath(path) && !affectsSymfonyContainerProvider(root, path) && !isSymfonyServiceConfig(root, path)) {
      const project = await composerProjectForRoot(root);
      if (project && isWorkspaceIndexPathExcluded(project, workspaceAliasPath(path))) {
        const uri = indexedUriForPath(root, path);
        if (!documents.get(change.uri) && !documents.get(uri)) {
          const workspace = await semanticWorkspaces.get(`root:${root}`);
          if (workspace?.source(uri) !== undefined) {
            workspace?.remove(uri);
            indexedUrisByRoot.get(root)?.delete(uri);
            invalidateCandidates(uri);
          }
        }
        continue;
      }
    }
    if (root && change.type === 2 && path.toLowerCase().endsWith('.php') && !isPlannedSafeMovePath(path)
      && !affectsSymfonyContainerProvider(root, path) && !isSymfonyServiceConfig(root, path)
      && await isUnchangedKnownClosedPhpFile(root, change.uri, path)) {
      connection.console.info(`[index:delta] unchanged uri=${change.uri}`); continue;
    }
    if (root) {
      if (path.toLowerCase().endsWith('.php')) invalidateTypeNameSearch(root);
      invalidateContainerFacts();
      const extension = path.toLowerCase().slice(path.lastIndexOf('.'));
      if (extension !== '.php' || phpPathMayAffectSymfonyRoutes(root, path) || routeProviderPathIsInput(root, path)) invalidateRouteProviderCache(root);
      else {
        const workspace = await semanticWorkspaces.get(`root:${root}`);
        const previousSource = workspace?.source(change.uri) ?? workspace?.source(indexedUriForPath(root, path));
        let currentSource: string | undefined;
        let uncertain = false;
        try { if ((await stat(path)).size <= indexLimits.maxFileSizeBytes) currentSource = await readFile(path, 'utf8'); }
        catch { uncertain = true; }
        if (uncertain || phpSourceMayAffectSymfonyRoutes(previousSource) || phpSourceMayAffectSymfonyRoutes(currentSource)) invalidateRouteProviderCache(root);
      }
    }
    if (basename(path) === 'composer.json' || basename(path) === 'composer.lock') {
      if (!workspaceFolderForPath(workspaceAliasPath(path))) continue;
      invalidateComposerProject(workspaceAliasPath(dirname(path)));
      invalidateCandidates(change.uri); changedComposerPaths.push(path); continue;
    }
    if (!root) continue;
    if (affectsSymfonyContainerProvider(root, path) || isSymfonyServiceConfig(root, path)) {
      containerRefreshRoots.add(root); continue;
    }
    if (!path.toLowerCase().endsWith('.php')) continue;
    const project = await composerProjectForRoot(root);
    if (project && !isPlannedSafeMovePath(path) && !await isProjectAutoloadedPhysicalPath(project, path)) continue;
    // The open buffer is authoritative and the delta below reads it again.
    // A delayed watcher event for a newly opened file must not restart a candidate scan that already includes that buffer.
    if (!documents.all().some((document) => sameFilesystemPath(pathForUri(document.uri), path))) invalidateCandidates(change.uri);
    pendingFiles.set(filesystemPathKey(path), { uri: indexedUriForPath(root, path), root }); pendingRoots.add(root);
  }
  if (changedComposerPaths.length) {
    composerRootChecks.clear();
    // A changed Composer graph needs a fresh scan even if one was already running.
    const running = activeIndexing; if (running) await running;
    await startIndexWorkspace('composer-change', changedComposerPaths);
  } else if (!activeIndexing && (pendingFiles.size || containerRefreshRoots.size)) {
    if (pendingFiles.size) await applyPendingFiles(containerRefreshRoots);
    else for (const root of containerRefreshRoots) await refreshSymfonyContainerFacts(root, indexingGeneration, await semanticForRoot(root), () => true);
    pendingRoots.clear();
  } else if (activeIndexing) {
    for (const root of containerRefreshRoots) await refreshSymfonyContainerFacts(root, indexingGeneration, await semanticForRoot(root), () => true);
  }
}
connection.onDidChangeWatchedFiles(({ changes }) => {
  for (const change of changes) invalidatePhpStormMetadata(change.uri);
  pendingWatchedFileChanges += 1;
  const processing = watchedFileChanges.then(() => processWatchedFileChanges(changes))
    .finally(() => { pendingWatchedFileChanges -= 1; });
  watchedFileChanges = processing.catch(() => undefined);
  return processing;
});

const openingContentVersions = new Map<string, number>();
const documentSourcesByUri = new Map<string, string>();
const openContentSequences = new Map<string, number>();
type OpenSourcePublication = {
  version: number;
  ready: Promise<void>;
  finish: () => void;
  queryUpdates: Map<SemanticWorkspace, { previousSource: string | undefined; update: SemanticUpdateResult }>;
};
const pendingOpenSourcePublications = new Map<string, OpenSourcePublication>();

function combineOpenSourceUpdates(first: SemanticUpdateResult, second: SemanticUpdateResult): SemanticUpdateResult {
  return {
    incremental: first.incremental || second.incremental,
    changedRanges: first.changedRanges + second.changedRanges,
    kind: first.kind === 'declaration' || second.kind === 'declaration' ? 'declaration'
      : first.kind === 'implementation' || second.kind === 'implementation' ? 'implementation' : 'none',
    changedCallables: [...new Set([...first.changedCallables, ...second.changedCallables])].sort(),
    changedTypes: [...new Set([...first.changedTypes, ...second.changedTypes])].sort(),
  };
}

function refreshOpenDocumentSourceForQuery(workspace: SemanticWorkspace, document: TextDocument): void {
  const previousSource = workspace.source(document.uri), source = document.getText();
  if (previousSource === source) return;
  const update = workspace.update(document.uri, source, true);
  const publication = pendingOpenSourcePublications.get(document.uri);
  if (publication?.version !== document.version) return;
  const earlier = publication.queryUpdates.get(workspace);
  // The regular publisher must still refresh dependents and interop after the
  // query consumes this source change. Reapplying identical text yields none.
  publication.queryUpdates.set(workspace, {
    previousSource: earlier ? earlier.previousSource : previousSource,
    update: earlier ? combineOpenSourceUpdates(earlier.update, update) : update,
  });
}

function trackOpenSourcePublication(document: TextDocument, update: (published: () => void) => Promise<void>): Promise<void> {
  if (document.languageId !== 'php') return update(() => {});
  let resolveReady!: () => void;
  const publication: OpenSourcePublication = {
    version: document.version,
    // An abandoned publisher may already have installed source for a query.
    // Keep its unconsumed changes until the current version publishes them.
    queryUpdates: new Map(pendingOpenSourcePublications.get(document.uri)?.queryUpdates),
    ready: new Promise<void>((resolve) => { resolveReady = resolve; }), finish: (): void => {
    resolveReady();
    if (pendingOpenSourcePublications.get(document.uri) === publication) pendingOpenSourcePublications.delete(document.uri);
  } };
  pendingOpenSourcePublications.set(document.uri, publication);
  // TextDocuments fires these event callbacks without awaiting their promises.
  // A restart can cancel semantic setup while the opened document is replayed.
  const paused = testMode && testPauseNextQueries.has('openSourcePublication')
    ? pauseTestQuery('openSourcePublication') : undefined;
  const updating = paused ? paused.then(() => update(publication.finish)) : update(publication.finish);
  // Finish abandoned versions and errors too; a newer edit retains its own barrier.
  return updating.catch((error: unknown) => {
    if (shuttingDown && error instanceof ResponseError && error.code === LSPErrorCodes.RequestCancelled) {
      if (testMode) connection.console.info(`[test-open-publication-cancelled] uri=${document.uri}`);
      return;
    }
    throw error;
  }).finally(publication.finish);
}

async function waitForOpenSourcePublications(token: CancellationToken): Promise<boolean> {
  let subscription: { dispose(): void } | undefined;
  const cancelled = new Promise<void>((resolve) => { subscription = token.onCancellationRequested(resolve); });
  try {
    while (!token.isCancellationRequested && !shuttingDown) {
      const pending = [...pendingOpenSourcePublications.values()];
      if (!pending.length) return true;
      await Promise.race([Promise.all(pending.map((publication) => publication.ready)), cancelled]);
    }
    return false;
  } finally { subscription?.dispose(); }
}
const warnedOpenAliasPairs = new Set<string>();
const localAliasQueryWorkspaces = new Map<string, {
  documentVersion: number; projectRevision: number; projectWorkspace: SemanticWorkspace;
  topologyRevision: number; excludedUris: string; excludedSet: ReadonlySet<string>; workspace: SemanticWorkspace;
}>();
let nextOpenContentSequence = 0;
let openPhysicalTopologyRevision = 0;
function hasPossibleOpenPhysicalAlias(document: TextDocument, root: string): boolean {
  if (indexingMode !== 'onDemand') return false;
  const path = pathForUri(document.uri);
  return Boolean(path && documents.all().some((candidate) => candidate.uri !== document.uri
    && candidate.languageId === 'php' && rootForUri(candidate.uri) === root
    && basename(pathForUri(candidate.uri) ?? '').toLowerCase() === basename(path).toLowerCase()));
}
async function otherOpenPhysicalDocuments(document: TextDocument, root: string): Promise<TextDocument[]> {
  if (!hasPossibleOpenPhysicalAlias(document, root)) return [];
  const path = pathForUri(document.uri);
  const physicalPath = path && await physicalFilesystemPath(path);
  if (!physicalPath) return [];
  const aliases: TextDocument[] = [];
  for (const candidate of documents.all()) {
    if (candidate.uri === document.uri || candidate.languageId !== 'php' || rootForUri(candidate.uri) !== root) continue;
    const candidatePath = pathForUri(candidate.uri);
    if (!candidatePath || basename(candidatePath).toLowerCase() !== basename(path).toLowerCase()) continue;
    const candidatePhysical = await physicalFilesystemPath(candidatePath);
    if (candidatePhysical && filesystemPathKey(candidatePhysical) === filesystemPathKey(physicalPath)) aliases.push(candidate);
  }
  return aliases;
}

async function semanticForOpenQuery(document: TextDocument): Promise<SemanticWorkspace>;
async function semanticForOpenQuery(document: TextDocument, token: CancellationToken): Promise<SemanticWorkspace | undefined>;
async function semanticForOpenQuery(document: TextDocument, token?: CancellationToken): Promise<SemanticWorkspace | undefined> {
  // A configuration watcher can refresh external return types while a query
  // still sees the old facts. Consume the queued changes before reading them,
  // but let cancellation return without waiting for a held provider.
  if (token && pendingWatchedFileChanges > 0 && !await waitForWatchedFileChanges(token)) return undefined;
  const projectWorkspace = await semanticForUri(document.uri);
  const stale = localAliasQueryWorkspaces.get(document.uri);
  const projectRevision = projectWorkspace.revision();
  if (stale && stale.documentVersion === document.version && stale.projectWorkspace === projectWorkspace
    && stale.topologyRevision === openPhysicalTopologyRevision
    && projectWorkspace.changesOnlyIn(stale.projectRevision, stale.excludedSet)) {
    stale.projectRevision = projectRevision;
    return stale.workspace;
  }
  const root = rootForUri(document.uri);
  // Hydration can retain this source row while another physical alias owns
  // the selected project type. Resolve the local view from the actual aliases.
  if (!root || !hasPossibleOpenPhysicalAlias(document, root)) {
    if (stale) { stale.workspace.dispose(); localAliasQueryWorkspaces.delete(document.uri); }
    return projectWorkspace;
  }
  const aliases = await otherOpenPhysicalDocuments(document, root);
  const excluded = aliases.filter((alias) => projectWorkspace.source(alias.uri) !== undefined).map((alias) => alias.uri).sort();
  if (!excluded.length) {
    if (stale) { stale.workspace.dispose(); localAliasQueryWorkspaces.delete(document.uri); }
    return projectWorkspace;
  }
  const excludedUris = JSON.stringify(excluded);
  if (stale && stale.documentVersion === document.version && stale.projectWorkspace === projectWorkspace
    && stale.excludedUris === excludedUris && projectWorkspace.changesOnlyIn(stale.projectRevision, stale.excludedSet)) {
    stale.projectRevision = projectRevision;
    stale.topologyRevision = openPhysicalTopologyRevision;
    return stale.workspace;
  }
  if (stale) { stale.workspace.dispose(); localAliasQueryWorkspaces.delete(document.uri); }
  const excludedSet = new Set(excluded);
  const workspace = projectWorkspace.forkForLocalQuery(document.uri, document.getText(), excludedSet);
  localAliasQueryWorkspaces.set(document.uri, { documentVersion: document.version, projectRevision,
    topologyRevision: openPhysicalTopologyRevision,
    projectWorkspace, excludedUris, excludedSet, workspace });
  return workspace;
}

async function supersedeOpenPhysicalAliases(document: TextDocument, root: string, workspace: SemanticWorkspace,
  sequence: number): Promise<boolean> {
  const aliases = await otherOpenPhysicalDocuments(document, root);
  if (aliases.some((alias) => (openContentSequences.get(alias.uri) ?? 0) > sequence)) return false;
  for (const alias of aliases) {
    if (documents.get(alias.uri) !== alias) continue;
    if (alias.getText() !== document.getText()) {
      const pair = JSON.stringify([alias.uri, document.uri].sort());
      if (!warnedOpenAliasPairs.has(pair)) {
        warnedOpenAliasPairs.add(pair);
        connection.sendNotification('window/showMessage', { type: 2, message: clientDiagnosticLanguage === 'en'
          ? 'SoPHP: This PHP file is open through two paths with different unsaved content. Project results use the most recently edited tab; close one tab to remove the ambiguity.'
          : 'SoPHP：同一 PHP 文件通过两个路径打开，且未保存内容不同。项目结果采用最近编辑的标签页；关闭其中一个标签页可消除歧义。' });
      }
    }
    workspace.remove(alias.uri);
    retainedClosedDocumentsByRoot.get(root)?.delete(alias.uri);
    indexedUrisByRoot.get(root)?.delete(alias.uri);
    projectIndexedUrisByRoot.get(root)?.delete(alias.uri);
    scanFilesByRoot.get(root)?.delete(alias.uri);
    interopContextsByRoot.get(root)?.delete(alias.uri);
    removeDoctrineDocument(root, alias.uri, workspace);
    invalidateCandidates(alias.uri);
  }
  return true;
}

documents.onDidOpen(({ document }) => trackOpenSourcePublication(document, async (published) => {
  openDocumentPathRevision += 1;
  if (document.languageId !== 'php') return;
  invalidatePhpStormMetadata(document.uri);
  openPhysicalTopologyRevision += 1;
  const sequence = ++nextOpenContentSequence;
  openContentSequences.set(document.uri, sequence);
  const openedVersion = document.version;
  openingContentVersions.set(document.uri, document.version);
  documentSourcesByUri.set(document.uri, document.getText());
  cancelReferencePrewarm(document.uri);
  const prewarmRevision = referencePrewarmRevisions.get(document.uri);
  const workspace = await semanticForUri(document.uri);
  if (documents.get(document.uri) !== document || document.version !== openedVersion) return;
  const root = rootForUri(document.uri); let previousSource = workspace.source(document.uri);
  if (root) {
    if (mayDeclareCompactFunction(document.getText())) compactFunctionDocumentUris.add(document.uri);
    else compactFunctionDocumentUris.delete(document.uri);
  }
  if (root) retainedClosedDocumentsByRoot.get(root)?.delete(document.uri);
  if (root && hasPossibleOpenPhysicalAlias(document, root)
    && !await supersedeOpenPhysicalAliases(document, root, workspace, sequence)) return;
  if (documents.get(document.uri) !== document || document.version !== openedVersion) return;
  const publication = pendingOpenSourcePublications.get(document.uri);
  const queryUpdate = publication?.version === openedVersion ? publication.queryUpdates.get(workspace) : undefined;
  if (queryUpdate) previousSource = queryUpdate.previousSource;
  const currentUpdate = workspace.update(document.uri, document.getText(), true);
  const update = queryUpdate ? combineOpenSourceUpdates(queryUpdate.update, currentUpdate) : currentUpdate;
  if (queryUpdate) publication!.queryUpdates.delete(workspace);
  published();
  // A disk-identical first open can add a class that the current on-demand
  // container snapshot has never seen. Refresh before its first References query.
  if (root && previousSource === undefined && update.kind === 'declaration') invalidateContainerFacts();
  const diskPath = pathForUri(document.uri);
  const diskSource = root && diskPath
    ? await readFile(diskPath, 'utf8').catch(() => undefined) : undefined;
  if (documents.get(document.uri) !== document || document.version !== openedVersion) return;
  // An open with disk-identical source is safe when that source was already
  // indexed, or when the active source scan has not reached this file yet.
  const unscannedSource = Boolean(root && referenceSourcePreparations.has(root)
    && !scanFilesByRoot.get(root)?.has(document.uri) && previousSource === undefined);
    if (diskSource !== document.getText()
      || previousSource !== undefined && previousSource !== document.getText() && !unscannedSource) {
    invalidateCandidates(document.uri, indexingMode === 'progressive' || update.kind !== 'declaration');
  }
  if (root && phpDocumentMayAffectSymfonyRoutes(root, document.uri, previousSource, document.getText())) invalidateRouteProviderCache(root);
  if (root && update.kind === 'declaration') await refreshDoctrineDocument(root, document.uri, document.getText(), workspace);
  if (root && indexingMode === 'onDemand' && update.kind === 'declaration') scheduleRelatedOpenDiagnostics(root,
    document.uri, [...update.changedTypes, ...update.changedCallables]);
  const path = pathForUri(document.uri); if (root && path && (affectsSymfonyContainerProvider(root, path) || isSymfonyServiceConfig(root, path))) scheduleSymfonyContainerRefresh(root);
  else if (root && update.kind === 'declaration') scheduleSymfonyContainerRefresh(root);
  await publishDocumentDiagnostics(document);
  if (update.kind !== 'none' || root && mayDeclareCompactFunction(document.getText())) await refreshInteropDocument(document);
  const pending = pendingReferenceSelections.get(document.uri);
  if (root && (referencePrewarmRevisions.get(document.uri) === prewarmRevision || pending?.version === document.version)) {
    scheduleReferencePrewarm(document, root, workspace, pending?.version === document.version ? pending.position : undefined);
  }
}));

documents.onDidChangeContent(({ document }) => trackOpenSourcePublication(document, async (published) => {
  if (document.languageId !== 'php') return;
  const opening = openingContentVersions.get(document.uri) === document.version;
  const sequence = opening && openContentSequences.has(document.uri)
    ? openContentSequences.get(document.uri)! : ++nextOpenContentSequence;
  openContentSequences.set(document.uri, sequence);
  const changeStarted = testMode ? performance.now() : 0;
  if (opening) openingContentVersions.delete(document.uri);
  const source = document.getText();
  const sourceChanged = documentSourcesByUri.get(document.uri) !== source;
  if (sourceChanged) invalidatePhpStormMetadata(document.uri);
  documentSourcesByUri.set(document.uri, source);
  cancelReferencePrewarm(document.uri);
  const prewarmRevision = referencePrewarmRevisions.get(document.uri);
  const initialRoot = rootForUri(document.uri);
  const candidateEpochBeforeEdit = initialRoot ? projectEpochs.get(initialRoot) ?? 0 : undefined;
  const contentVersion = document.version;
  // Invalidate before filesystem-backed root discovery can yield: another
  // request may otherwise restore references from the previous document.
  if (!opening && sourceChanged) invalidateCandidates(document.uri, indexingMode === 'progressive');
  const workspace = await semanticForUri(document.uri);
  if (documents.get(document.uri) !== document || document.version !== contentVersion) return;
  const root = rootForUri(document.uri); let previousSource = workspace.source(document.uri);
  if (opening && root) retainedClosedDocumentsByRoot.get(root)?.delete(document.uri);
  if (root && hasPossibleOpenPhysicalAlias(document, root)
    && !await supersedeOpenPhysicalAliases(document, root, workspace, sequence)) return;
  if (documents.get(document.uri) !== document || document.version !== contentVersion) return;
  const publication = pendingOpenSourcePublications.get(document.uri);
  const queryUpdate = publication?.version === contentVersion ? publication.queryUpdates.get(workspace) : undefined;
  if (queryUpdate) previousSource = queryUpdate.previousSource;
  const currentUpdate = workspace.update(document.uri, document.getText(), true);
  const update = queryUpdate ? combineOpenSourceUpdates(queryUpdate.update, currentUpdate) : currentUpdate;
  if (queryUpdate) publication!.queryUpdates.delete(workspace);
  published();
  if (opening) {
    const diskPath = pathForUri(document.uri);
    const diskSource = root && diskPath ? await readFile(diskPath, 'utf8').catch(() => undefined) : undefined;
    if (documents.get(document.uri) !== document || document.version !== contentVersion) return;
    const unscannedSource = Boolean(root && referenceSourcePreparations.has(root)
      && !scanFilesByRoot.get(root)?.has(document.uri) && previousSource === undefined);
    if (diskSource !== document.getText()
      || previousSource !== undefined && previousSource !== document.getText() && !unscannedSource) {
      invalidateCandidates(document.uri, indexingMode === 'progressive' || update.kind !== 'declaration');
    }
  } else if (sourceChanged && root !== initialRoot) {
    invalidateCandidates(document.uri);
  }
  if (!opening && sourceChanged && root && root === initialRoot && candidateEpochBeforeEdit !== undefined
    && documents.get(document.uri) === document && document.version === contentVersion) {
    reuseCandidateCoverageAfterOpenEdit(root, candidateEpochBeforeEdit, document, workspace);
  }
  if (root && phpDocumentMayAffectSymfonyRoutes(root, document.uri, previousSource, document.getText())) invalidateRouteProviderCache(root);
  if (root && update.kind === 'declaration') await refreshDoctrineDocument(root, document.uri, document.getText(), workspace);
  const path = pathForUri(document.uri); if (root && path && (affectsSymfonyContainerProvider(root, path) || isSymfonyServiceConfig(root, path))) scheduleSymfonyContainerRefresh(root);
  else if (root && update.kind === 'declaration') scheduleSymfonyContainerRefresh(root);
  if (!opening && sourceChanged && root && (completeRoots.has(root) || indexingMode === 'onDemand') && update.kind !== 'none') {
    scheduleRelatedOpenDiagnostics(root, document.uri, [...update.changedTypes, ...update.changedCallables]);
  }
  await publishDocumentDiagnostics(document, diagnosticEditCoalesceMs);
  recordTestQueryDuration('documentChangeDiagnostics', changeStarted);
  if (update.kind !== 'none') await refreshInteropDocument(document);
  const pending = pendingReferenceSelections.get(document.uri);
  if (root && (referencePrewarmRevisions.get(document.uri) === prewarmRevision || pending?.version === document.version)) {
    scheduleReferencePrewarm(document, root, workspace, pending?.version === document.version ? pending.position : undefined);
  }
}));

function retainClosedUnindexedDocument(root: string, uri: string, workspace: SemanticWorkspace): void {
  if (indexedUrisByRoot.get(root)?.has(uri)) return;
  const cached = retainedClosedDocumentsByRoot.get(root) ?? new Map<string, true>();
  cached.delete(uri); cached.set(uri, true); retainedClosedDocumentsByRoot.set(root, cached);
  while (cached.size > MAX_RETAINED_CLOSED_DOCUMENTS_PER_ROOT) {
    const oldest = cached.keys().next().value;
    if (!oldest) break;
    cached.delete(oldest);
    if (documents.get(oldest) || indexedUrisByRoot.get(root)?.has(oldest)) continue;
    workspace.remove(oldest);
    interopContextsByRoot.get(root)?.delete(oldest);
    removeDoctrineDocument(root, oldest, workspace);
  }
}

async function closeDocument(document: TextDocument): Promise<void> {
  if (document.languageId !== 'php') return;
  openPhysicalTopologyRevision += 1;
  localAliasQueryWorkspaces.get(document.uri)?.workspace.dispose();
  localAliasQueryWorkspaces.delete(document.uri);
  if (!documents.get(document.uri)) openContentSequences.delete(document.uri);
  for (const pair of warnedOpenAliasPairs) if ((JSON.parse(pair) as string[]).includes(document.uri)) warnedOpenAliasPairs.delete(pair);
  lastPublishedDiagnostics.delete(document.uri);
  openingContentVersions.delete(document.uri);
  documentSourcesByUri.delete(document.uri);
  cancelReferencePrewarm(document.uri);
  pendingReferenceSelections.delete(document.uri);
  invalidateCandidates(document.uri, indexingMode === 'progressive');
  const root = rootForUri(document.uri);
  const closingClassmapPath = pathForUri(document.uri);
  const project = root && closingClassmapPath ? await composerProjectForRoot(root) : undefined;
  const excluded = project && closingClassmapPath && isWorkspaceIndexPathExcluded(project, workspaceAliasPath(closingClassmapPath));
  if (root && closingClassmapPath && project && [...project.classmap, ...project.files,
    ...project.dependencies.flatMap((dependency) => [...dependency.classmap, ...dependency.files])]
    .some((base) => pathWithin(base, closingClassmapPath))) invalidateTypeNameSearch(root);
  if (root && phpDocumentMayAffectSymfonyRoutes(root, document.uri, document.getText())) invalidateRouteProviderCache(root);
  const workspace = await semanticWorkspaces.get(root ? `root:${root}` : 'loose');
  let relatedFactsChanged = false;
  const remainingAlias = workspace && root && hasPossibleOpenPhysicalAlias(document, root) ? (await otherOpenPhysicalDocuments(document, root))
    .sort((left, right) => (openContentSequences.get(right.uri) ?? 0) - (openContentSequences.get(left.uri) ?? 0))[0] : undefined;
  if (workspace && root && remainingAlias && !documents.get(document.uri)) {
    relatedFactsChanged = workspace.source(document.uri) !== undefined;
    workspace.remove(document.uri);
    retainedClosedDocumentsByRoot.get(root)?.delete(document.uri);
    interopContextsByRoot.get(root)?.delete(document.uri);
    removeDoctrineDocument(root, document.uri, workspace);
    const restored = workspace.update(remainingAlias.uri, remainingAlias.getText(), true);
    relatedFactsChanged ||= restored.kind !== 'none';
    if (restored.kind === 'declaration') await refreshDoctrineDocument(root, remainingAlias.uri, remainingAlias.getText(), workspace);
    scheduleSymfonyContainerRefresh(root);
    invalidateCandidates(remainingAlias.uri);
  } else if (workspace && root && !excluded && (indexedUrisByRoot.get(root)?.has(document.uri)
    || indexingMode !== 'off' && workspace.source(document.uri) !== undefined)) {
    const path = pathForUri(document.uri);
    try {
      if (!path) throw new Error('Document URI has no filesystem path.');
      if (!indexedUrisByRoot.get(root)?.has(document.uri)
        && (await stat(path)).size > indexLimits.maxFileSizeBytes) throw new Error('Closed PHP source exceeds the file limit.');
      const diskSource = await readFile(path, 'utf8');
      const reopened = documents.get(document.uri);
      const source = reopened?.getText() ?? diskSource; const update = workspace.update(document.uri, source, Boolean(reopened));
      if (!reopened) retainClosedUnindexedDocument(root, document.uri, workspace);
      relatedFactsChanged = update.kind !== 'none';
      if (update.kind !== 'none') {
        await runControllerContextProvider(root, indexingGeneration, workspace, () => true,
          [{ uri: document.uri, source, snapshotVersion: String(indexingGeneration) }]);
      }
      if (update.kind === 'declaration') await refreshDoctrineDocument(root, document.uri, source, workspace);
      if (update.kind === 'declaration') scheduleSymfonyContainerRefresh(root);
    } catch { if (!documents.get(document.uri)) {
      relatedFactsChanged = workspace.source(document.uri) !== undefined;
      retainedClosedDocumentsByRoot.get(root)?.delete(document.uri);
      workspace.remove(document.uri); interopContextsByRoot.get(root)?.delete(document.uri); removeDoctrineDocument(root, document.uri, workspace);
      scheduleSymfonyContainerRefresh(root);
    } }
  } else {
    relatedFactsChanged = workspace?.source(document.uri) !== undefined;
    if (root) {
      retainedClosedDocumentsByRoot.get(root)?.delete(document.uri);
      if (excluded) indexedUrisByRoot.get(root)?.delete(document.uri);
    }
    workspace?.remove(document.uri);
    if (workspace && root) {
      interopContextsByRoot.get(root)?.delete(document.uri); removeDoctrineDocument(root, document.uri, workspace); scheduleSymfonyContainerRefresh(root);
    }
  }
  if (root && workspace) {
    const hadOpenCompact = compactFunctionDocumentUris.delete(document.uri);
    const functionPath = pathForUri(document.uri);
    const diskFunctionSource = functionPath && !excluded ? await readFile(functionPath, 'utf8').catch(() => undefined) : undefined;
    if (hadOpenCompact || diskFunctionSource && mayDeclareCompactFunction(diskFunctionSource)) {
      const scopes = [...(interopContextsByRoot.get(root)?.keys() ?? [])].flatMap((uri) => {
        if (uri === document.uri) return [];
        const source = workspace.source(uri);
        return source && /render|template/i.test(source)
          ? [{ uri, source, snapshotVersion: String(documents.get(uri)?.version ?? indexingGeneration) }] : [];
      });
      if (scopes.length) {
        await runControllerContextProvider(root, indexingGeneration, workspace, () => true, scopes);
        connection.sendNotification('phpCompanion/interop/invalidated', { protocolVersion: INTEROP_PROTOCOL_VERSION,
          projectId: indexedUriForPath(root, root), snapshotVersion: String(indexingGeneration), changedUris: scopes.map((scope) => scope.uri) });
      }
    }
  }
  const closedPath = pathForUri(document.uri); if (root && closedPath
    && (affectsSymfonyContainerProvider(root, closedPath) || isSymfonyServiceConfig(root, closedPath))) scheduleSymfonyContainerRefresh(root);
  if (relatedFactsChanged && root && (completeRoots.has(root) || indexingMode === 'onDemand')) scheduleRelatedOpenDiagnostics(root, document.uri);
  // A new didOpen can arrive while the disk snapshot above is still loading.
  // Clearing diagnostics here would erase the reopened document's new version.
  if (!documents.get(document.uri)) await connection.sendDiagnostics({ uri: document.uri, diagnostics: [] });
}

documents.onDidClose(({ document }) => {
  openDocumentPathRevision += 1;
  invalidatePhpStormMetadata(document.uri);
  const root = rootForUri(document.uri);
  const closing = closeDocument(document);
  if (!root) { void closing.catch((error: unknown) => connection.console.warn(String(error))); return; }
  const pending = pendingDocumentClosesByRoot.get(root) ?? new Set<Promise<void>>();
  pending.add(closing); pendingDocumentClosesByRoot.set(root, pending);
  void closing.catch((error: unknown) => connection.console.warn(String(error))).finally(() => {
    pending.delete(closing);
    if (pending.size === 0) pendingDocumentClosesByRoot.delete(root);
  });
});

connection.onDocumentSymbol(async ({ textDocument }, token) => {
  const document = documents.get(textDocument.uri);
  if (!document || document.languageId !== 'php' || token.isCancellationRequested) return [];
  const syntaxParser = await parser();
  return token.isCancellationRequested ? [] : analyzePhpDocument(document, syntaxParser, phpVersionForUri(document.uri)).symbols;
});

connection.languages.semanticTokens.on(async ({ textDocument }, token) => {
  const document = documents.get(textDocument.uri); if (!document || document.languageId !== 'php' || token.isCancellationRequested) return { data: [] };
  const [syntaxParser, workspace] = await Promise.all([parser(), semanticForOpenQuery(document)]);
  return token.isCancellationRequested ? { data: [] } : analyzePhpSemanticTokens(document, syntaxParser, {
    typeKindAt: (offset) => workspace.typeAt(document.uri, offset)?.kind,
    constantUses: () => workspace.semanticTokenConstantUses(document.uri),
  });
});

connection.languages.inlayHint.on(async ({ textDocument, range }, token) => {
  const document = documents.get(textDocument.uri); if (!document || document.languageId !== 'php' || token.isCancellationRequested) return [];
  const workspace = await semanticForOpenQuery(document);
  if (token.isCancellationRequested) return [];
  return workspace.inlayTypeHints(document.uri, document.offsetAt(range.start), document.offsetAt(range.end))
    .map((hint) => ({ position: document.positionAt(hint.position), label: hint.label, kind: InlayHintKind.Type as InlayHintKind, paddingLeft: true }))
    .concat(workspace.inlayParameterHints(document.uri, document.offsetAt(range.start), document.offsetAt(range.end))
      .map((hint) => ({ position: document.positionAt(hint.position), label: hint.label, kind: InlayHintKind.Parameter as InlayHintKind, paddingLeft: false, paddingRight: true })));
});

connection.onWorkspaceSymbol(async ({ query }, token) => {
  if (token.isCancellationRequested) return [];
  // Let a cancellation notification queued directly after this request run
  // before collecting and sorting the potentially large builtin symbol set.
  await yieldToEventLoop();
  if (token.isCancellationRequested) return [];
  const kinds = { class: 5, interface: 11, trait: 5, enum: 10, function: 12, method: 6, property: 7, constant: 14 } as const;
  // Content notifications can still be discovering a root or initializing its
  // builtins. Wait only for source publication, not diagnostics or providers.
  let workspaces: SemanticWorkspace[];
  do {
    if (!await waitForOpenSourcePublications(token)) return [];
    workspaces = await Promise.all([...semanticWorkspaces.values()]);
    if (token.isCancellationRequested || shuttingDown) return [];
  } while (pendingOpenSourcePublications.size);
  if (token.isCancellationRequested) return [];
  const entries = workspaces.flatMap((workspace) => workspace.workspaceSymbols(query).map((symbol) => ({ workspace, symbol })));
  const unique = [...new Map(entries.map((entry) => [`${entry.symbol.uri}:${entry.symbol.start}:${entry.symbol.kind}`, entry])).values()];
  const symbolDocuments = new Map<string, TextDocument>();
  return unique.flatMap(({ workspace, symbol }) => {
    const source = documents.get(symbol.uri)?.getText() ?? workspace.source(symbol.uri); if (source === undefined) return [];
    let document = documents.get(symbol.uri) ?? symbolDocuments.get(symbol.uri);
    if (!document) {
      document = TextDocument.create(symbol.uri, 'php', 0, source);
      symbolDocuments.set(symbol.uri, document);
    }
    return [{ name: symbol.name, kind: kinds[symbol.kind], containerName: symbol.container, location: { uri: symbol.uri, range: { start: document.positionAt(symbol.start), end: document.positionAt(symbol.end) } } }];
  });
});

function routeProviderDocuments(root: string): { complete: boolean; documents: RouteProviderDocument[] } {
  const candidates = documents.all().filter((document) => document.languageId === 'php')
    .filter((document) => { const path = pathForUri(document.uri); return path !== undefined && pathWithin(root, path); })
    .filter((document) => phpDocumentMayAffectSymfonyRoutes(root, document.uri, document.getText()))
    .sort((left, right) => left.uri.localeCompare(right.uri));
  const snapshots: RouteProviderDocument[] = [...frameworkDocumentSnapshots.values()].flatMap((document) => {
    const path = pathForUri(document.uri); return document.languageId === 'yaml' && path !== undefined && pathWithin(root, path)
      ? [{ uri: document.uri, languageId: 'yaml' as const, source: document.source, snapshotVersion: document.snapshotVersion }] : [];
  }); let characters = snapshots.reduce((sum, document) => sum + document.source.length, 0);
  if (!frameworkDocumentSnapshotsComplete || snapshots.length > 128 || characters > 8 * 1024 * 1024) return { complete: false, documents: [] };
  for (const document of candidates) {
    const source = document.getText();
    if (source.length > 1_000_000 || snapshots.length >= 128 || characters + source.length > 8 * 1024 * 1024)
      return { complete: false, documents: [] };
    characters += source.length;
    snapshots.push({ uri: document.uri, languageId: document.languageId as 'php' | 'yaml', source, snapshotVersion: String(document.version) });
  }
  return { complete: true, documents: snapshots };
}

function routeProviderDocumentsSignature(snapshots: ReturnType<typeof routeProviderDocuments>): string {
  return JSON.stringify({ complete: snapshots.complete, documents: snapshots.documents.map(document => ({
    uri: document.uri, languageId: document.languageId, snapshotVersion: document.snapshotVersion,
    sourceHash: createHash('sha256').update(document.source).digest('hex'),
  })) });
}

async function providedSymfonyRoutes(root: string, cancelled: () => boolean, refreshesRemaining = 1): Promise<RouteFact[]> {
  const inputRevision = routeProviderCacheRevision;
  const querySequence = ++routeSnapshotQuerySequence;
  routeSnapshotLatestQueryByRoot.set(root, querySequence);
  const publishCurrentStatus = (unavailable: boolean): void => {
    if (!cancelled() && inputRevision === routeProviderCacheRevision
      && routeSnapshotLatestQueryByRoot.get(root) === querySequence) publishRouteSnapshotStatus(root, unavailable);
  };
  const contributions: Array<{ descriptor: RouteProviderDescriptor; complete: boolean; routes: readonly RouteFact[];
    inputUris?: readonly string[]; inputDirectoryUris?: readonly string[]; inputEvidenceComplete?: boolean }> = [];
  const environment = symfonyRouteProvider(indexedUriForPath(root, root))?.environment;
  const snapshots = routeProviderDocuments(root);
  const documentsSignature = routeProviderDocumentsSignature(snapshots);
  const authoritative = routeProviders.filter((descriptor) => descriptor.replacesStaticRoutes);
  if (authoritative.length > 1) {
    connection.console.warn(outputMessage(clientDiagnosticLanguage, 'routeProvidersConflict'));
    publishCurrentStatus(true);
    return [];
  }
  const active = routeProviders.filter((descriptor) => !descriptor.replacesStaticRoutes || (authoritative.length === 1 && descriptor === authoritative[0]));
  for (const descriptor of active) {
    if (cancelled()) return [];
    const cacheKey = descriptor.providerId.toLowerCase();
    // Documents already contains the newest buffers even when their semantic
    // publication has not yet reached the invalidation handler.
    const cacheSignature = JSON.stringify({ descriptor, environment, documentsSignature });
    const cached = descriptor.cacheUntilInvalidated ? routeProviderCacheByRoot.get(root)?.get(cacheKey) : undefined;
    if (cached?.signature === cacheSignature) { contributions.push({ descriptor, ...cached }); continue; }
    if (descriptor.replacesStaticRoutes && !snapshots.complete) {
      connection.console.warn(outputMessage(clientDiagnosticLanguage, 'routeSnapshotSkipped', descriptor.providerId));
      publishCurrentStatus(true);
      return [];
    }
    const cacheRevision = routeProviderCacheRevision;
    const generation = String(++routeProviderGeneration);
    const result = await runRouteProvider(descriptor, {
      rootUri: indexedUriForPath(root, root), rootPath: root, generation, phpVersion: phpVersionForRoot(root),
      ...(environment ? { environment } : {}), ...(snapshots.documents.length ? { documents: snapshots.documents } : {}),
    });
    if (cancelled()) return [];
    if (result.ok) {
      contributions.push({ descriptor, ...result.contribution });
      // An incomplete result remains unavailable. Only a complete, local input
      // inventory proves when that unavailable state must be retried.
      if (descriptor.cacheUntilInvalidated
        && (result.contribution.complete || routeContributionHasLocalInputs(root, result.contribution))
        && cacheRevision === routeProviderCacheRevision) {
        const rootCache = routeProviderCacheByRoot.get(root) ?? new Map<string, { signature: string; complete: boolean; routes: readonly RouteFact[];
          inputUris?: readonly string[]; inputDirectoryUris?: readonly string[]; inputEvidenceComplete?: boolean }>();
        rootCache.set(cacheKey, { signature: cacheSignature, complete: result.contribution.complete, routes: [...result.contribution.routes],
          inputUris: result.contribution.inputUris, inputDirectoryUris: result.contribution.inputDirectoryUris,
          inputEvidenceComplete: result.contribution.inputEvidenceComplete }); routeProviderCacheByRoot.set(root, rootCache);
      }
    } else {
      connection.console.warn(outputMessage(clientDiagnosticLanguage, 'routeProviderFailed', descriptor.providerId, result.code, result.message));
      if (descriptor.replacesStaticRoutes || authoritative.length === 0) {
        publishCurrentStatus(true);
        return [];
      }
    }
  }
  const files = new Set<string>(); const directories = new Set<string>(); let inputEvidenceComplete = contributions.length === active.length;
  for (const contribution of contributions) {
    if (contribution.inputEvidenceComplete !== true || !contribution.inputUris || !contribution.inputDirectoryUris)
      inputEvidenceComplete = false;
    for (const [uris, paths] of [[contribution.inputUris ?? [], files], [contribution.inputDirectoryUris ?? [], directories]] as const) {
      for (const uri of uris) {
        try { paths.add(resolve(fileURLToPath(uri))); } catch { inputEvidenceComplete = false; }
      }
    }
  }
  if (!cancelled() && inputRevision === routeProviderCacheRevision) routeProviderInputsByRoot.set(root,
    { revision: inputRevision, files, directories, complete: inputEvidenceComplete });
  if (cancelled()) return [];
  // The first provider response can discover an imported file that was already
  // open but had no route spelling. Its disk result cannot describe that buffer.
  // Also recheck live content after asynchronous providers; version numbers can
  // repeat after close/reopen. Retry once, then refuse an unstable snapshot.
  if (inputRevision !== routeProviderCacheRevision
    || routeProviderDocumentsSignature(routeProviderDocuments(root)) !== documentsSignature) {
    if (refreshesRemaining > 0) return providedSymfonyRoutes(root, cancelled, refreshesRemaining - 1);
    publishCurrentStatus(true);
    return [];
  }
  const owner = authoritative[0] && contributions.find((entry) => entry.descriptor === authoritative[0]);
  if (authoritative.length === 1) {
    if (!owner?.complete) {
      connection.console.warn(outputMessage(clientDiagnosticLanguage, 'routeAuthoritativeIncomplete', authoritative[0]!.providerId));
      publishCurrentStatus(true);
      return [];
    }
    const supplemental = contributions.filter((entry) => entry !== owner).flatMap((entry) => entry.routes);
    publishCurrentStatus(false);
    return owner.routes.map((route) => {
      if (route.uri !== undefined) return route;
      const sources = supplemental.filter((candidate) => candidate.name === route.name && candidate.path === route.path && candidate.uri !== undefined);
      return sources.length === 1 ? { ...route, uri: sources[0]!.uri, start: sources[0]!.start, end: sources[0]!.end,
        ...(sources[0]!.controller ? { controller: sources[0]!.controller } : {}) } : route;
    });
  }
  if (contributions.some((entry) => !entry.complete)) {
    connection.console.warn(outputMessage(clientDiagnosticLanguage, 'routeSnapshotIncomplete'));
    publishCurrentStatus(true);
    return [];
  }
  publishCurrentStatus(false);
  return contributions.flatMap((entry) => entry.routes);
}

async function availableSymfonyRoutes(root: string, cancelled: () => boolean): Promise<RouteFact[]> {
  const routes = await providedSymfonyRoutes(root, cancelled);
  if (cancelled()) return [];
  const counts = new Map<string, number>();
  for (const route of routes) counts.set(route.name, (counts.get(route.name) ?? 0) + 1);
  return routes.filter((route) => counts.get(route.name) === 1)
    .map((route) => route.uri ? { ...route, uri: workspaceUriAlias(route.uri) } : route)
    .sort((left, right) => left.name.localeCompare(right.name));
}

const SYMFONY_ROUTE_METHODS = new Set([
  'symfony\\bundle\\frameworkbundle\\controller\\abstractcontroller::generateurl',
  'symfony\\bundle\\frameworkbundle\\controller\\abstractcontroller::redirecttoroute',
  'symfony\\component\\routing\\generator\\urlgeneratorinterface::generate',
  'symfony\\component\\routing\\routerinterface::generate',
]);
const SYMFONY_CONTAINER_GET_METHODS = new Set([
  'Psr\\Container\\ContainerInterface::get',
  'Symfony\\Component\\DependencyInjection\\ContainerInterface::get',
]);

async function provenSymfonyContainerServiceReference(document: TextDocument, offset: number, workspace: SemanticWorkspace,
  root: string): Promise<{ value: string; prefix: string; start: number; end: number } | undefined> {
  // Ordinary navigation must not load unrelated container declarations and
  // invalidate already computed reference results. Syntax only gates hydration;
  // a service reference still requires the exact resolved container method.
  if (!workspace.literalMethodArgumentCandidateAt(document.uri, offset)) return undefined;
  let reference = workspace.literalMethodArgumentAt(document.uri, offset, SYMFONY_CONTAINER_GET_METHODS);
  if (reference) return reference;
  await hydrateCanonicalTypes(workspace, root, [
    'Psr\\Container\\ContainerInterface',
    'Symfony\\Component\\DependencyInjection\\ContainerInterface',
  ]);
  reference = workspace.literalMethodArgumentAt(document.uri, offset, SYMFONY_CONTAINER_GET_METHODS);
  return reference;
}

async function symfonyRouteMethodAt(document: TextDocument, methodOffset: number,
  workspace: SemanticWorkspace): Promise<ReturnType<SemanticWorkspace['memberAt']>> {
  let method = workspace.memberAt(document.uri, methodOffset);
  if (!method) {
    const root = rootForUri(document.uri);
    if (root) await hydrateCanonicalTypes(workspace, root, [
      'Symfony\\Bundle\\FrameworkBundle\\Controller\\AbstractController',
      'Symfony\\Component\\Routing\\Generator\\UrlGeneratorInterface',
      'Symfony\\Component\\Routing\\RouterInterface',
    ]);
    method = workspace.memberAt(document.uri, methodOffset);
  }
  return method;
}

async function provenSymfonyRouteCall(document: TextDocument, offset: number, workspace: SemanticWorkspace): Promise<SymfonyRouteCall | undefined> {
  if (document.languageId !== 'php' || externalSymfonyRoutes(document.uri)) return undefined;
  const call = symfonyRouteCallAt(await parser(), document.uri, document.getText(), offset); if (!call) return undefined;
  const method = await symfonyRouteMethodAt(document, call.methodOffset, workspace);
  const routeParameter = method?.parameters[0]?.name;
  const correctArgument = routeParameter && (call.argumentName !== undefined
    ? call.argumentName === routeParameter : !call.namedArguments.includes(routeParameter));
  return method && SYMFONY_ROUTE_METHODS.has(method.fqcn.toLowerCase()) && correctArgument ? call : undefined;
}

async function provenSymfonyRouteParameterCall(document: TextDocument, offset: number, workspace: SemanticWorkspace): Promise<SymfonyRouteParameterCall | undefined> {
  if (document.languageId !== 'php' || externalSymfonyRoutes(document.uri)) return undefined;
  const call = symfonyRouteParameterCallAt(await parser(), document.uri, document.getText(), offset); if (!call) return undefined;
  const method = await symfonyRouteMethodAt(document, call.methodOffset, workspace);
  if (!method || !SYMFONY_ROUTE_METHODS.has(method.fqcn.toLowerCase()) || method.parameters.length < 2) return undefined;
  const routeParameter = method.parameters[0]!.name; const parametersParameter = method.parameters[1]!.name;
  const correctRoute = call.routeArgumentName !== undefined ? call.routeArgumentName === routeParameter : call.routeArgumentPosition === 0;
  const correctParameters = call.parametersArgumentName !== undefined
    ? call.parametersArgumentName === parametersParameter : call.parametersArgumentPosition === 1;
  return correctRoute && correctParameters ? call : undefined;
}

async function typeNameCatalogForRoot(root: string, project: ComposerProject, mappings: Psr4Mapping[]): Promise<TypeNameCatalog> {
  let pending = typeNameCatalogsByRoot.get(root);
  if (!pending) {
    pending = (async (): Promise<TypeNameCatalog> => {
      const names = new Map<string, string[]>();
      const seen = new Set<string>();
      let entries = 0; let phpFiles = 0; let complete = true;
      for (const mapping of mappings) for (const base of mapping.directories) {
        const queue: Array<{ directory: string; namespace: string }> = [{ directory: resolve(base), namespace: mapping.prefix.replace(/\\$/, '') }];
        for (let head = 0; head < queue.length; head += 1) {
          const current = queue[head]!;
          const key = `${mapping.prefix}\0${current.directory}`;
          if (seen.has(key)) continue;
          seen.add(key);
          let children: Dirent<string>[];
          try { children = await readdir(current.directory, { withFileTypes: true }); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') complete = false;
            continue;
          }
          for (const child of children) {
            if (++entries > 100_000) return { names, sortedNames: [...names.keys()].sort(), complete: false };
            const path = resolve(current.directory, child.name);
            if (child.isDirectory()) {
              if (/^[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*$/u.test(child.name))
                queue.push({ directory: path, namespace: current.namespace ? `${current.namespace}\\${child.name}` : child.name });
              continue;
            }
            if (!child.isFile() || !child.name.toLowerCase().endsWith('.php')) continue;
            if (++phpFiles > 50_000) return { names, sortedNames: [...names.keys()].sort(), complete: false };
            const name = child.name.slice(0, -4);
            if (!/^[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*$/u.test(name) || isAutoloadPathExcluded(project, path)) continue;
            const fqcn = current.namespace ? `${current.namespace}\\${name}` : name;
            const keyName = name.toLowerCase(); const candidates = names.get(keyName) ?? [];
            if (!candidates.some((candidate) => candidate.toLowerCase() === fqcn.toLowerCase())) candidates.push(fqcn);
            names.set(keyName, candidates);
          }
        }
      }
      return { names, sortedNames: [...names.keys()].sort(), complete };
    })();
    typeNameCatalogsByRoot.set(root, pending);
  }
  return pending;
}

function catalogTypesWithPrefix(catalog: TypeNameCatalog, prefix: string, limit = 64): { fqcns: string[]; complete: boolean } {
  const normalized = prefix.toLowerCase(); const names = catalog.sortedNames;
  let left = 0; let right = names.length;
  while (left < right) { const middle = (left + right) >>> 1; if (names[middle]! < normalized) left = middle + 1; else right = middle; }
  const fqcns: string[] = []; let complete = catalog.complete;
  for (let index = left; index < names.length && names[index]!.startsWith(normalized); index += 1) {
    for (const fqcn of catalog.names.get(names[index]!) ?? []) {
      if (fqcns.length >= limit) { complete = false; break; }
      fqcns.push(fqcn);
    }
    if (!complete && fqcns.length >= limit) break;
  }
  return { fqcns, complete };
}

async function ripgrepPsr4Types(project: ComposerProject, mappings: Psr4Mapping[], prefix: string,
  limit = 64): Promise<{ fqcns: string[]; complete: boolean } | undefined> {
  const roots = [...new Set(mappings.flatMap((mapping) => mapping.directories).map((directory) => resolve(directory)))];
  if (!roots.length) return { fqcns: [], complete: true };
  // Composer metadata can point at directories that are absent in the
  // installed package. Passing one to rg yields exit code 2 even when every
  // existing directory was searched, forcing an expensive catalog fallback.
  const available = await Promise.all(roots.map(async (directory): Promise<string | null | undefined> => {
    try { return (await stat(directory)).isDirectory() ? directory : null; }
    catch (error) {
      return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') ? null : undefined;
    }
  }));
  if (available.includes(undefined)) return undefined;
  const existingRoots = available.filter((directory): directory is string => typeof directory === 'string');
  if (!existingRoots.length) return { fqcns: [], complete: true };
  return new Promise((done) => {
    const child = spawn(process.platform === 'linux' ? '/usr/bin/rg' : 'rg', [
      '--no-config', '--no-ignore', '--hidden', '--follow', '--files', '--null', '--glob-case-insensitive',
      '--glob', `${prefix}*.php`, '--', ...existingRoots,
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = []; let bytes = 0; let truncated = false; let failed = false;
    const timer = setTimeout(() => { truncated = true; child.kill(); }, 500);
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 2 * 1024 * 1024) { truncated = true; child.kill(); }
      else chunks.push(chunk);
    });
    child.once('error', () => { failed = true; });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (failed || !truncated && code !== 0 && code !== 1) { done(undefined); return; }
      const fqcns = new Set<string>(); let complete = !truncated;
      for (const candidate of Buffer.concat(chunks).toString('utf8').split('\0').filter(Boolean)) {
        const path = resolve(candidate); const name = basename(path).slice(0, -4);
        if (!name.toLowerCase().startsWith(prefix.toLowerCase()) || !/^[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*$/u.test(name)
          || isAutoloadPathExcluded(project, path)) continue;
        for (const namespace of resolvePsr4Namespaces(path, mappings)) {
          if (fqcns.size >= limit) { complete = false; break; }
          fqcns.add(namespace ? `${namespace}\\${name}` : name);
        }
        if (fqcns.size >= limit && !complete) break;
      }
      done({ fqcns: [...fqcns].sort(), complete });
    });
  });
}

async function nonPsr4TypeSourcePaths(project: ComposerProject, prefix: string, cancelled: () => boolean): Promise<{
  paths: string[]; complete: boolean;
}> {
  const roots = [...new Set([...project.classmap, ...project.files, ...project.psr0.flatMap((mapping) => mapping.directories),
    ...project.dependencies.flatMap((dependency) => [...dependency.classmap, ...dependency.files,
      ...dependency.psr0.flatMap((mapping) => mapping.directories)])].map((path) => resolve(path)))];
  if (!roots.length) return { paths: [], complete: true };
  const search = (testPortableTypeSearch ? undefined
    : await ripgrepCandidatePaths(project, [prefix], process.platform === 'linux' ? '/usr/bin/rg' : 'rg', false, 3, roots))
    ?? await portableCandidatePaths(roots, [prefix], project, () => !cancelled(), 10_000, 1_000);
  if (!search) return { paths: [], complete: false };
  const paths = [...search.paths].filter((path) => !isAutoloadPathExcluded(project, path)).sort();
  return { paths: paths.slice(0, 64), complete: paths.length <= 64 };
}

async function hydrateNonPsr4TypeSource(workspace: SemanticWorkspace, root: string, path: string,
  project: ComposerProject): Promise<boolean> {
  try {
    const information = await stat(path);
    if (!information.isFile() || information.size > indexLimits.maxFileSizeBytes) return false;
    const uri = indexedUriForPath(root, path);
    const classmapOrFile = [...project.classmap, ...project.files,
      ...project.dependencies.flatMap((dependency) => [...dependency.classmap, ...dependency.files])]
      .some((entry) => path === resolve(entry) || path.startsWith(`${resolve(entry)}${sep}`));
    const syntaxParser = classmapOrFile ? undefined : await parser();
    const snapshot = await readTypeSourceSnapshot(path, uri);
    const current = selectTypeSourceSnapshot(uri, snapshot);
    if (!current) return false;
    const { source, opened } = current;
    if (!classmapOrFile) {
      const mappings = [...project.psr0, ...project.dependencies.flatMap((dependency) => dependency.psr0)];
      const parsed = syntaxParser!.parseDeclarations(source, uri);
      try {
        if (!parsed.declarations.some((declaration) => !declaration.anonymous)
          || parsed.declarations.some((declaration) => !declaration.anonymous
            && !resolvePsr0Class(declaration.fqcn, mappings).some((candidate) => resolve(candidate) === path))) return true;
      } finally { parsed.tree.delete(); }
    }
    if (opened) workspace.update(uri, source, true);
    else workspace.updateDeclarations(uri, source);
    indexedUrisByRoot.get(root)?.add(uri);
    return true;
  } catch { return false; }
}

async function hydrateOnDemandSymbolImports(workspace: SemanticWorkspace, root: string,
  context: { qualifier: string; prefix: string }, cancelled: () => boolean): Promise<boolean> {
  const project = await composerProjectForRoot(root);
  if (!project || cancelled()) return false;
  const explicitFiles = [...new Set([...project.files, ...project.dependencies.flatMap((dependency) => dependency.files)]
    .map((path) => resolve(path)))].sort();
  let paths = explicitFiles;
  let complete = true;
  if (paths.length > 256) {
    const needle = context.prefix.length >= 3 ? context.prefix : context.qualifier.split('\\').at(-1) ?? '';
    if (!needle) return false;
    const matches = await portableCandidatePaths(paths, [needle], project, () => !cancelled(), 10_000, 3_000);
    if (!matches || cancelled()) return false;
    paths = [...matches.paths].sort();
    if (paths.length > 256) { paths = paths.slice(0, 256); complete = false; }
  }
  for (const path of paths) {
    if (cancelled()) return false;
    const uri = indexedUriForPath(root, path);
    const source = workspace.source(uri);
    if (source !== undefined) {
      // A removed function has no declaration identity to refresh by name.
      // Reuse this Composer file only after applying its current open buffer;
      // the asynchronous didChange publication may still be pending.
      const opened = documents.get(uri);
      if (opened) refreshOpenDocumentSourceForQuery(workspace, opened);
      continue;
    }
    if (!await hydrateNonPsr4TypeSource(workspace, root, path, project)) complete = false;
  }
  return complete;
}

function refreshStaleOpenFunctionSourceAt(workspace: SemanticWorkspace, uri: string, offset: number): void {
  // Resolve the call at the current buffer offset. A pending didChange can
  // leave this caller's indexed text shorter or longer than the open document.
  const caller = documents.get(uri);
  if (caller) refreshOpenDocumentSourceForQuery(workspace, caller);
  const names = [...new Set([...workspace.directCallFunctionNamesAt(uri, offset),
    ...workspace.variableValueFunctionNamesAt(uri, offset), ...workspace.memberReceiverFunctionNamesAt(uri, offset)])];
  for (const target of workspace.functionSourceUrisForNames(names)) {
    const opened = documents.get(target);
    if (opened) refreshOpenDocumentSourceForQuery(workspace, opened);
  }
}

async function hydrateNamedFunctionDependencies(workspace: SemanticWorkspace, root: string,
  names: readonly string[], cancelled: () => boolean): Promise<boolean> {
  for (const name of names) {
    if (cancelled()) return false;
    const parts = name.replace(/^\\/, '').split('\\');
    if (!await hydrateOnDemandSymbolImports(workspace, root,
      { qualifier: parts.slice(0, -1).join('\\'), prefix: parts.at(-1)! }, cancelled)) return false;
  }
  return !cancelled();
}

async function hydrateQueryFunctionDependencies(workspace: SemanticWorkspace, root: string,
  uri: string, offset: number, cancelled: () => boolean): Promise<boolean> {
  const names = [...new Set([...workspace.directCallFunctionNamesAt(uri, offset), ...workspace.variableValueFunctionNamesAt(uri, offset),
    ...workspace.memberReceiverFunctionNamesAt(uri, offset)])];
  const owners = [...workspace.variableValueOwnerTypeNamesAt(uri, offset), ...workspace.memberOwnerTypeNamesAt(uri, offset)];
  // Composer files can declare constructors as well as named functions. Keep
  // the same bounded, current-buffer-aware explicit-file hydration path.
  const unloadedOwners = owners.filter(name => !workspace.typeByFqcn(name));
  return hydrateNamedFunctionDependencies(workspace, root, [...new Set([...names, ...unloadedOwners])], cancelled);
}

async function hydrateOnDemandNamespaceTypeCandidates(workspace: SemanticWorkspace, root: string,
  context: { prefix: string; namespace: string; importedTypes: string[] }, qualified: boolean,
  cancelled: () => boolean): Promise<boolean | 'stale'> {
  const epoch = typeNameSearchEpochsByRoot.get(root) ?? 0;
  const stale = (): boolean => (typeNameSearchEpochsByRoot.get(root) ?? 0) !== epoch;
  const project = await composerProjectForRoot(root);
  if (stale()) return 'stale';
  if (!project || cancelled()) return false;
  const mappings = projectMappingsByRoot.get(root) ?? allPsr4Mappings(project);
  projectMappingsByRoot.set(root, mappings);
  for (const fqcn of context.importedTypes.slice(0, 64)) {
    if (cancelled()) return false;
    await hydrateCanonicalTypes(workspace, root, [fqcn], true);
    if (stale()) return 'stale';
  }
  const probe = `${context.namespace ? `${context.namespace}\\` : ''}__SoPhpCompletionProbe`;
  const directories = [...new Set(resolvePsr4Class(probe, mappings).map((path) => dirname(path)))];
  const candidates = new Set<string>();
  for (const directory of directories) {
    if (cancelled()) return false;
    let names: string[];
    try { names = await readdir(directory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      return false;
    }
    if (stale()) return 'stale';
    for (const name of names) {
      if (!name.toLowerCase().endsWith('.php')) continue;
      const className = name.slice(0, -4);
      if (!/^[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*$/u.test(className)
        || !className.toLowerCase().startsWith(context.prefix.toLowerCase())
        || isAutoloadPathExcluded(project, resolve(directory, name))) continue;
      candidates.add(`${context.namespace ? `${context.namespace}\\` : ''}${className}`);
    }
  }
  for (const fqcn of [...candidates].sort().slice(0, 64)) {
    if (cancelled()) return false;
    await hydrateCanonicalTypes(workspace, root, [fqcn], true);
    if (stale()) return 'stale';
  }
  if (context.prefix.length < 2) return false;
  const normalizedPrefix = context.prefix.toLowerCase();
  const cachedSearches = typeNameSearchesByRoot.get(root);
  // With two characters, show project classes before a broad vendor search
  // becomes useful. Keep the result incomplete so a longer prefix retries
  // against all Composer mappings, including dependencies and classmaps.
  const projectOnly = context.prefix.length === 2 && !qualified;
  const cachedProjectShort = projectShortTypeSearchesByRoot.get(root)?.get(normalizedPrefix);
  const cachedPrefix = !qualified && !projectOnly
    ? [...(cachedSearches?.keys() ?? [])].filter((prefix) => normalizedPrefix.startsWith(prefix))
      .sort((left, right) => right.length - left.length)[0]
    : undefined;
  const cachedFqcns = cachedPrefix ? cachedSearches?.get(cachedPrefix) : undefined;
  // A qualified name can only resolve inside its explicit namespace. The
  // directory probe above covers PSR-4; classmap, files and PSR-0 are below.
  // Scanning every vendor PSR-4 tree here delays the popup without adding a
  // candidate that can be used at this position.
  const global = qualified ? { fqcns: [], complete: true }
    : projectOnly && cachedProjectShort
    ? { fqcns: cachedProjectShort, complete: true }
    : projectOnly
    ? await (testPortableTypeSearch ? undefined : ripgrepPsr4Types(project, project.psr4, context.prefix, 256))
      ?? catalogTypesWithPrefix(await typeNameCatalogForRoot(`${root}\0project`, project, project.psr4), context.prefix, 256)
    : cachedFqcns
    ? { fqcns: cachedFqcns.filter((fqcn) => fqcn.slice(fqcn.lastIndexOf('\\') + 1).toLowerCase().startsWith(normalizedPrefix)), complete: true }
    : await (testPortableTypeSearch ? undefined : ripgrepPsr4Types(project, mappings, context.prefix))
      ?? catalogTypesWithPrefix(await typeNameCatalogForRoot(root, project, mappings), context.prefix);
  if (testPauseNextQueries.has('typeCompletionCandidates')) await pauseTestQuery('typeCompletionCandidates');
  if (stale()) return 'stale';
  if (projectOnly && global.complete) {
    const searches = projectShortTypeSearchesByRoot.get(root) ?? new Map<string, string[]>();
    searches.delete(normalizedPrefix);
    searches.set(normalizedPrefix, global.fqcns);
    if (searches.size > 16) searches.delete(searches.keys().next().value!);
    projectShortTypeSearchesByRoot.set(root, searches);
  }
  else if (!qualified && global.complete) {
    const searches = cachedSearches ?? new Map<string, string[]>();
    searches.delete(normalizedPrefix);
    searches.set(normalizedPrefix, global.fqcns);
    if (searches.size > 16) searches.delete(searches.keys().next().value!);
    typeNameSearchesByRoot.set(root, searches);
  }
  for (const fqcn of (projectOnly ? [...global.fqcns].sort().slice(0, 32) : global.fqcns)) {
    if (cancelled()) return false;
    await hydrateCanonicalTypes(workspace, root, [fqcn], true);
    if (stale()) return 'stale';
  }
  if (projectOnly) return false;
  const previousNonPsr4 = nonPsr4TypeSearchesByRoot.get(root)?.get(normalizedPrefix);
  const nonPsr4 = previousNonPsr4 ?? await nonPsr4TypeSourcePaths(project, context.prefix, cancelled);
  if (stale()) return 'stale';
  if (!previousNonPsr4 && (nonPsr4.complete || nonPsr4.paths.length)) {
    const searches = nonPsr4TypeSearchesByRoot.get(root) ?? new Map<string, typeof nonPsr4>();
    searches.set(normalizedPrefix, nonPsr4);
    if (searches.size > 16) searches.delete(searches.keys().next().value!);
    nonPsr4TypeSearchesByRoot.set(root, searches);
  }
  let nonPsr4Complete = nonPsr4.complete;
  for (const path of nonPsr4.paths) {
    if (cancelled()) return false;
    if (previousNonPsr4 && workspace.source(indexedUriForPath(root, path)) !== undefined) continue;
    if (!await hydrateNonPsr4TypeSource(workspace, root, path, project)) nonPsr4Complete = false;
    if (stale()) return 'stale';
  }
  return context.importedTypes.length <= 64 && candidates.size <= 64 && global.complete && nonPsr4Complete;
}

function psr0CompletionTypeIsLoadable(type: { uri: string; fqcn: string }, queryUri: string,
  psr0Mappings: Psr4Mapping[], psr4Mappings: Psr4Mapping[], explicitPaths: string[]): boolean {
  if (type.uri === queryUri) return true;
  const path = pathForUri(type.uri);
  if (!path) return true;
  if (!psr0Mappings.some((mapping) => mapping.directories.some((directory) => pathWithin(resolve(directory), path)))) return true;
  if (explicitPaths.some((entry) => pathWithin(resolve(entry), path))) return true;
  return [...resolvePsr0Class(type.fqcn, psr0Mappings), ...resolvePsr4Class(type.fqcn, psr4Mappings)]
    .some((candidate) => resolve(candidate) === resolve(path));
}

async function importNamespaceSegments(workspace: SemanticWorkspace, root: string, context: { qualifier: string; prefix: string },
  cancelled: () => boolean): Promise<{ names: string[]; complete: boolean } | 'stale'> {
  const epoch = typeNameSearchEpochsByRoot.get(root) ?? 0;
  const stale = (): boolean => (typeNameSearchEpochsByRoot.get(root) ?? 0) !== epoch;
  const project = await composerProjectForRoot(root);
  if (stale()) return 'stale';
  if (!project || cancelled()) return { names: [], complete: false };
  const mappings = projectMappingsByRoot.get(root) ?? allPsr4Mappings(project);
  projectMappingsByRoot.set(root, mappings);
  const qualifier = context.qualifier ? context.qualifier.split('\\') : [];
  const classmapRoots = [...new Set([...project.classmap, ...project.files,
    ...project.dependencies.flatMap((dependency) => [...dependency.classmap, ...dependency.files])].map((path) => resolve(path)))];
  const classmapOpen = classmapRoots.length > 0 && documents.all().some((document) => {
    const path = pathForUri(document.uri);
    return document.languageId === 'php' && path !== undefined && classmapRoots.some((base) => pathWithin(base, path));
  });
  const resultKey = `${context.qualifier}\\${context.prefix}`.toLowerCase();
  const cachedResult = classmapNamespaceResultsByRoot.get(root)?.get(resultKey);
  if (!classmapOpen && cachedResult?.epoch === epoch && cachedResult.workspace === workspace)
    return { names: cachedResult.names, complete: cachedResult.complete };
  const names = new Map<string, string>();
  let complete = true;
  let cacheable = true;
  const namespaceMappings = [
    ...mappings.map((mapping) => ({ mapping, psr0: false })),
    ...[...project.psr0, ...project.dependencies.flatMap((dependency) => dependency.psr0)]
      .filter((mapping) => !mapping.prefix || mapping.prefix.endsWith('\\'))
      .map((mapping) => ({ mapping, psr0: true })),
  ];
  for (const { mapping, psr0 } of namespaceMappings) {
    if (cancelled()) return { names: [], complete: false };
    const prefix = mapping.prefix.split('\\').filter(Boolean);
    if (qualifier.some((segment, index) => prefix[index] !== undefined
      && prefix[index]!.toLowerCase() !== segment.toLowerCase())) continue;
    if (qualifier.length < prefix.length) {
      const segment = prefix[qualifier.length]!;
      if (segment.toLowerCase().startsWith(context.prefix.toLowerCase())) names.set(segment.toLowerCase(), segment);
      continue;
    }
    const suffix = psr0 ? qualifier : qualifier.slice(prefix.length);
    for (const directory of mapping.directories) {
      if (cancelled()) return { names: [], complete: false };
      let entries: Dirent[];
      try { entries = await readdir(resolve(directory, ...suffix), { withFileTypes: true }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        complete = false; continue;
      }
      if (stale()) return 'stale';
      for (const entry of entries) {
        if (!/^[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*$/.test(entry.name)
          || !entry.name.toLowerCase().startsWith(context.prefix.toLowerCase())) continue;
        const path = resolve(directory, ...suffix, entry.name);
        if (isAutoloadPathExcluded(project, path)) continue;
        if (!entry.isDirectory()) {
          if (!entry.isSymbolicLink() || !await stat(path).then((value) => value.isDirectory(), () => false)) continue;
        }
        names.set(entry.name.toLowerCase(), entry.name);
      }
    }
  }
  if (classmapRoots.length) {
    const needle = context.prefix.length >= 3 ? context.prefix : qualifier.at(-1);
    const openPaths = documents.all().filter((document) => document.languageId === 'php')
      .flatMap((document) => {
        const path = pathForUri(document.uri);
        return path && classmapRoots.some((base) => pathWithin(base, path))
          && !isAutoloadPathExcluded(project, path)
          && (!needle || document.getText().toLowerCase().includes(needle.toLowerCase())) ? [resolve(path)] : [];
      });
    if (!needle || needle.length < 3) complete = false;
    let diskPaths: string[] = [];
    if (needle && needle.length >= 3) {
      const key = needle.toLowerCase();
      const cached = classmapNamespacePathsByRoot.get(root)?.get(key);
      if (cached?.epoch === epoch) {
        diskPaths = cached.paths;
        if (!cached.complete) complete = false;
      } else {
        const search = (testPortableTypeSearch ? undefined
          : await ripgrepCandidatePaths(project, [needle], process.platform === 'linux' ? '/usr/bin/rg' : 'rg', false, 3, classmapRoots, 64))
          ?? await portableCandidatePaths(classmapRoots, [needle], project, () => !cancelled(), 10_000, 1_000);
        if (stale()) return 'stale';
        if (!search) { complete = false; cacheable = false; }
        else {
          const matches = [...search.paths].filter((path) => !isAutoloadPathExcluded(project, path)).sort();
          diskPaths = matches.slice(0, 64);
          const found = { epoch, paths: diskPaths,
            complete: (!('complete' in search) || search.complete !== false) && matches.length <= 64 };
          const searches = classmapNamespacePathsByRoot.get(root) ?? new Map<string, typeof found>();
          searches.delete(key); searches.set(key, found);
          if (searches.size > 8) searches.delete(searches.keys().next().value!);
          classmapNamespacePathsByRoot.set(root, searches);
          if (!found.complete) complete = false;
        }
      }
    }
    if (stale()) return 'stale';
    const paths = [...new Set([...openPaths.sort(), ...diskPaths])];
    if (paths.length > 64) complete = false;
    const syntaxParser = await parser();
    for (const path of paths.slice(0, 64)) {
      if (cancelled()) return { names: [], complete: false };
      if (stale()) return 'stale';
      try {
        const information = await stat(path);
        if (!information.isFile() || information.size > indexLimits.maxFileSizeBytes) { complete = false; continue; }
        const uri = indexedUriForPath(root, path);
        const snapshot = await readTypeSourceSnapshot(path, uri);
        const current = selectTypeSourceSnapshot(uri, snapshot);
        if (!current) return 'stale';
        const { source, opened } = current;
        if (stale()) return 'stale';
        if (opened && documents.get(uri)?.getText() !== source) return 'stale';
        const parsed = syntaxParser.parseDeclarations(source, uri);
        let relevant = false;
        try {
          for (const declaration of parsed.declarations) {
            if (declaration.anonymous) continue;
            const namespace = declaration.fqcn.split('\\').slice(0, -1);
            if (qualifier.some((part, index) => namespace[index]?.toLowerCase() !== part.toLowerCase())) continue;
            if (namespace.length === qualifier.length) {
              if (declaration.name.toLowerCase().startsWith(context.prefix.toLowerCase())) relevant = true;
              continue;
            }
            const segment = namespace[qualifier.length]!;
            if (segment.toLowerCase().startsWith(context.prefix.toLowerCase())) {
              names.set(segment.toLowerCase(), segment);
              relevant = true;
            }
          }
        } finally { parsed.tree.delete(); }
        if (relevant) {
          if (opened) workspace.update(uri, source, true);
          else workspace.updateDeclarations(uri, source);
          indexedUrisByRoot.get(root)?.add(uri);
        }
      } catch { complete = false; }
    }
  }
  if (stale()) return 'stale';
  if (cancelled()) return { names: [], complete: false };
  const result = { names: [...names.values()].sort((left, right) => left.localeCompare(right)).slice(0, 64),
    complete: complete && names.size <= 64 };
  if (!classmapOpen && cacheable) {
    const results = classmapNamespaceResultsByRoot.get(root) ?? new Map<string, typeof result & { epoch: number; workspace: SemanticWorkspace }>();
    results.delete(resultKey); results.set(resultKey, { ...result, epoch, workspace });
    if (results.size > 32) results.delete(results.keys().next().value!);
    classmapNamespaceResultsByRoot.set(root, results);
  }
  return result;
}

function currentQueryDocument(document: TextDocument, token: { isCancellationRequested: boolean }, version: number): boolean {
  return !token.isCancellationRequested && documents.get(document.uri) === document && document.version === version;
}

function completionFilterText(name: string, prefix: string): string | undefined {
  const rank = completionMatchRank(name, prefix);
  return rank !== undefined && rank >= 3 ? `${prefix}${name}` : undefined;
}

function completionCallSnippet(name: string, parameters: readonly { name: string; defaultValue?: string; variadic: boolean }[]): string {
  const required = parameters.filter((parameter) => parameter.defaultValue === undefined && !parameter.variadic);
  if (!required.length) return parameters.length ? `${name}($0)` : `${name}()$0`;
  const argumentsText = required.map((parameter, index) => `\${${index + 1}:${parameter.name}}`).join(', ');
  return `${name}(${argumentsText})$0`;
}

const PHP_TOP_LEVEL_KEYWORDS = [
  'function', 'class', 'interface', 'trait', 'enum', 'namespace', 'use', 'const', 'declare',
  'final', 'abstract', 'readonly',
] as const;
const PHP_CLASS_MEMBER_KEYWORDS = [
  'function', 'public', 'protected', 'private', 'static', 'final', 'abstract', 'readonly', 'const', 'use', 'var',
] as const;
const PHP_DECLARATION_KEYWORDS = new Set([
  'function', 'class', 'interface', 'trait', 'enum', 'namespace', 'use', 'const', 'declare',
  'final', 'abstract', 'readonly', 'public', 'protected', 'private', 'static', 'global', 'var', 'case',
]);
const PHP_STATEMENT_KEYWORDS = [
  'return', 'if', 'foreach', 'for', 'while', 'do', 'switch', 'try', 'throw', 'echo', 'print',
  'unset', 'include', 'include_once', 'require', 'require_once', 'exit', 'die', 'new',
  'function', 'global', 'static', 'yield', 'yield from', 'break', 'continue',
] as const;
const PHP_EXPRESSION_KEYWORDS = [
  'new', 'clone', 'match', 'fn', 'function', 'static', 'array', 'isset', 'empty', 'include', 'include_once',
  'require', 'require_once', 'throw', 'true', 'false', 'null', 'yield', 'yield from',
] as const;
const PHP_MAGIC_METHOD_NAMES = [
  '__construct', '__destruct', '__call', '__callStatic', '__get', '__set', '__isset', '__unset',
  '__sleep', '__wakeup', '__serialize', '__unserialize', '__toString', '__invoke',
  '__set_state', '__clone', '__debugInfo',
] as const;

function phpMagicMethodNameCompletions(document: TextDocument, offset: number,
  workspace: SemanticWorkspace, declaration: PhpDeclarationNameCompletionContext): CompletionItem[] {
  if (declaration.kind !== 'function' || !declaration.prefix.startsWith('__')) return [];
  const context = workspace.phpKeywordCompletionContext(document.uri, offset);
  if (context?.kind !== 'class-member') return [];
  const modifiers = declaration.methodModifiers;
  if (!modifiers) return [];
  const staticMethods = ['__callStatic', '__set_state'];
  const nonPublicMethods = ['__construct', '__destruct', '__clone'];
  const version = phpVersionForUri(document.uri);
  const supportsSerialization = SUPPORTED_PHP_VERSIONS.indexOf(version) >= SUPPORTED_PHP_VERSIONS.indexOf('7.4');
  const hasParameters = hasFollowingCallParenthesis(document.getText(), declaration.end, Number(phpVersionForUri(document.uri)) >= 8);
  if (context.inEnum && !isSyntaxAvailable(version, '8.1')) return [];
  return PHP_MAGIC_METHOD_NAMES.filter((name) => (!context.inEnum || ['__call', '__callStatic', '__invoke'].includes(name))
    && (!modifiers.static || staticMethods.includes(name))
    && (modifiers.visibility === 'public' || nonPublicMethods.includes(name))
    && name.toLowerCase().startsWith(declaration.prefix.toLowerCase())
    && !declaration.declaredMethods?.includes(name.toLowerCase())
    && !declaration.inheritedFinalMethods?.some(method => method.name === name.toLowerCase()
      && (method.visibility !== 'private' || method.name === '__construct' || !isSyntaxAvailable(version, '8.0')))
    && (supportsSerialization || !['__serialize', '__unserialize'].includes(name)))
    .map((name, index) => ({
      label: name, kind: CompletionItemKind.Method, sortText: `!${String(index).padStart(3, '0')}${name}`,
      preselect: index === 0,
      insertTextFormat: hasParameters ? InsertTextFormat.PlainText : InsertTextFormat.Snippet,
      ...(!modifiers.static && staticMethods.includes(name) ? { additionalTextEdits: [{
        range: { start: document.positionAt(modifiers.functionStart), end: document.positionAt(modifiers.functionStart) }, newText: 'static ',
      }] } : {}),
      textEdit: { range: { start: document.positionAt(declaration.start), end: document.positionAt(declaration.end) },
        newText: hasParameters ? name : `${name}($0)` },
    }));
}

function phpKeywordCompletions(document: TextDocument, offset: number, typeContext: boolean,
  context: PhpKeywordCompletionContext | undefined, constantInitializer?: PhpInitializerCompletionKind): CompletionItem[] {
  if (document.languageId !== 'php') return [];
  if (!context || typeContext && context.kind !== 'class-member' && !constantInitializer) return [];
  const before = document.getText().slice(0, context.start);
  const statementStart = context.kind === 'statement' || context.kind === 'top-level';
  const constantKeywords = ['array', 'true', 'false', 'null',
    ...(['parameter', 'global-constant', 'attribute', 'static-local'].includes(constantInitializer ?? '') && isSyntaxAvailable(phpVersionForUri(document.uri), '8.1') ? ['new'] : []),
    ...(isSyntaxAvailable(phpVersionForUri(document.uri), '8.5')
      ? /\bstatic\s+$/u.test(before) ? ['function'] : ['static'] : [])];
  const candidates = constantInitializer ? constantKeywords : context.kind === 'class-member' ? PHP_CLASS_MEMBER_KEYWORDS
    : context.kind === 'expression' ? PHP_EXPRESSION_KEYWORDS
      : context.kind === 'statement' ? PHP_STATEMENT_KEYWORDS
        : [...PHP_TOP_LEVEL_KEYWORDS, ...PHP_STATEMENT_KEYWORDS];
  const version = phpVersionForUri(document.uri);
  const supported = (minimum: SupportedPhpVersion): boolean => SUPPORTED_PHP_VERSIONS.indexOf(version) >= SUPPORTED_PHP_VERSIONS.indexOf(minimum);
  const prefix = context.prefix.toLowerCase();
  const names: string[] = [...new Set<string>(candidates)].filter((keyword) => keyword.startsWith(prefix)
    && (prefix.length > 1 || constantInitializer && prefix.length === 0 || PHP_DECLARATION_KEYWORDS.has(keyword)
      && ['top-level', 'class-member'].includes(context.kind)
      || keyword === 'new' && context.kind !== 'class-member'
      || keyword === 'function' && ['top-level', 'class-member'].includes(context.kind)
      || keyword === 'class' && ['top-level', 'statement'].includes(context.kind)
      || keyword === 'return' && context.kind === 'statement' && context.inCallable)
    && (keyword !== 'fn' || supported('7.4'))
    && (keyword !== 'match' || supported('8.0'))
    && (keyword !== 'enum' || supported('8.1'))
    && (keyword !== 'readonly' || supported(context.kind === 'top-level' ? '8.2' : '8.1'))
    && (!['yield', 'yield from', 'global'].includes(keyword) || context.inCallable)
    && (!['yield', 'yield from'].includes(keyword) || context.propertyHookKind !== 'set')
    && (!['break', 'continue'].includes(keyword) || context.inLoop || keyword === 'break' && context.inSwitch)
    && (keyword !== 'throw' || statementStart || supported('8.0'))
    && (keyword !== 'static' || context.kind !== 'statement' || context.inCallable)
    && (keyword !== 'function' || context.kind !== 'expression' || /(?:=|\(|,|\breturn|\bthrow)\s*$/iu.test(before)
      || constantInitializer && /\bstatic\s+$/u.test(before)));
  if (context.inSwitch && statementStart) for (const keyword of ['case', 'default']) {
    if (keyword.startsWith(prefix)) names.push(keyword);
  }
  if (context.inEnum && context.kind === 'class-member' && supported('8.1') && 'case'.startsWith(prefix)) names.push('case');
  const wordEnd = offset + (/^[A-Za-z0-9_]*/u.exec(document.getText().slice(offset))?.[0].length ?? 0);
  return names.map((keyword, index) => ({
    label: keyword, kind: CompletionItemKind.Keyword,
    sortText: `!${String(index).padStart(3, '0')}${keyword}`, preselect: index === 0,
    textEdit: { range: { start: document.positionAt(context.start), end: document.positionAt(wordEnd) },
      newText: ['true', 'false', 'null'].includes(keyword) || /^[ \t]/u.test(document.getText()[wordEnd] ?? '')
        ? keyword : `${keyword} ` },
  }));
}

function phpCompletionTemplates(document: TextDocument, context: PhpKeywordCompletionContext | undefined,
  keywords: readonly CompletionItem[]): CompletionItem[] {
  if (!context) return [];
  const templates: Record<string, string> = context.kind === 'statement' || context.kind === 'top-level'
    ? {
      if: 'if (${1:condition}) {\n\t$0\n}',
      foreach: 'foreach (${1:iterable} as ${2:\\$item}) {\n\t$0\n}',
      try: 'try {\n\t$1\n} catch (\\\\Throwable ${2:\\$error}) {\n\t$0\n}',
      function: 'function ${1:name}(${2:parameters}): ${3:void} {\n\t$0\n}',
    } : context.kind === 'class-member'
      ? { function: 'function ${1:name}(${2:parameters}): ${3:void} {\n\t$0\n}' } : {};
  return keywords.flatMap((keyword) => {
    const name = String(keyword.label);
    const snippet = templates[name];
    return snippet && keyword.textEdit && 'range' in keyword.textEdit
      ? [{ label: `${name} block`, kind: CompletionItemKind.Keyword,
        filterText: name, sortText: `3${name}`, detail: 'PHP declaration or block',
        insertTextFormat: InsertTextFormat.Snippet,
        textEdit: { range: keyword.textEdit.range, newText: snippet } }] : [];
  });
}

connection.onCompletion(async ({ textDocument, position }, token) => {
  const timingStarted = testMode ? performance.now() : 0;
  try {
  const document = documents.get(textDocument.uri);
  if (!document || token.isCancellationRequested) return [];
  const queryVersion = document.version;
  if (testPauseNextQueries.has('completion')) await pauseTestQuery('completion');
  if (!await waitForQueryDependency(semanticProviderQueryReadiness, token)) return [];
  const workspace = await semanticForOpenQuery(document, token); if (!workspace) return [];
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  const offset = document.offsetAt(position);
  const initialContext = workspace.completionContext(document.uri, offset, Number(phpVersionForUri(document.uri)) >= 8);
  if (initialContext.kind !== 'member' && initialContext.kind !== 'variable') {
    if (!await waitForQueryDependency(semanticProviderReconciliation, token)) return [];
    if (!currentQueryDocument(document, token, queryVersion)) return [];
  }
  const deprecation = (location: SemanticLocation): Pick<CompletionItem, 'tags' | 'deprecated'> =>
    workspace.symbolDeprecation(location, phpVersionForUri(document.uri))
      ? { tags: [CompletionItemTag.Deprecated], deprecated: true } : {};
  if (document.languageId === 'php' && phpVersionForUri(document.uri).startsWith('7.')
    && workspace.isLegacyHashCommentAt(document.uri, offset)) return [];
  if (document.languageId === 'php' && !workspace.isPhpCodeContext(document.uri, offset)) return [];
  const routeParameterCall = await provenSymfonyRouteParameterCall(document, offset, workspace);
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  if (routeParameterCall) {
    const root = rootForUri(document.uri);
    if (root) {
      const routes = await availableSymfonyRoutes(root, () => token.isCancellationRequested);
      if (!currentQueryDocument(document, token, queryVersion) || externalSymfonyRoutes(document.uri)) return [];
      const route = routes.find((candidate) => candidate.name === routeParameterCall.routeName); if (!route) return [];
      const existing = new Set(routeParameterCall.existingKeys);
      const parameters = [...new Set([...route.path.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map((match) => match[1]!))];
      return parameters.filter((name) => name.startsWith(routeParameterCall.prefix) && !existing.has(name)).map((name) => ({
        label: name, kind: CompletionItemKind.Field, detail: `${route.name} path parameter`,
        textEdit: { range: { start: document.positionAt(routeParameterCall.start), end: document.positionAt(routeParameterCall.end) }, newText: symfonyRouteNameText(name, routeParameterCall.quote) },
      }));
    }
  }
  const routeCall = await provenSymfonyRouteCall(document, offset, workspace);
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  if (routeCall) {
    const root = rootForUri(document.uri);
    if (root) {
      const routes = await availableSymfonyRoutes(root, () => token.isCancellationRequested);
      if (!currentQueryDocument(document, token, queryVersion) || externalSymfonyRoutes(document.uri)) return [];
      return routes.filter((route) => route.name.startsWith(routeCall.prefix)).map((route) => ({
        label: route.name, kind: CompletionItemKind.Reference,
        detail: `${route.path} (${route.uri !== undefined ? 'source declaration' : 'runtime route'})`,
        textEdit: { range: { start: document.positionAt(routeCall.start), end: document.positionAt(routeCall.end) }, newText: symfonyRouteNameText(route.name, routeCall.quote) },
      }));
    }
  }
  const serviceRoot = rootForUri(document.uri);
  const serviceReference = document.languageId === 'php' ? symfonyAutowireServiceIdAt(document.getText(), offset)
    ?? (serviceRoot ? await provenSymfonyContainerServiceReference(document, offset, workspace, serviceRoot) : undefined) : undefined;
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  if (serviceReference) return symfonyServiceCatalog(rootForUri(document.uri)).filter((service) => service.id.startsWith(document.getText().slice(serviceReference.start, offset))).map((service) => ({
    label: service.id,
    kind: CompletionItemKind.Reference,
    detail: service.className,
    textEdit: { range: { start: document.positionAt(serviceReference.start), end: document.positionAt(serviceReference.end) }, newText: service.id },
  }));
  if (serviceRoot && document.languageId === 'php') {
    refreshStaleOpenFunctionSourceAt(workspace, document.uri, offset);
    const names = workspace.directCallFunctionNamesAt(document.uri, offset);
    if (names.length) {
      if (!workspace.signatures(document.uri, offset).length
        && !await hydrateNamedFunctionDependencies(workspace, serviceRoot, names,
          () => !currentQueryDocument(document, token, queryVersion))) return [];
      if (!currentQueryDocument(document, token, queryVersion)) return [];
      const parameterTypes = workspace.directFunctionParameterTypeNamesAt(document.uri, offset);
      if (parameterTypes.length) {
        await hydrateCanonicalTypes(workspace, serviceRoot, parameterTypes);
        if (!currentQueryDocument(document, token, queryVersion)) return [];
      }
    }
  }
  const attributeConstructorType = document.languageId === 'php' ? workspace.attributeConstructorTypeAt(document.uri, offset) : undefined;
  if (serviceRoot && document.languageId === 'php') {
    const callOwners = workspace.memberCallOwnerTypeNamesAt(document.uri, offset);
    if (attributeConstructorType || callOwners.length || workspace.isMemberCompletionContext(document.uri, offset)) {
      refreshStaleOpenTypeSourceAt(workspace, document.uri, offset,
        [...callOwners, ...(attributeConstructorType ? [attributeConstructorType] : [])]);
    }
  }
  if (attributeConstructorType && serviceRoot && !workspace.typeByFqcn(attributeConstructorType))
    await hydrateCanonicalTypes(workspace, serviceRoot, [attributeConstructorType]);
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  const supportsPhp80 = SUPPORTED_PHP_VERSIONS.indexOf(phpVersionForUri(document.uri))
    >= SUPPORTED_PHP_VERSIONS.indexOf('8.0');
  const supportsEnums = SUPPORTED_PHP_VERSIONS.indexOf(phpVersionForUri(document.uri))
    >= SUPPORTED_PHP_VERSIONS.indexOf('8.1');
  if (serviceRoot && document.languageId === 'php') {
    const arrayOwners = workspace.arrayAccessOwnerTypeNamesAt(document.uri, offset);
    if (arrayOwners.length) {
      refreshStaleOpenTypeSourceAt(workspace, document.uri, offset, arrayOwners);
      await hydrateMemberOwnerChain(workspace, serviceRoot,
        () => workspace.arrayAccessOwnerTypeNamesAt(document.uri, offset), () => false,
        () => !currentQueryDocument(document, token, queryVersion));
      if (!currentQueryDocument(document, token, queryVersion)) return [];
    }
  }
  let completionContext = workspace.completionContext(document.uri, offset, supportsPhp80);
  if (serviceRoot && completionContext.kind === 'declaration-name'
    && completionContext.declaration.kind === 'function'
    && completionContext.declaration.prefix.startsWith('__') && completionContext.declaration.ownerFqcn) {
    const ownerFqcn = completionContext.declaration.ownerFqcn;
    await hydrateMemberOwnerChain(workspace, serviceRoot,
      () => workspace.directDeclarationDependencies(ownerFqcn), () => false,
      () => !currentQueryDocument(document, token, queryVersion));
    if (!currentQueryDocument(document, token, queryVersion)) return [];
    completionContext = workspace.completionContext(document.uri, offset, supportsPhp80);
  }
  const initializer = workspace.initializerCompletionContext(document.uri, offset);
  const constantInitializer = initializer === 'static-local' && isSyntaxAvailable(phpVersionForUri(document.uri), '8.3')
    ? undefined : initializer;
  const constantCallable = Boolean(constantInitializer && isSyntaxAvailable(phpVersionForUri(document.uri), '8.5'));
  const constantCallableEdit = (name: string, start: number, end: number): TextEdit | undefined => {
    const source = document.getText(), opening = nextPhpTokenOffset(source, end);
    if (opening === undefined || source[opening] !== '(') return {
      range: { start: document.positionAt(start), end: document.positionAt(end) }, newText: `${name}(...)`,
    };
    const argument = nextPhpTokenOffset(source, opening + 1);
    if (argument !== undefined && source[argument] === ')') return {
      range: { start: document.positionAt(start), end: document.positionAt(argument + 1) },
      newText: name + source.slice(end, argument) + '...)',
    };
    const closing = argument !== undefined && source.startsWith('...', argument)
      ? nextPhpTokenOffset(source, argument + 3) : undefined;
    if (closing !== undefined && source[closing] === ')') return {
      range: { start: document.positionAt(start), end: document.positionAt(end) }, newText: name,
    };
    return undefined;
  };
  if (completionContext.kind === 'declaration-name') {
    const declaration = completionContext.declaration;
    if (declaration.kind === 'function')
      return phpMagicMethodNameCompletions(document, offset, workspace, declaration);
    if (declaration.kind !== 'type' || declaration.declaration === 'enum' && !supportsEnums) return [];
    const sourcePath = pathForUri(document.uri);
    const fileName = sourcePath && basename(sourcePath).replace(/\.php$/iu, '');
    if (!fileName || !/^[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*$/u.test(fileName)
      || !fileName.toLowerCase().startsWith(declaration.prefix.toLowerCase())
      || fileName.toLowerCase() === declaration.prefix.toLowerCase()
      || !workspace.declarationTypeNameAvailable(document.uri, offset, fileName)) return [];
    return [{ label: fileName,
      kind: declaration.declaration === 'interface' ? CompletionItemKind.Interface
        : declaration.declaration === 'enum' ? CompletionItemKind.Enum : CompletionItemKind.Class,
      detail: 'Current file name', sortText: '!000', preselect: true,
      textEdit: { range: { start: document.positionAt(declaration.start), end: document.positionAt(declaration.end) },
        newText: fileName } }];
  }
  if (!supportsPhp80 && completionContext.kind === 'member'
    && /\?->\s*\$?[A-Za-z0-9_\x80-\xff]*$/u.test(document.getText().slice(0, offset))) return [];
  if (completionContext.kind === 'array-access-key') return completionContext.arrayKeys.keys.map((key, index) => {
    const quotedKey = quoteCompletionLiteral(key.name, completionContext.arrayKeys.quote);
    return {
      label: key.name,
      filterText: document.getText().slice(completionContext.arrayKeys.start, offset).startsWith(completionContext.arrayKeys.quote)
        ? quotedKey : key.name,
      kind: CompletionItemKind.Field,
      sortText: `0${String(index).padStart(6, '0')}`,
      detail: key.optional ? 'Optional array key' : 'Array key',
      textEdit: {
        range: {start: document.positionAt(completionContext.arrayKeys.start), end: document.positionAt(completionContext.arrayKeys.end)},
        newText: quotedKey,
      },
    };
  });
  if (completionContext.kind === 'shape-key') return completionContext.shapeKeys.keys.map((key, index) => {
    const quotedKey = quoteCompletionLiteral(key.name, completionContext.shapeKeys.quote);
    return ({
    label: key.name,
    filterText: document.getText().slice(completionContext.shapeKeys.start, offset).startsWith(completionContext.shapeKeys.quote)
      ? quotedKey : key.name,
    kind: CompletionItemKind.Field,
    sortText: `0${String(index).padStart(6, '0')}`,
    detail: key.optional ? 'Optional array key' : 'Required array key',
    textEdit: {
      range: { start: document.positionAt(completionContext.shapeKeys.start), end: document.positionAt(completionContext.shapeKeys.end) },
      newText: `${quotedKey}${completionContext.shapeKeys.hasArrow ? '' : ' => '}`,
    },
  }); });
  const rankBlankInitializerValues = Boolean(constantInitializer && completionContext.kind === 'general'
    && completionContext.keywordContext?.prefix === '');
  const expectedValues = (completionContext.kind === 'named-argument' || completionContext.kind === 'general'
    ? completionContext.expectedValues : []).filter((value) =>
    !value.label.includes('::') || supportsEnums).map((value, index) => {
    const prefix = document.getText().slice(value.start, offset);
    const literalContent = /^(['"])(.*)\1$/su.exec(value.label)?.[2];
    const enumCase = value.label.includes('::') ? value.label.split('::').at(-1) : undefined;
    const filterLabel = enumCase && completionMatchRank(enumCase, prefix) !== undefined ? enumCase
      : literalContent !== undefined && !/^['"]/u.test(prefix) ? literalContent : value.label;
    return {
      label: value.label,
      kind: value.label.includes('::') ? CompletionItemKind.EnumMember : CompletionItemKind.Value,
      sortText: `${rankBlankInitializerValues ? '!!' : '0'}${String(index).padStart(6, '0')}`,
      preselect: rankBlankInitializerValues && index === 0 ? true : undefined,
      filterText: enumCase ? filterLabel.toLowerCase().startsWith(prefix.toLowerCase())
        ? prefix + filterLabel.slice(prefix.length) : `${prefix}${filterLabel}`
        : completionMatchRank(filterLabel, prefix) === undefined ? `${prefix}${filterLabel}`
          : literalContent !== undefined ? filterLabel : undefined,
      detail: 'Compatible value',
      textEdit: { range: { start: document.positionAt(value.start), end: document.positionAt(value.end) },
        newText: value.insertText },
    };
  });
  if (completionContext.kind === 'general' && completionContext.quotedValue) return expectedValues;
  const blankTypedExpression = (completionContext.kind === 'named-argument' || completionContext.kind === 'general')
    && completionContext.bareVariables !== undefined;
  const bareVariables = (constantInitializer ? [] : (completionContext.kind === 'named-argument' || completionContext.kind === 'general'
    ? completionContext.bareVariables : undefined) ?? []).map((variable, index) => ({
    label: variable.name,
    kind: CompletionItemKind.Variable,
    sortText: variable.compatibilityRank === 2
      ? `2${String(index).padStart(6, '0')}`
      : `!${variable.compatibilityRank}${String(index).padStart(6, '0')}`,
    textEdit: { range: { start: position, end: position }, newText: variable.name },
  }));
  const namedArguments = (completionContext.kind === 'named-argument'
    ? completionContext.namedArguments : []).map((parameter, index) => ({
    label: `${parameter.name}:`,
    insertText: `${parameter.name}: `,
    kind: CompletionItemKind.Field,
    sortText: `1${String(index).padStart(6, '0')}`,
    detail: parameter.type ? `${parameter.name}: ${parameter.type}` : parameter.name,
  }));
  if (completionContext.kind === 'named-argument') return completionContext.blankValue
    ? [...expectedValues, ...bareVariables, ...namedArguments] : namedArguments;
  const memberRoot = rootForUri(document.uri);
  if (memberRoot && completionContext.kind === 'member') {
    const source = document.getText();
    if (/\bcreateQueryBuilder\s*\(/.test(source) && /\bgetQuery\s*\(/.test(source))
      await hydrateCanonicalTypes(workspace, memberRoot, ['Doctrine\\ORM\\EntityManagerInterface', 'Doctrine\\ORM\\EntityRepository']);
    await ensureDoctrineQueryFacts(memberRoot, workspace);
    if (!currentQueryDocument(document, token, queryVersion)) return [];
  }
  let resolvedMembers = completionContext.kind === 'member' ? workspace.completeMembers(document.uri, offset) : [];
  if (!resolvedMembers.length && completionContext.kind === 'member') {
    const root = rootForUri(document.uri);
    if (root) {
      const complete = await hydrateQueryFunctionDependencies(workspace, root, document.uri, offset,
        () => !currentQueryDocument(document, token, queryVersion));
      if (!complete || !currentQueryDocument(document, token, queryVersion)) return [];
      resolvedMembers = workspace.completeMembers(document.uri, offset);
    }
    let frontier = workspace.memberOwnerTypeNamesAt(document.uri, offset);
    if (!frontier.length) frontier = workspace.unresolvedTypeReferences(document.uri).map((item) => item.fqcn);
    const visited = new Set<string>();
    for (let depth = 0; root && depth < 4 && !resolvedMembers.length && !token.isCancellationRequested; depth += 1) {
      const candidates = frontier.filter((fqcn) => !visited.has(fqcn.toLowerCase()));
      if (!candidates.length) break;
      candidates.forEach((fqcn) => visited.add(fqcn.toLowerCase()));
      await hydrateCanonicalTypes(workspace, root, candidates);
      if (!currentQueryDocument(document, token, queryVersion)) break;
      await ensureDoctrineQueryFacts(root, workspace);
      resolvedMembers = workspace.completeMembers(document.uri, offset);
      frontier = [...workspace.memberOwnerTypeNamesAt(document.uri, offset),
        ...candidates.flatMap((fqcn) => workspace.directDeclarationDependencies(fqcn))];
    }
    if (!currentQueryDocument(document, token, queryVersion)) return [];
  }
  if (completionContext.kind === 'member' && !resolvedMembers.length) {
    // An unresolved member may require a provider's synthetic facts. Retain
    // that dependency instead of treating an empty pending list as final.
    if (!await waitForQueryDependency(semanticProviderReconciliation, token)) return [];
    if (!currentQueryDocument(document, token, queryVersion)) return [];
    resolvedMembers = workspace.completeMembers(document.uri, offset);
  }
  const memberPrefix = /(?:\?->|->|::)\s*\$?([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)?$/u
    .exec(document.getText().slice(0, offset))?.[1] ?? '';
  const memberStart = offset - memberPrefix.length - (document.getText()[offset - memberPrefix.length - 1] === '$' ? 1 : 0);
  const memberEnd = offset + (/^[A-Za-z0-9_\x80-\xff]*/u.exec(document.getText().slice(offset))?.[0].length ?? 0);
  const memberHasCall = hasFollowingCallParenthesis(document.getText(), memberEnd, Number(phpVersionForUri(document.uri)) >= 8);
  const members = resolvedMembers.filter((member) => supportsEnums
    || member.constantKind !== 'enum-case' && workspace.typeByFqcn(member.calledOnFqcn)?.kind !== 'enum')
    .filter(member => !constantInitializer || member.kind === 'constant'
      || member.synthetic === 'enum-native' && isSyntaxAvailable(phpVersionForUri(document.uri), '8.2')
      || constantCallable && member.kind === 'method' && member.static && constantCallableEdit(member.name, memberStart, memberEnd))
    .map((member, index) => ({
    ...deprecation(member),
    label: member.kind === 'property' && member.static ? `$${member.name}` : member.name,
    kind: member.kind === 'method' ? CompletionItemKind.Method : member.kind === 'property' ? CompletionItemKind.Property
      : member.constantKind === 'enum-case' ? CompletionItemKind.EnumMember : CompletionItemKind.Constant,
    sortText: `0${String(index).padStart(6, '0')}`,
    filterText: completionFilterText(member.name, memberPrefix),
    insertTextFormat: member.kind === 'method' && !memberHasCall && !constantCallable ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
    textEdit: constantCallable && member.kind === 'method' ? constantCallableEdit(member.name, memberStart, memberEnd) : { range: { start: document.positionAt(memberStart), end: document.positionAt(memberEnd) },
      newText: member.kind === 'method' && !memberHasCall
        ? constantCallable ? `${member.name}(...)` : completionCallSnippet(member.name, member.parameters)
        : member.kind === 'property' && member.static ? `$${member.name}` : member.name },
    detail: member.kind === 'method'
      ? `${member.fqcn}(${member.parameters.map(displayPhpParameter).join(', ')})${member.returnType ? `: ${member.returnType}` : ''}`
      : `${member.fqcn}${member.returnType ? `: ${member.returnType}` : ''}${member.value ? ` = ${member.value}` : ''}`,
  }));
  // Member matching includes case, word initials and substrings. The client
  // cannot reproduce that matching by filtering an old complete list.
  if (completionContext.kind === 'member') return { isIncomplete: true, items: members };
  if (completionContext.kind === 'variable') {
    if (constantInitializer) return [];
    let documentIdentity = completionDocumentIdentities.get(document);
    if (documentIdentity === undefined) {
      documentIdentity = ++nextCompletionDocumentIdentity; completionDocumentIdentities.set(document, documentIdentity);
    }
    return completionContext.variables.names.map((name, index) => ({
    label: name,
    kind: CompletionItemKind.Variable,
    sortText: `0${String(index).padStart(6, '0')}`,
    data: { kind: 'variable-detail', uri: document.uri, version: queryVersion, documentIdentity, offset, variable: name },
    textEdit: { range: { start: document.positionAt(completionContext.variables.start), end: document.positionAt(completionContext.variables.end) }, newText: name },
    }));
  }
  const root = rootForUri(document.uri);
  if (completionContext.kind === 'symbol-import') {
    const symbolImport = completionContext.symbolImport;
    const complete = indexingMode === 'onDemand' && root
      ? await hydrateOnDemandSymbolImports(workspace, root, symbolImport, () => token.isCancellationRequested)
      : true;
    if (!currentQueryDocument(document, token, queryVersion)) return [];
    const allSymbols = symbolImport.kind === 'function' ? workspace.workspaceFunctions() : workspace.workspaceConstants();
    const qualifier = symbolImport.qualifier.toLowerCase();
    const prefix = symbolImport.prefix.toLowerCase();
    const source = document.getText();
    const importWordEnd = offset + (/^[A-Za-z0-9_\x80-\xff]*/u.exec(source.slice(offset))?.[0].length ?? 0);
    const groupedFilterText = symbolImport.replacementStart === undefined ? undefined
      : source.slice(symbolImport.replacementStart, symbolImport.replacementEnd ?? offset);
    const importCompletionEdit = (name: string): TextEdit => {
      const wordEnd = symbolImport.replacementEnd ?? importWordEnd;
      const end = wordEnd + (name.endsWith('\\') && source[wordEnd] === '\\' ? 1 : 0);
      return symbolImport.replacementStart === undefined
      ? { range: { start: document.positionAt(offset - symbolImport.prefix.length), end: document.positionAt(end) },
        newText: name }
      : { range: { start: document.positionAt(symbolImport.replacementStart),
        end: document.positionAt(end) },
        newText: `${source.slice(symbolImport.replacementStart, offset - symbolImport.prefix.length)}${name}${source[symbolImport.replacementEnd! - 1] === '}' ? '}' : ''}` };
    };
    const names = new Map<string, string>();
    const symbols = allSymbols.flatMap((symbol) => {
      const parts = symbol.fqcn.split('\\'); const name = parts.pop()!;
      const namespace = parts.join('\\');
      if (namespace.toLowerCase() === qualifier) return name.toLowerCase().startsWith(prefix) ? [symbol] : [];
      if (!namespace.toLowerCase().startsWith(qualifier ? `${qualifier}\\` : '')) return [];
      const rest = namespace.slice(qualifier ? symbolImport.qualifier.length + 1 : 0);
      const segment = rest.split('\\')[0]!;
      if (segment.toLowerCase().startsWith(prefix)) names.set(segment.toLowerCase(), segment);
      return [];
    }).sort((left, right) => left.name.localeCompare(right.name) || left.fqcn.localeCompare(right.fqcn));
    const modules = [...names.values()].sort((left, right) => left.localeCompare(right)).map((name, index) => ({
      label: `${name}\\`, kind: CompletionItemKind.Module,
      detail: `${symbolImport.qualifier ? `${symbolImport.qualifier}\\` : ''}${name}\\`,
      sortText: `0${String(index).padStart(6, '0')}`,
      filterText: groupedFilterText,
      textEdit: importCompletionEdit(`${name}\\`),
    }));
    const candidates = symbols.map((symbol, index) => ({
      ...deprecation(symbol),
      label: symbol.name,
      kind: symbolImport.kind === 'function' ? CompletionItemKind.Function : CompletionItemKind.Constant,
      detail: symbol.fqcn,
      sortText: `1${String(index).padStart(6, '0')}`,
      filterText: groupedFilterText,
      textEdit: importCompletionEdit(symbol.name),
    }));
    const items = [...modules, ...candidates].slice(0, 64);
    return complete && modules.length + candidates.length <= 64 ? items : { isIncomplete: true, items };
  }
  let typeContext = completionContext.typeContext;
  // At top level `readonly` can only start a class declaration. In a class
  // body it can also start a typed property, so keep type candidates there.
  const readonlyClassKeyword = completionContext.keywordContext?.kind === 'top-level'
    && /\breadonly\s+$/u.test(document.getText().slice(0, completionContext.keywordContext.start));
  if (readonlyClassKeyword) typeContext = undefined;
  const keywords = phpKeywordCompletions(document, offset, Boolean(typeContext), completionContext.keywordContext, constantInitializer);
  const templates = constantInitializer ? [] : phpCompletionTemplates(document, completionContext.keywordContext, keywords);
  // Declaration keyword intent is shared by every named declaration and
  // modifier. A partial keyword can otherwise prefix hundreds of builtins.
  const functionWord = completionIdentifierPrefix(document.getText(), offset);
  const declarationKeywordIntent = Boolean(completionContext.keywordContext
    && completionContext.keywordContext.kind !== 'expression'
    && (functionWord?.length ?? 0) >= 2
    && keywords.some((item) => PHP_DECLARATION_KEYWORDS.has(String(item.label))));
  const completeDeclarationKeyword = declarationKeywordIntent && PHP_DECLARATION_KEYWORDS.has(functionWord?.toLowerCase() ?? '');
  // `public func` can still be a property type. Once the full declaration
  // keyword is present, matching class names are no longer useful here.
  if (completeDeclarationKeyword) typeContext = undefined;
  // A proven blank value already has scoped values. Enumerating every function
  // without a prefix floods large Composer projects; typing a prefix restores them.
  const functionSuffix = /^[A-Za-z0-9_\x80-\xff]*/u.exec(document.getText().slice(offset))?.[0] ?? '';
  const functionCandidates = (typeContext || declarationKeywordIntent || blankTypedExpression
    || constantInitializer && (!constantCallable || !functionWord) ? []
    : workspace.completeFunctions(document.uri, offset)).filter(callable => !constantCallable
      || constantCallableEdit(callable.name, offset - (functionWord?.length ?? 0), offset + functionSuffix.length));
  const wholeFunctionWord = (functionWord ?? '') + functionSuffix;
  const functionRankingWord = functionSuffix && functionCandidates.some(callable => callable.name.toLowerCase() === wholeFunctionWord.toLowerCase())
    ? wholeFunctionWord : functionWord ?? '';
  // Preserve a known identifier at a middle cursor; a misspelled suffix must not
  // withdraw prefix matches or guess another function's spelling.
  const functions = functionCandidates.sort((left, right) => (completionMatchRank(left.name, functionRankingWord) ?? 5)
    - (completionMatchRank(right.name, functionRankingWord) ?? 5)).map((callable, index) => {
    const insertion = callable.importFqfn ? workspace.importInsertion(document.uri, offset, callable.importFqfn, 'function') : undefined;
    const position = insertion ? document.positionAt(insertion.offset) : undefined;
    const wordEnd = offset + functionSuffix.length;
    const hasCall = hasFollowingCallParenthesis(document.getText(), wordEnd, Number(phpVersionForUri(document.uri)) >= 8);
    return {
      ...deprecation(callable),
      label: callable.name,
      kind: CompletionItemKind.Function,
      filterText: functionSuffix && callable.name.toLowerCase() === wholeFunctionWord.toLowerCase()
        ? functionWord : completionFilterText(callable.name, functionWord ?? ''),
      insertTextFormat: hasCall || constantCallable ? InsertTextFormat.PlainText : InsertTextFormat.Snippet,
      textEdit: constantCallable ? constantCallableEdit(callable.name, offset - (functionWord?.length ?? 0), wordEnd) : { range: { start: document.positionAt(offset - (functionWord?.length ?? 0)), end: document.positionAt(wordEnd) },
        newText: hasCall ? callable.name : constantCallable ? `${callable.name}(...)` : completionCallSnippet(callable.name, callable.parameters) },
      detail: `${callable.fqcn}(${callable.parameters.map(displayPhpParameter).join(', ')})${callable.returnType ? `: ${callable.returnType}` : ''}`,
      sortText: callable.compatibilityRank === undefined
        ? `0${String(index).padStart(6, '0')}`
        : `0${completionMatchRank(callable.name, functionRankingWord) ?? 5}${callable.compatibilityRank}0${String(index).padStart(6, '0')}`,
      additionalTextEdits: insertion && position ? [{ range: { start: position, end: position }, newText: insertion.text }] : undefined,
    };
  });
  const constants = (typeContext || declarationKeywordIntent || blankTypedExpression ? []
    : workspace.completeConstants(document.uri, offset)).map((constant, index) => {
    const insertion = constant.importFqcn ? workspace.importInsertion(document.uri, offset, constant.importFqcn, 'const') : undefined;
    const position = insertion ? document.positionAt(insertion.offset) : undefined;
    return {
      ...deprecation(constant),
      label: constant.name,
      kind: CompletionItemKind.Constant,
      filterText: completionFilterText(constant.name, functionWord ?? ''),
      detail: `${constant.fqcn}${constant.type ? `: ${constant.type}` : ''}${constant.value ? ` = ${constant.value}` : ''}`,
      sortText: constant.compatibilityRank === undefined
        ? `1${String(index).padStart(6, '0')}`
        : `0${completionMatchRank(constant.name, functionWord ?? '') ?? 5}${constant.compatibilityRank}1${String(index).padStart(6, '0')}`,
      additionalTextEdits: insertion && position ? [{ range: { start: position, end: position }, newText: insertion.text }] : undefined,
    };
  });
  const importNamespaceContext = completeDeclarationKeyword ? undefined : workspace.namespaceImportContext(document.uri, offset);
  const namespaceContext = completeDeclarationKeyword ? undefined : importNamespaceContext
    ?? (typeContext?.replacementStart !== undefined
      ? { qualifier: typeContext.namespace, prefix: typeContext.prefix } : undefined)
    ?? workspace.namespaceTypeContext(document.uri, offset);
  const qualifiedTypeContext = Boolean(typeContext && (importNamespaceContext || typeContext.replacementStart !== undefined
    || document.getText()[offset - typeContext.prefix.length - 1] === '\\'));
  let [segments, typeOutcome] = await Promise.all([
    namespaceContext && root ? importNamespaceSegments(workspace, root, namespaceContext, () => token.isCancellationRequested)
      : Promise.resolve(undefined),
    (indexingMode === 'onDemand' || importNamespaceContext !== undefined) && typeContext && root
      ? hydrateOnDemandNamespaceTypeCandidates(workspace, root, typeContext, qualifiedTypeContext,
        () => token.isCancellationRequested)
      : Promise.resolve(undefined),
  ]);
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  // A file event can invalidate the candidate search while the document itself
  // remains current. VS Code does not re-request an empty incomplete list when
  // the user stops typing, so recover successive watcher invalidations inside
  // this request. Bound recovery time and retain document/cancellation checks;
  // a continuous stream of project changes must not keep a request alive.
  const candidateRecoveryDeadline = performance.now() + 1_000;
  while ((segments === 'stale' || typeOutcome === 'stale')
    && currentQueryDocument(document, token, queryVersion)
    && performance.now() < candidateRecoveryDeadline) {
    await yieldToEventLoop();
    if (!currentQueryDocument(document, token, queryVersion)) return [];
    const recoveryCancelled = (): boolean => !currentQueryDocument(document, token, queryVersion)
      || performance.now() >= candidateRecoveryDeadline;
    [segments, typeOutcome] = await Promise.all([
      segments === 'stale' && namespaceContext && root
        ? importNamespaceSegments(workspace, root, namespaceContext, recoveryCancelled)
        : Promise.resolve(segments),
      typeOutcome === 'stale' && (indexingMode === 'onDemand' || importNamespaceContext !== undefined) && typeContext && root
        ? hydrateOnDemandNamespaceTypeCandidates(workspace, root, typeContext, qualifiedTypeContext,
          recoveryCancelled)
        : Promise.resolve(typeOutcome),
    ]);
  }
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  if (segments === 'stale' || typeOutcome === 'stale') return { isIncomplete: true, items: [] };
  const namespaceCandidatesComplete = segments?.complete ?? true;
  const namespaceWordEnd = offset + (/^[A-Za-z0-9_\x80-\xff]*/u.exec(document.getText().slice(offset))?.[0].length ?? 0);
  const namespaceEnd = typeContext?.replacementEnd ?? namespaceWordEnd;
  const namespaceReplacementEnd = namespaceEnd + (document.getText()[namespaceEnd] === '\\' ? 1 : 0);
  let namespaceItems: CompletionItem[] = [];
  if (segments && namespaceContext) namespaceItems = segments.names.map((name, index) => ({
    label: `${name}\\`, kind: CompletionItemKind.Module,
    detail: `${namespaceContext.qualifier ? `${namespaceContext.qualifier}\\` : ''}${name}\\`,
    sortText: `0${String(index).padStart(6, '0')}`, preselect: index === 0,
    filterText: typeContext?.replacementStart === undefined ? undefined
      : document.getText().slice(typeContext.replacementStart, typeContext.replacementEnd ?? offset),
    textEdit: typeContext?.replacementStart === undefined
      ? { range: { start: document.positionAt(offset - namespaceContext.prefix.length),
        end: document.positionAt(namespaceReplacementEnd) }, newText: `${name}\\` }
      : { range: { start: document.positionAt(typeContext.replacementStart),
        end: document.positionAt(namespaceReplacementEnd) },
      newText: `${document.getText().slice(typeContext.replacementStart, offset - namespaceContext.prefix.length)}${name}\\${document.getText()[typeContext.replacementEnd! - 1] === '}' ? '}' : ''}` },
  }));
  let typeCandidatesComplete = typeOutcome ?? true;
  const allTypes = completeDeclarationKeyword ? [] : workspace.completeTypes(document.uri, offset)
    .filter((type) => type.kind !== 'enum' || supportsEnums);
  const project = root && allTypes.length ? await composerProjectForRoot(root) : undefined;
  const psr4Mappings = root && project ? projectMappingsByRoot.get(root) ?? allPsr4Mappings(project) : [];
  const psr0Mappings = project ? [...project.psr0, ...project.dependencies.flatMap((dependency) => dependency.psr0)] : [];
  const explicitPaths = project ? [...project.classmap, ...project.files,
    ...project.dependencies.flatMap((dependency) => [...dependency.classmap, ...dependency.files])].map((path) => resolve(path)) : [];
  const types = psr0Mappings.length ? allTypes.filter((type) => psr0CompletionTypeIsLoadable(type, document.uri,
    psr0Mappings, psr4Mappings, explicitPaths)) : allTypes;
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  if (types.length > 64) typeCandidatesComplete = false;
  const typeSource = document.getText();
  const constructing = typeContext?.constructKind === 'class';
  const wordEnd = offset + (/^[A-Za-z0-9_\x80-\xff]*/u.exec(typeSource.slice(offset))?.[0].length ?? 0);
  const addConstructorCall = constructing && !hasFollowingCallParenthesis(typeSource, wordEnd, Number(phpVersionForUri(document.uri)) >= 8);
  const typeItems = types.slice(0, 64).map((type, index) => {
    const insertion = type.importFqcn ? workspace.importInsertion(document.uri, offset, type.importFqcn) : undefined;
    const position = insertion ? document.positionAt(insertion.offset) : undefined;
    const addCall = type.kind === 'class' && addConstructorCall;
    const name = `${typeContext?.replacementStart === undefined ? ''
      : typeSource.slice(typeContext.replacementStart, offset - typeContext.prefix.length)}${type.name}${typeContext?.replacementEnd !== undefined && typeSource[typeContext.replacementEnd - 1] === '}' ? '}' : ''}`;
    return {
      ...deprecation(type),
      label: type.name,
      kind: type.kind === 'interface' ? CompletionItemKind.Interface : type.kind === 'enum' ? CompletionItemKind.Enum : CompletionItemKind.Class,
      detail: type.fqcn,
      insertTextFormat: addCall ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
      insertText: typeContext?.replacementStart === undefined ? `${name}${addCall ? '($0)' : ''}` : undefined,
      sortText: `${typeContext?.replacementStart === undefined ? '2' : '0'}${String(index).padStart(6, '0')}`,
      preselect: typeContext?.replacementStart !== undefined,
      filterText: typeContext?.replacementStart === undefined
        ? typeContext ? completionFilterText(type.name, typeContext.prefix) : undefined
        : document.getText().slice(typeContext.replacementStart, typeContext.replacementEnd ?? offset),
      textEdit: typeContext?.replacementStart === undefined ? typeContext ? {
        range: { start: document.positionAt(offset - typeContext.prefix.length), end: document.positionAt(wordEnd) },
        newText: `${name}${addCall ? '($0)' : ''}`,
      } : undefined : {
        range: { start: document.positionAt(typeContext.replacementStart),
          end: document.positionAt(typeContext.replacementEnd ?? offset) },
        newText: `${name}${addCall ? '($0)' : ''}`,
      },
      additionalTextEdits: insertion && position ? [{ range: { start: position, end: position }, newText: insertion.text }] : undefined,
    };
  });
  const preferInitializerValues = rankBlankInitializerValues && expectedValues.length > 0;
  const items = [...keywords.filter(keyword => !preferInitializerValues
    || !expectedValues.some(value => value.label === keyword.label)).map(keyword =>
      preferInitializerValues ? { ...keyword, preselect: false } : keyword),
  ...expectedValues.filter((value) => preferInitializerValues || !keywords.some((keyword) => keyword.label === value.label)),
  ...bareVariables, ...functions, ...constants, ...namespaceItems, ...typeItems, ...templates];
  // A complete index does not make a prefix-filtered list reusable. Types,
  // callables and constants use server matching and prefix-dependent filterText;
  // VS Code's fuzzy narrowing can retain rejected items or lose new matches.
  // Keep these lists refreshable even after progressive indexing completes.
  const serverMatchedCandidates = Boolean(typeContext || functions.length || constants.length);
  // Declaration intent can also change as the prefix grows (e.g. f -> func).
  const declarationPrefix = completionContext.keywordContext?.prefix.toLowerCase();
  const refreshingDeclaration = Boolean(declarationPrefix && keywords.some((item) =>
    PHP_DECLARATION_KEYWORDS.has(String(item.label)) && String(item.label).startsWith(declarationPrefix)
      && String(item.label) !== declarationPrefix));
  return namespaceCandidatesComplete && typeCandidatesComplete && !refreshingDeclaration && !serverMatchedCandidates
    ? items : { isIncomplete: true, items };
  } finally { recordTestQueryDuration('completion', timingStarted); }
});

connection.onCompletionResolve(async (item, token) => {
  const data = item.data;
  if (!data || data.kind !== 'variable-detail') return item;
  const unresolved = { ...item }; delete unresolved.detail;
  if (typeof data.uri !== 'string' || !Number.isSafeInteger(data.offset) || data.offset < 0
    || typeof data.variable !== 'string' || data.variable !== item.label) return unresolved;
  const document = documents.get(data.uri);
  if (!document || document.version !== data.version || completionDocumentIdentities.get(document) !== data.documentIdentity
    || token.isCancellationRequested || data.offset > document.getText().length) return unresolved;
  if (!await waitForQueryDependency(semanticProviderReconciliation, token)) return unresolved;
  const workspace = await semanticForOpenQuery(document, token); if (!workspace) return unresolved;
  if (!currentQueryDocument(document, token, data.version) || documents.get(data.uri) !== document) return unresolved;
  const detail = workspace.completionVariableDetail(data.uri, data.offset, data.variable);
  return detail ? { ...unresolved, detail } : unresolved;
});

connection.onHover(async ({ textDocument, position }, token) => {
  const timingStarted = testMode ? performance.now() : 0;
  try {
  const document = documents.get(textDocument.uri);
  if (!document || token.isCancellationRequested) return null;
  const queryVersion = document.version;
  if (testPauseNextQueries.has('hover')) await pauseTestQuery('hover');
  const workspaceStarted = testMode ? performance.now() : 0;
  const workspace = await semanticForOpenQuery(document, token); if (!workspace || !currentQueryDocument(document, token, queryVersion)) return null; const offset = document.offsetAt(position);
  recordTestQueryDuration('hoverWorkspace', workspaceStarted);
  const frameworkStarted = testMode ? performance.now() : 0;
  const serviceRoot = rootForUri(document.uri);
  const serviceReference = document.languageId === 'php' ? symfonyAutowireServiceIdAt(document.getText(), offset)
    ?? (serviceRoot ? await provenSymfonyContainerServiceReference(document, offset, workspace, serviceRoot) : undefined) : undefined;
  if (!currentQueryDocument(document, token, queryVersion)) return null;
  const service = serviceReference && symfonyServiceCatalog(rootForUri(document.uri)).find((candidate) => candidate.id === serviceReference.value);
  if (service) return { contents: { kind: MarkupKind.Markdown, value: `**Symfony service** \`${service.id}\`\n\n\`class ${service.className}\`` } };
  const autowired = document.languageId === 'php' ? await symfonyAutowireForQuery(document, offset, workspace,
    () => !currentQueryDocument(document, token, queryVersion)) : undefined;
  if (!currentQueryDocument(document, token, queryVersion)) return null;
  if (autowired) return { contents: { kind: MarkupKind.Markdown, value: `**Symfony autowiring**\n\nService \`${autowired.serviceId}\` injects \`${autowired.className}\` (${autowired.kind.replace('-', ' ')}).` } };
  recordTestQueryDuration('hoverFrameworkContext', frameworkStarted);
  if (serviceRoot && document.languageId === 'php') {
    refreshStaleOpenFunctionSourceAt(workspace, document.uri, offset);
    refreshStaleOpenTypeSourceAt(workspace, document.uri, offset);
    if (!currentQueryDocument(document, token, queryVersion)) return null;
  }
  if (serviceRoot && document.languageId === 'php') {
    if (!workspace.memberAt(document.uri, offset) && !workspace.variableValueAt(document.uri, offset)) {
      if (!await hydrateQueryFunctionDependencies(workspace, serviceRoot, document.uri, offset,
        () => !currentQueryDocument(document, token, queryVersion))) return null;
    }
    const valueOwners = workspace.variableValueOwnerTypeNamesAt(document.uri, offset);
    if (valueOwners.length) {
      refreshStaleOpenTypeSourceAt(workspace, document.uri, offset, valueOwners);
      await hydrateMemberOwnerChain(workspace, serviceRoot,
        () => workspace.variableValueOwnerTypeNamesAt(document.uri, offset), () => false,
        () => !currentQueryDocument(document, token, queryVersion));
      if (testPauseNextQueries.has('hoverValueSources')) await pauseTestQuery('hoverValueSources');
      if (!currentQueryDocument(document, token, queryVersion)) return null;
    }
  }
  const memberStarted = testMode ? performance.now() : 0;
  let member = workspace.memberAt(document.uri, offset) ?? workspace.functionAt(document.uri, offset);
  if (!member && serviceRoot && document.languageId === 'php') {
    await hydrateMemberOwnerChain(workspace, serviceRoot, () => workspace.memberOwnerTypeNamesAt(document.uri, offset),
      () => Boolean(workspace.memberAt(document.uri, offset)),
      () => !currentQueryDocument(document, token, queryVersion));
    if (!currentQueryDocument(document, token, queryVersion)) return null;
    member = workspace.memberAt(document.uri, offset) ?? workspace.functionAt(document.uri, offset);
  }
  const constant = member ? undefined : workspace.constantAt(document.uri, offset);
  const type = member ? undefined : workspace.typeAt(document.uri, offset);
  recordTestQueryDuration('hoverMemberLookup', memberStarted);
  if (!member && !constant && !type) {
    const local = document.languageId === 'php' ? workspace.variableValueAt(document.uri, offset) : undefined;
    return local ? { contents: { kind: MarkupKind.Markdown, value: `\`\`\`php\n${local.variable}: ${local.type}\n\`\`\`` },
      range: { start: document.positionAt(local.start), end: document.positionAt(local.end) } } : null;
  }
  const signature = constant ? `const ${constant.fqcn}${constant.type ? `: ${constant.type}` : ''}${constant.value ? ` = ${constant.value}` : ''}` : type ? `${type.kind} ${type.fqcn}` : member!.constantKind === 'enum-case'
    ? `case ${member!.name}${member!.value ? ` = ${member!.value}` : ''}` : member!.kind === 'method' || member!.kind === 'function'
    ? `${member!.kind === 'function' ? 'function ' : ''}${member!.name}(${member!.parameters.map(displayPhpParameter).join(', ')})${member!.returnType ? `: ${member!.returnType}` : ''}`
    : `${member!.kind === 'property' ? '$' : 'const '}${member!.name}${member!.returnType ? `: ${member!.returnType}` : ''}${member!.value ? ` = ${member!.value}` : ''}`;
  return { contents: { kind: MarkupKind.Markdown, value: `\`\`\`php\n${signature}\n\`\`\`` } };
  } finally { recordTestQueryDuration('hover', timingStarted); }
});

connection.onDefinition(async ({ textDocument, position }, token) => {
  const started = Date.now(); const id = ++querySequence;
  try {
  const document = documents.get(textDocument.uri);
  if (!document || token.isCancellationRequested) return [];
  const queryVersion = document.version;
  if (testPauseNextQueries.has('definition')) await pauseTestQuery('definition');
  const offset = document.offsetAt(position);
  const includedUri = await staticIncludeDefinition(document, offset);
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  if (includedUri) return [{ uri: includedUri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } }];
  const workspace = await semanticForOpenQuery(document, token); if (!workspace) return [];
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  const routeCall = await provenSymfonyRouteCall(document, offset, workspace);
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  if (routeCall) {
    const root = rootForUri(document.uri); if (!root) return [];
    const name = document.getText().slice(routeCall.start, routeCall.end);
    const routes = await availableSymfonyRoutes(root, () => token.isCancellationRequested);
    if (token.isCancellationRequested || externalSymfonyRoutes(document.uri) || documents.get(document.uri)?.version !== queryVersion) return [];
    const route = routes.find((candidate) => candidate.name === name); if (!route?.uri || route.start === undefined || route.end === undefined) return [];
    const openTarget = documents.get(route.uri); let source = openTarget?.getText() ?? workspace.source(route.uri);
    if (source === undefined) { const path = pathForUri(route.uri); if (path) try { source = await readFile(path, 'utf8'); } catch { /* Missing route source. */ } }
    const languageId = route.uri.endsWith('.php') ? 'php' : 'yaml';
    const target = openTarget ?? (source === undefined ? undefined : TextDocument.create(route.uri, languageId, 0, source));
    if (!currentQueryDocument(document, token, queryVersion)) return [];
    return target ? [{ uri: route.uri, range: { start: target.positionAt(route.start), end: target.positionAt(route.end) } }] : [];
  }
  const serviceRoot = rootForUri(document.uri);
  const serviceReference = document.languageId === 'php' ? symfonyAutowireServiceIdAt(document.getText(), offset)
    ?? (serviceRoot ? await provenSymfonyContainerServiceReference(document, offset, workspace, serviceRoot) : undefined) : undefined;
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  if (serviceReference) {
    const service = symfonyServiceCatalog(rootForUri(document.uri)).find((candidate) => candidate.id === serviceReference.value);
    if (!service) return [];
    const openTarget = documents.get(service.uri); let source = openTarget?.getText() ?? workspace.source(service.uri);
    if (source === undefined) { const path = pathForUri(service.uri); if (path) try { source = await readFile(path, 'utf8'); } catch { /* Missing config target. */ } }
    const target = openTarget ?? (source === undefined ? undefined : TextDocument.create(service.uri, service.uri.endsWith('.php') ? 'php' : 'yaml', 0, source));
    if (!currentQueryDocument(document, token, queryVersion)) return [];
    return target ? [{ uri: service.uri, range: { start: target.positionAt(service.start), end: target.positionAt(service.end) } }] : [];
  }
  const autowired = document.languageId === 'php' ? await symfonyAutowireForQuery(document, document.offsetAt(position), workspace,
    () => !currentQueryDocument(document, token, queryVersion)) : undefined;
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  if (autowired) {
    const implementation = workspace.typeByFqcn(autowired.className);
    if (implementation) {
      const source = documents.get(implementation.uri)?.getText() ?? workspace.source(implementation.uri);
      const target = documents.get(implementation.uri) ?? (source === undefined ? undefined : TextDocument.create(implementation.uri, 'php', 0, source));
      if (target) return [{ uri: implementation.uri, range: { start: target.positionAt(implementation.start), end: target.positionAt(implementation.end) } }];
    }
  }
  const root = rootForUri(document.uri);
  if (root && document.languageId === 'php' && workspace.isMemberAccessAt(document.uri, offset)) {
    const source = document.getText();
    const start = source.lastIndexOf(';', offset) + 1;
    const end = source.indexOf(';', offset);
    const statement = source.slice(start, end < 0 ? source.length : end + 1);
    if (statement.includes('->getRepository(') && statement.includes('->createQueryBuilder(')) {
      const repositoryClass = /->getRepository\s*\(\s*([\\A-Za-z_\x80-\xff][A-Za-z0-9_\\\x80-\xff]*)::class\s*\)/.exec(statement);
      if (repositoryClass) {
        const classOffset = start + repositoryClass.index + repositoryClass[0].indexOf(repositoryClass[1]!) + 1;
        const fqcn = workspace.resolvedTypeNameAt(document.uri, classOffset);
        if (fqcn) await hydrateCanonicalTypes(workspace, root, [fqcn]);
      }
      await hydrateCanonicalTypes(workspace, root, ['Doctrine\\ORM\\EntityManagerInterface', 'Doctrine\\ORM\\EntityRepository']);
      await ensureDoctrineQueryFacts(root, workspace);
      if (!currentQueryDocument(document, token, queryVersion)) return [];
    }
  }
  const declaration = document.languageId === 'php' ? workspace.referenceMemberAt(document.uri, offset) : undefined;
  if (root && declaration?.kind === 'method' && declaration.uri === document.uri
    && offset >= declaration.start && offset < declaration.end) {
    let owners = [declaration.fqcn.split('::')[0]!];
    const visited = new Set<string>();
    for (let depth = 0; depth < 4 && owners.length && !token.isCancellationRequested; depth += 1) {
      const dependencies = [...new Set(owners.flatMap((owner) => workspace.directDeclarationDependencies(owner)))]
        .filter((fqcn) => !visited.has(fqcn.toLowerCase()));
      dependencies.forEach((fqcn) => visited.add(fqcn.toLowerCase()));
      if (!dependencies.length) break;
      await hydrateCanonicalTypes(workspace, root, dependencies, true);
      if (!currentQueryDocument(document, token, queryVersion)) return [];
      owners = dependencies;
    }
  }
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  if (root && document.languageId === 'php') {
    refreshStaleOpenFunctionSourceAt(workspace, document.uri, offset);
    refreshStaleOpenTypeSourceAt(workspace, document.uri, offset);
    if (!currentQueryDocument(document, token, queryVersion)) return [];
  }
  let locations = workspace.definition(document.uri, offset);
  if (!locations.length && trustedWorkspace && document.getText().includes('/autoload.php')) {
    const names = [workspace.resolvedTypeNameAt(document.uri, offset), ...workspace.memberOwnerTypeNamesAt(document.uri, offset),
      ...workspace.unresolvedTypeReferences(document.uri).map(reference => reference.fqcn)]
      .filter((name): name is string => Boolean(name));
    const result = await withBootstrapDeclarations(document, names, graph => graph.definition(document.uri, offset)
      .flatMap(location => {
        const source = graph.source(location.uri);
        if (source === undefined) return [];
        const target = TextDocument.create(location.uri, 'php', 0, source);
        return [{ uri: location.uri, range: { start: target.positionAt(location.start), end: target.positionAt(location.end) } }];
      }));
    if (!currentQueryDocument(document, token, queryVersion)) return [];
    if (result?.length) return result;
  }
  if (!locations.length && root && document.languageId === 'php' && !token.isCancellationRequested) {
    if (!await hydrateQueryFunctionDependencies(workspace, root, document.uri, offset,
      () => !currentQueryDocument(document, token, queryVersion))) return [];
    const owners = (): string[] => {
      return [workspace.isMemberAccessAt(document.uri, offset) ? undefined : workspace.resolvedTypeNameAt(document.uri, offset),
        ...workspace.memberOwnerTypeNamesAt(document.uri, offset)].filter((fqcn): fqcn is string => Boolean(fqcn));
    };
    const initialOwners = owners();
    const progress = initialOwners.length && supportsWorkDoneProgress ? await connection.window.createWorkDoneProgress() : undefined;
    progress?.begin(progressMessage(clientDiagnosticLanguage, 'prepareQuery'), 0);
    try {
      await hydrateMemberOwnerChain(workspace, root, owners,
        () => workspace.definition(document.uri, offset).length > 0,
        () => !currentQueryDocument(document, token, queryVersion));
    } finally { progress?.done(); }
    if (!currentQueryDocument(document, token, queryVersion)) return [];
    locations = workspace.definition(document.uri, offset);
  }
  return locations.flatMap((location) => {
    const openTarget = documents.get(location.uri);
    const source = openTarget?.getText() ?? workspace.source(location.uri);
    const target = openTarget ?? (source === undefined ? undefined : TextDocument.create(location.uri, 'php', 0, source));
    return target ? [{ uri: location.uri, range: { start: target.positionAt(location.start), end: target.positionAt(location.end) } }] : [];
  });
  } finally { connection.console.info(`[definition:${id}] end elapsedMs=${Date.now() - started}`); }
});

connection.onDocumentLinks(async ({ textDocument }, token): Promise<DocumentLink[]> => {
  const document = documents.get(textDocument.uri);
  const path = document?.languageId === 'php' && pathForUri(document.uri);
  if (!document || !path || token.isCancellationRequested) return [];
  const version = document.version;
  const source = document.getText();
  if (source.length > indexLimits.maxFileSizeBytes || !phpIncludeKeyword.test(source)) return [];
  const syntax = await parser();
  if (!currentQueryDocument(document, token, version)) return [];
  const tree = syntax.parseTree(source, undefined, document.uri);
  const candidates: Array<{ path: string; range: Range }> = [];
  try {
    const root = tree.rootNode;
    for (const include of root.descendantsOfType(phpIncludeExpressions)) {
      if (include.hasError) continue;
      const target = staticIncludePath(source, path, root, include);
      const literal = target && include.descendantsOfType('string').at(-1);
      if (!target || !literal || literal.endIndex <= literal.startIndex + 2) continue;
      candidates.push({ path: target, range: { start: document.positionAt(literal.startIndex + 1),
        end: document.positionAt(literal.endIndex - 1) } });
    }
  } finally { tree.delete(); }

  const resolved = new Map<string, boolean>();
  const links: DocumentLink[] = [];
  for (let offset = 0; offset < candidates.length; offset += 8) {
    if (!currentQueryDocument(document, token, version)) return [];
    const batch = candidates.slice(offset, offset + 8);
    const paths = new Set(batch.map(candidate => candidate.path).filter(target => !resolved.has(target)));
    await Promise.all([...paths].map(async target => {
      resolved.set(target, Boolean((await stat(target).catch(() => undefined))?.isFile()));
    }));
    for (const candidate of batch) if (resolved.get(candidate.path)) {
      links.push({ range: candidate.range, target: pathToFileURL(candidate.path).toString() });
    }
  }
  return currentQueryDocument(document, token, version) ? links : [];
});

connection.onSelectionRanges(async ({ textDocument, positions }, token): Promise<SelectionRange[] | null> => {
  const document = documents.get(textDocument.uri);
  if (!document || document.languageId !== 'php' || token.isCancellationRequested) return null;
  const version = document.version;
  const source = document.getText();
  if (source.length > indexLimits.maxFileSizeBytes) return null;
  const syntax = await parser();
  if (!currentQueryDocument(document, token, version)) return null;
  const tree = syntax.parseTree(source, undefined, document.uri);
  try {
    const root = tree.rootNode;
    const selections: SelectionRange[] = [];
    for (const [index, position] of positions.entries()) {
      if (index && index % 128 === 0) {
        await yieldToEventLoop();
        if (!currentQueryDocument(document, token, version)) return null;
      }
      const offset = document.offsetAt(position);
      const ranges: Range[] = [];
      let start = offset, end = offset;
      let depth = 0;
      for (let node: PhpSyntaxNode | null = root.descendantForIndex(offset); node && depth < 256; node = node.parent, depth++) {
        if (node.isMissing || node.startIndex > start || node.endIndex < end
          || (node.startIndex === start && node.endIndex === end)) continue;
        start = node.startIndex;
        end = node.endIndex;
        ranges.push({ start: document.positionAt(start), end: document.positionAt(end) });
      }
      if (start !== 0 || end !== source.length) {
        ranges.push({ start: document.positionAt(0), end: document.positionAt(source.length) });
      }
      let selection: SelectionRange | undefined;
      for (const range of ranges.reverse()) selection = { range, ...(selection ? { parent: selection } : {}) };
      selections.push(selection ?? { range: { start: position, end: position } });
    }
    return selections;
  } finally { tree.delete(); }
});

connection.onTypeDefinition(async ({ textDocument, position }, token) => {
  const document = documents.get(textDocument.uri); if (!document || token.isCancellationRequested) return [];
  const queryVersion = document.version;
  const workspace = await semanticForOpenQuery(document, token); if (!workspace) return [];
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  const offset = document.offsetAt(position), root = rootForUri(document.uri);
  if (root && document.languageId === 'php') {
    refreshStaleOpenFunctionSourceAt(workspace, document.uri, offset);
    refreshStaleOpenTypeSourceAt(workspace, document.uri, offset,
      workspace.typeDefinitionOwnerTypeNamesAt(document.uri, offset));
    if (!currentQueryDocument(document, token, queryVersion)) return [];
    if (!workspace.typeDefinition(document.uri, offset).length) {
      if (!await hydrateQueryFunctionDependencies(workspace, root, document.uri, offset,
        () => !currentQueryDocument(document, token, queryVersion))) return [];
      await hydrateMemberOwnerChain(workspace, root,
        () => [...workspace.typeDefinitionOwnerTypeNamesAt(document.uri, offset),
          ...workspace.memberOwnerTypeNamesAt(document.uri, offset),
          ...workspace.variableValueOwnerTypeNamesAt(document.uri, offset)],
        () => workspace.typeDefinition(document.uri, offset).length > 0,
        () => !currentQueryDocument(document, token, queryVersion));
      if (!currentQueryDocument(document, token, queryVersion)) return [];
    }
  }
  return workspace.typeDefinition(document.uri, offset).flatMap((location) => {
    const openTarget = documents.get(location.uri); const source = openTarget?.getText() ?? workspace.source(location.uri);
    const target = openTarget ?? (source === undefined ? undefined : TextDocument.create(location.uri, 'php', 0, source));
    return target ? [{ uri: location.uri, range: { start: target.positionAt(location.start), end: target.positionAt(location.end) } }] : [];
  });
});

connection.onCodeLens(async ({ textDocument }, token): Promise<CodeLens[]> => {
  const document = documents.get(textDocument.uri);
  if (!document || document.languageId !== 'php' || token.isCancellationRequested) return [];
  const version = document.version;
  const current = (): boolean => currentQueryDocument(document, token, version);
  const workspace = await semanticForOpenQuery(document, token);
  if (!workspace || !current()) return [];
  const root = rootForUri(document.uri);
  if (root && indexingMode !== 'off') {
    const seen = new Set<string>();
    let frontier = workspace.inheritedMethodDependencies(document.uri);
    for (let depth = 0; depth < 8 && frontier.length && current(); depth++) {
      const names = [...new Set(frontier)].filter(name => !seen.has(name.toLowerCase()));
      for (let index = 0; index < names.length && current(); index += 16) {
        await hydrateCanonicalTypes(workspace, root, names.slice(index, index + 16), true);
      }
      for (const name of names) seen.add(name.toLowerCase());
      frontier = names.flatMap(name => workspace.directDeclarationDependencies(name));
    }
  }
  if (!current()) return [];
  const title = protocolMessage(clientDiagnosticLanguage, 'inheritedMethodLens');
  return workspace.inheritedMethodLenses(document.uri).map(method => {
    const start = document.positionAt(method.start), end = document.positionAt(method.end);
    return { range: { start, end }, command: { title, command: 'phpCompanion.showInheritedMethod', arguments: [document.uri, version, start] } };
  });
});

connection.onImplementation(async ({ textDocument, position }, token) => {
  const timingStarted = testMode ? performance.now() : 0;
  try {
  const document = documents.get(textDocument.uri);
  if (!document || token.isCancellationRequested) return [];
  const queryVersion = document.version;
  const workspace = await semanticForOpenQuery(document, token); if (!workspace) return [];
  if (!currentQueryDocument(document, token, queryVersion)) return [];
  const offset = document.offsetAt(position);
  let member = workspace.referenceMemberAt(document.uri, offset);
  const root = rootForUri(document.uri);
  if (!member && root && document.languageId === 'php') {
    if (!await hydrateQueryFunctionDependencies(workspace, root, document.uri, offset,
      () => !currentQueryDocument(document, token, queryVersion))) return [];
    await hydrateMemberOwnerChain(workspace, root, () => workspace.memberOwnerTypeNamesAt(document.uri, offset),
      () => Boolean(workspace.referenceMemberAt(document.uri, offset)),
      () => !currentQueryDocument(document, token, queryVersion));
    if (!currentQueryDocument(document, token, queryVersion)) return [];
    member = workspace.referenceMemberAt(document.uri, offset);
  }
  if (root && member?.kind === 'method') {
    const scanStarted = testMode ? performance.now() : 0;
    const ready = await scanNamedCandidates(workspace, root, new Set([member.name.toLowerCase()]),
      () => token.isCancellationRequested, 2, 'symbol', true, true, true, true);
    recordTestQueryDuration('implementationScan', scanStarted);
    if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'typeQueryCancelled'));
    if (documents.get(document.uri)?.version !== queryVersion) throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'documentChangedReferences'));
    if (!ready) throw incompleteNavigation('implementationIndexIncomplete');
  }
  return workspace.implementations(document.uri, offset).flatMap((location) => {
    const openTarget = documents.get(location.uri); const source = openTarget?.getText() ?? workspace.source(location.uri);
    const target = openTarget ?? (source === undefined ? undefined : TextDocument.create(location.uri, 'php', 0, source));
    return target ? [{ uri: location.uri, range: { start: target.positionAt(location.start), end: target.positionAt(location.end) } }] : [];
  });
  } finally { recordTestQueryDuration('implementation', timingStarted); }
});

function hierarchyItem(workspace: SemanticWorkspace, type: TypeInfo): TypeHierarchyItem | undefined {
  const open = documents.get(type.uri); const source = open?.getText() ?? workspace.source(type.uri);
  const document = open ?? (source === undefined ? undefined : TextDocument.create(type.uri, 'php', 0, source));
  if (!document) return undefined;
  const range = { start: document.positionAt(type.start), end: document.positionAt(type.end) };
  const kinds = { class: 5, interface: 11, trait: 5, enum: 10 } as const;
  return { name: type.name, detail: type.fqcn, kind: kinds[type.kind], uri: type.uri, range, selectionRange: range, data: { fqcn: type.fqcn } };
}

connection.languages.typeHierarchy.onPrepare(async ({ textDocument, position }, token) => {
  const document = documents.get(textDocument.uri); if (!document || token.isCancellationRequested) return null;
  const workspace = await semanticForUri(document.uri); if (token.isCancellationRequested) return null; const type = workspace.typeAt(document.uri, document.offsetAt(position));
  const item = type && hierarchyItem(workspace, type); return item ? [item] : null;
});

connection.languages.typeHierarchy.onSupertypes(async ({ item }, token) => {
  const fqcn = (item.data as { fqcn?: unknown } | undefined)?.fqcn; if (typeof fqcn !== 'string') return null;
  const workspace = await semanticForUri(item.uri);
  if (token.isCancellationRequested) return null;
  return workspace.directSupertypes(fqcn).flatMap((type) => hierarchyItem(workspace, type) ?? []);
});

connection.languages.typeHierarchy.onSubtypes(async ({ item }, token) => {
  const fqcn = (item.data as { fqcn?: unknown } | undefined)?.fqcn; if (typeof fqcn !== 'string') return null;
  const workspace = await semanticForUri(item.uri);
  if (token.isCancellationRequested) return null;
  return workspace.directSubtypes(fqcn).flatMap((type) => hierarchyItem(workspace, type) ?? []);
});

function callHierarchyItem(workspace: SemanticWorkspace, symbol: CallHierarchySymbol): CallHierarchyItem | undefined {
  const source = workspace.source(symbol.uri);
  if (source === undefined || !symbol.uri.startsWith('file:')) return undefined;
  const open = documents.get(symbol.uri);
  if (open && open.getText() !== source) return undefined;
  const document = open ?? TextDocument.create(symbol.uri, 'php', 0, source);
  const range = (start: number, end: number): Range => ({ start: document.positionAt(start), end: document.positionAt(end) });
  return { uri: symbol.uri, name: symbol.name, detail: symbol.fqcn,
    kind: symbol.kind === 'method' ? SymbolKind.Method : SymbolKind.Function,
    range: range(symbol.declarationStart, symbol.declarationEnd), selectionRange: range(symbol.start, symbol.end),
    data: { start: symbol.start, fingerprint: callHierarchyFingerprint(source, symbol) } };
}

function callHierarchyFingerprint(source: string, symbol: CallHierarchySymbol): string {
  return createHash('sha256').update(symbol.fqcn).update('\0')
    .update(source.slice(symbol.declarationStart, symbol.declarationEnd)).digest('hex');
}

async function hydrateHierarchyTarget(workspace: SemanticWorkspace, root: string, uri: string, offset: number,
  cancelled: () => boolean): Promise<void> {
  if (!await hydrateQueryFunctionDependencies(workspace, root, uri, offset, cancelled)) return;
  await hydrateMemberOwnerChain(workspace, root, () => workspace.memberOwnerTypeNamesAt(uri, offset),
    () => Boolean(workspace.callHierarchySymbolAt(uri, offset)), cancelled);
}

connection.languages.callHierarchy.onPrepare(async ({ textDocument, position }, token) => {
  const document = documents.get(textDocument.uri);
  if (!document || document.languageId !== 'php' || token.isCancellationRequested) return null;
  const version = document.version;
  const cancelled = (): boolean => !currentQueryDocument(document, token, version);
  const workspace = await semanticForOpenQuery(document, token);
  if (!workspace || cancelled()) return null;
  const offset = document.offsetAt(position);
  let symbol = workspace.callHierarchySymbolAt(document.uri, offset);
  const root = rootForUri(document.uri);
  if (!symbol && root && indexingMode !== 'off') {
    await hydrateHierarchyTarget(workspace, root, document.uri, offset, cancelled);
    symbol = workspace.callHierarchySymbolAt(document.uri, offset);
  }
  const item = symbol && !cancelled() && callHierarchyItem(workspace, symbol);
  return item ? [item] : null;
});

async function expandCallHierarchy(item: CallHierarchyItem, incoming: boolean, token: CancellationToken):
  Promise<Array<{ item: CallHierarchyItem; ranges: Range[] }>> {
  if (!await waitForWatchedFileChanges(token) || !await waitForOpenSourcePublications(token)) return [];
  const workspace = await semanticForUri(item.uri);
  const data = item.data as { start?: unknown; fingerprint?: unknown } | undefined;
  if (typeof data?.start !== 'number' || !Number.isSafeInteger(data.start)) return [];
  const symbol = workspace.callHierarchySymbolAt(item.uri, data.start);
  const source = workspace.source(item.uri);
  if (!symbol || symbol.uri !== item.uri || symbol.start !== data.start || source === undefined
    || data.fingerprint !== callHierarchyFingerprint(source, symbol)) return [];
  const root = rootForUri(item.uri);
  const open = documents.get(item.uri);
  const version = open?.version;
  const epoch = root ? projectEpochs.get(root) ?? 0 : undefined;
  const cancelled = (): boolean => token.isCancellationRequested || open !== documents.get(item.uri)
    || open?.version !== version || root !== undefined && (projectEpochs.get(root) ?? 0) !== epoch;
  if (incoming && root) {
    const names = new Set([symbol.name.toLowerCase()]);
    if (indexingMode === 'off' || !await scanNamedCandidates(workspace, root, names, cancelled, 2, 'symbol', false, true)) {
      if (cancelled()) return [];
      throw incompleteNavigation('callHierarchyIncomplete');
    }
  }
  const groups = new Map<string, { item: CallHierarchyItem; ranges: Range[] }>();
  const same = (candidate: CallHierarchySymbol): boolean => candidate.uri === symbol.uri && candidate.start === symbol.start;
  // Hydrating a receiver can refresh semantic facts. Snapshot the bounded set of
  // source locations first so refreshing the workspace cannot extend this walk.
  const sites = [];
  for (const candidate of workspace.callHierarchySites(symbol, incoming)) {
    if (sites.length === 4_096) throw incompleteNavigation('callHierarchyIncomplete');
    sites.push(candidate);
  }
  for (const [index, { caller, site }] of sites.entries()) {
    if (index % 32 === 0) await yieldToEventLoop();
    if (cancelled()) return [];
    let target = workspace.callHierarchySymbolAt(site.uri, site.start);
    if (!target && root && indexingMode !== 'off') {
      await hydrateHierarchyTarget(workspace, root, site.uri, site.start, cancelled);
      target = workspace.callHierarchySymbolAt(site.uri, site.start);
    }
    if (!target || incoming && !same(target)) continue;
    const related = incoming ? caller : target;
    const key = JSON.stringify([related.uri, related.start]);
    let group = groups.get(key);
    if (!group) {
      const node = callHierarchyItem(workspace, related);
      if (!node) continue;
      group = { item: node, ranges: [] };
      groups.set(key, group);
    }
    const siteSource = workspace.source(site.uri);
    const siteOpen = documents.get(site.uri);
    if (siteSource === undefined || siteOpen && siteOpen.getText() !== siteSource) continue;
    const document = siteOpen ?? TextDocument.create(site.uri, 'php', 0, siteSource);
    group.ranges.push({ start: document.positionAt(site.start), end: document.positionAt(site.end) });
  }
  return cancelled() ? [] : [...groups.values()].filter(group => group.ranges.length > 0);
}

connection.languages.callHierarchy.onIncomingCalls(async ({ item }, token) =>
  (await expandCallHierarchy(item, true, token)).map(group => ({ from: group.item, fromRanges: group.ranges })));

connection.languages.callHierarchy.onOutgoingCalls(async ({ item }, token) =>
  (await expandCallHierarchy(item, false, token)).map(group => ({ to: group.item, fromRanges: group.ranges })));

let querySequence = 0;
function incompleteNavigation(reason: ProtocolMessageKey): ResponseError<{ kind: 'sophp.navigationIncomplete'; status: string }> {
  const message = protocolMessage(clientDiagnosticLanguage, reason);
  const status = reason === 'projectIndexIncomplete' ? protocolMessage(clientDiagnosticLanguage, 'referencesUnavailable') : message;
  return new ResponseError(LSPErrorCodes.RequestFailed, message, { kind: 'sophp.navigationIncomplete', status });
}

connection.onReferences(async ({ textDocument, position, context }, token) => {
  const document = documents.get(textDocument.uri);
  const requestVersion = document?.version;
  if (document && rootForUri(document.uri)) await watchedFileChanges;
  if (document && indexingMode === 'onDemand') await ensureComposerRootForUri(document.uri);
  if (document && (documents.get(document.uri) !== document || document.version !== requestVersion || token.isCancellationRequested)) return [];
  const openingRoot = document ? rootForUri(document.uri) : undefined;
  const preparation = openingRoot ? referenceSourcePreparations.get(openingRoot) : undefined;
  const adoptPreparation = preparation && preparation.epoch === (projectEpochs.get(openingRoot!) ?? 0)
    && preparation.total > 0 && preparation.files / preparation.total >= 0.5 ? preparation : undefined;
  if (openingRoot && adoptPreparation) adoptedReferenceSourcePreparations.set(openingRoot, adoptPreparation);
  const id = ++querySequence; const started = Date.now(); const timingStarted = performance.now();
  if (!adoptPreparation) { referenceSourceWorkers?.dispose(); referenceSourceWorkers = undefined; }
  if (!document) return [];
  const version = document.version;
  activeReferenceRequest = { id, uri: document.uri, version, position };
  try {
  const workspace = await semanticForUri(document.uri);
  const offset = document.offsetAt(position);
  const referenceRoot = rootForUri(document.uri);
  // Selection prewarm can hydrate the method before the click. Its presence
  // must not bypass the fully validated persistent proof and trigger another
  // candidate scan. restoreReferenceResult retains its input and mode guards.
  if (referenceRoot && document.languageId === 'php' && workspace.referenceScope(document.uri, offset) === 'project') {
    const restored = await restoreReferenceResult(referenceRoot, workspace, document.uri, offset, context.includeDeclaration,
      id, () => token.isCancellationRequested);
    if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
    if (documents.get(document.uri)?.version !== version) throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'documentChangedReferences'));
    if (restored) {
      connection.console.info(`[references:${id}] result count=${restored.length} coverage=validated-persistent-query elapsedMs=${Date.now() - started}`);
      return restored;
    }
  }
  if (openingRoot && adoptPreparation && workspace.referenceScope(document.uri, offset) === 'project') {
    connection.console.info(`[reference-source-adopt] files=${adoptPreparation.files}/${adoptPreparation.total} root=${openingRoot}`);
    let subscription: { dispose(): void } | undefined;
    const cancelled = new Promise<boolean>((resolve) => {
      subscription = token.onCancellationRequested(() => resolve(false));
    });
    const sourceReady = await Promise.race([adoptPreparation.ready, cancelled]);
    subscription?.dispose();
    if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
    if (documents.get(document.uri)?.version !== version) throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'documentChangedReferences'));
    if (!sourceReady || referenceSourceReadyRoots.get(openingRoot) !== (projectEpochs.get(openingRoot) ?? 0)) {
      adoptedReferenceSourcePreparations.delete(openingRoot);
      referenceSourceWorkers?.dispose(); referenceSourceWorkers = undefined;
      await activeIndexing?.catch(() => undefined);
    }
  }
  const routeCall = await provenSymfonyRouteCall(document, offset, workspace);
  if (routeCall) {
    if (openingRoot && adoptPreparation) {
      adoptedReferenceSourcePreparations.delete(openingRoot);
      referenceSourceWorkers?.dispose(); referenceSourceWorkers = undefined;
      await activeIndexing?.catch(() => undefined);
    }
    const root = rootForUri(document.uri); if (!root) return [];
    const name = document.getText().slice(routeCall.start, routeCall.end);
    const routes = await availableSymfonyRoutes(root, () => token.isCancellationRequested);
    const route = routes.find((candidate) => candidate.name === name); if (!route) return [];
    const ready = await scanNamedCandidates(workspace, root, new Set([name.toLowerCase()]), () => token.isCancellationRequested);
    if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'routeReferencesCancelled'));
    if (documents.get(document.uri)?.version !== version) throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'routeDocumentChanged'));
    if (!ready) throw incompleteNavigation('projectIndexIncomplete');
    const uses: Array<{ uri: string; start: number; end: number }> = [];
    for (const uri of workspace.documentUris()) {
      if (token.isCancellationRequested) break;
      if (externalSymfonyRoutes(uri)) continue;
      const source = documents.get(uri)?.getText() ?? workspace.source(uri); if (!source?.includes(name)) continue;
      const candidate = documents.get(uri) ?? TextDocument.create(uri, 'php', 0, source);
      for (let start = source.indexOf(name); start >= 0; start = source.indexOf(name, start + Math.max(1, name.length))) {
        const call = await provenSymfonyRouteCall(candidate, start, workspace);
        if (call && source.slice(call.start, call.end) === name
          && !uses.some((item) => item.uri === uri && item.start === call.start && item.end === call.end)) {
          uses.push({ uri, start: call.start, end: call.end });
        }
      }
    }
    if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'routeReferencesCancelled'));
    if (externalSymfonyRoutes(document.uri)) return [];
    const declaration = route.uri !== undefined && route.start !== undefined && route.end !== undefined
      ? { uri: route.uri, start: route.start, end: route.end } : undefined;
    const raw = context.includeDeclaration && declaration ? [...uses, declaration] : uses;
    const locations = await Promise.all(raw.map(async (location) => {
      const openTarget = documents.get(location.uri); let source = openTarget?.getText() ?? workspace.source(location.uri);
      if (source === undefined) { const path = pathForUri(location.uri); if (path) try { source = await readFile(path, 'utf8'); } catch { /* Missing route source. */ } }
      const languageId = location.uri.endsWith('.php') ? 'php' : 'yaml';
      const target = openTarget ?? (source === undefined ? undefined : TextDocument.create(location.uri, languageId, 0, source));
      return target ? { uri: location.uri, range: { start: target.positionAt(location.start), end: target.positionAt(location.end) } } : undefined;
    }));
    const result = locations.flatMap((location) => location ? [location] : []);
    connection.console.info(`[references:${id}] result count=${result.length} coverage=project-route-candidates`);
    return result;
  }
  const scope = workspace.referenceScope(document.uri, offset);
  connection.console.info(`[references:${id}] start scope=${scope}`);
  try {
    const root = rootForUri(document.uri);
    const closedPromotedTarget = scope === 'project' ? workspace.closedPromotedPropertyRename(document.uri, offset) : undefined;
    let resolvedType = scope === 'project' && !closedPromotedTarget ? workspace.typeAt(document.uri, offset) : undefined;
    let resolvedMember = scope === 'project' && !closedPromotedTarget && !resolvedType ? workspace.referenceMemberAt(document.uri, offset) : undefined;
    if (scope === 'project' && root && !closedPromotedTarget && document.languageId === 'php') {
      // A first References request must resolve the same owner chain as Definition.
      // Otherwise an unloaded vendor receiver falls into a full project scan and
      // can still produce an incorrect empty result without its declaration.
      for (let depth = 0; depth < 4 && !resolvedType && !resolvedMember; depth += 1) {
        if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
        const loaded = await hydrateCanonicalTypes(workspace, root, [
          workspace.resolvedTypeNameAt(document.uri, offset),
          ...workspace.memberOwnerTypeNamesAt(document.uri, offset),
        ].filter((fqcn): fqcn is string => Boolean(fqcn)), false, 64);
        if (documents.get(document.uri)?.version !== version) throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'documentChangedReferences'));
        if (!loaded) break;
        resolvedType = workspace.typeAt(document.uri, offset);
        resolvedMember = resolvedType ? undefined : workspace.referenceMemberAt(document.uri, offset);
      }
    }
    const type = resolvedType; const member = resolvedMember;
    const namedTarget = closedPromotedTarget?.name ?? type?.name ?? member?.name;
    const candidateNames = new Set(namedTarget ? [namedTarget.toLowerCase()] : []);
    if (type || member?.kind === 'method') candidateNames.add('dispatch');
    const preparedSourceReady = Boolean(root && referenceSourceMode()
      && referenceSourceReadyRoots.get(root) === (projectEpochs.get(root) ?? 0));
    const sourcePrepared = Boolean(root && preparedSourceReady
      && (!namedTarget || await preparedReferenceCandidatesUnchanged(workspace, root, candidateNames,
        () => token.isCancellationRequested)));
    if (root && namedTarget && preparedSourceReady && !sourcePrepared) {
      const candidateKey = `${root}:${closedPromotedTarget ? 'named-argument' : 'symbol'}:${member?.kind === 'method' ? 'declarations' : 'full'}:${experimentalReferenceClosure && member?.kind === 'method' ? 'exact:' : ''}${[...candidateNames].sort().join(',')}`;
      candidateQueries.delete(candidateKey);
    }
    const methodCandidateKey = root && member?.kind === 'method'
      ? `${root}:symbol:declarations:${experimentalReferenceClosure ? 'exact:' : ''}${[...candidateNames].sort().join(',')}` : undefined;
    if (root && methodCandidateKey && !await methodCandidatePathsUnchanged(workspace, root, methodCandidateKey,
      candidateNames, () => token.isCancellationRequested)) candidateQueries.delete(methodCandidateKey);
    const requiresCandidateScan = namedTarget && !sourcePrepared && (referenceSourceMode() || !projectCompleteRoots.has(root!)
      || indexingMode === 'experimental' && !completeRoots.has(root!) || Boolean(methodCandidateKey));
    const scanStarted = performance.now();
    const ready = scope === 'document' || !root || (requiresCandidateScan
      ? await scanNamedCandidates(workspace, root, candidateNames, () => token.isCancellationRequested, 2,
        closedPromotedTarget ? 'named-argument' : 'symbol', member?.kind === 'method', true)
      : await ensureProjectCompleteRoot(root, () => token.isCancellationRequested));
    recordTestQueryDuration('referencesScan', scanStarted);
    if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
    if (documents.get(document.uri)?.version !== version) throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'documentChangedReferences'));
    if (!ready) throw incompleteNavigation('projectIndexIncomplete');
    if (root && member?.kind === 'method') {
      const scanKey = `${root}:symbol:declarations:${experimentalReferenceClosure ? 'exact:' : ''}${[...candidateNames].sort().join(',')}`;
      if (sourcePrepared) {
        if (!await hydratePreparedReferenceReceivers(workspace, root, candidateNames, () => token.isCancellationRequested)) {
          if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
          throw incompleteNavigation('referenceReceiverIncomplete');
        }
      } else if (!await hydrateLoadedReferenceReceiverClosure(workspace, root, candidateNames,
        candidateReceiverMethods.get(scanKey) ?? [], () => token.isCancellationRequested)) {
        if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
        throw incompleteNavigation('referenceReceiverBound');
      }
    }
    if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
    if (documents.get(document.uri)?.version !== version) throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'documentChangedReferences'));
    const symfonyClassTarget = type?.fqcn ?? (member?.kind === 'method' ? member.fqcn.split('::')[0] : undefined);
    const frameworkWarm = root ? frameworkPrewarmTasks.get(root) : undefined;
    if (frameworkWarm && frameworkWarm.epoch === (projectEpochs.get(root!) ?? 0)) await frameworkWarm.promise;
    if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
    // Route snapshots and container facts have independent providers. Launch
    // both after candidate indexing, then validate route edits before use.
    const routesStarted = Date.now();
    const routeRevision = routeProviderCacheRevision;
    const routeTask = symfonyClassTarget && root && !externalSymfonyRoutes(document.uri)
      ? availableSymfonyRoutes(root, () => token.isCancellationRequested) : Promise.resolve([] as RouteFact[]);
    void routeTask.catch(() => { /* The request may be cancelled before awaiting routes. */ });
    const containerStarted = Date.now();
    const completeContainerFacts = root ? completeContainerFactsByRoot.get(root) : undefined;
    if (symfonyClassTarget && root && (completeContainerFacts?.revision !== containerFactsRevision
      || completeContainerFacts?.generation !== indexingGeneration)
      && !symfonyServiceCatalog(root).some((service) => service.className.toLowerCase() === symfonyClassTarget.toLowerCase())) {
      await refreshSymfonyContainerFacts(root, indexingGeneration, workspace, () => !token.isCancellationRequested);
      if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
      if (documents.get(document.uri)?.version !== version) throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'documentChangedReferences'));
    }
    const serviceLocations = type ? symfonyServiceCatalog(root)
      .filter((service) => service.className.toLowerCase() === type.fqcn.toLowerCase())
      .map((service) => ({ uri: service.registrationUri, start: service.registrationStart, end: service.registrationEnd })) : [];
    const serviceReferenceLocations: Array<{ uri: string; start: number; end: number }> = [];
    if (type && root) {
      const serviceIds = new Set(symfonyServiceCatalog(root)
        .filter((service) => service.className.toLowerCase() === type.fqcn.toLowerCase())
        .filter((service) => uniqueSymfonyServiceRegistration(root, service.id)?.className.toLowerCase() === type.fqcn.toLowerCase())
        .map((service) => service.id));
      const syntaxParser = serviceIds.size ? await parser() : undefined;
      for (const configPath of [...(symfonyServiceConfigPathsByRoot.get(root) ?? [])].sort()) {
        if (!serviceIds.size || !/\.(?:ya?ml|xml|php)$/i.test(configPath)) continue;
        if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
        const configUri = pathToFileURL(configPath).toString();
        const source = frameworkDocumentSnapshots.get(configUri)?.source ?? documents.get(configUri)?.getText()
          ?? await readFile(configPath, 'utf8').catch(() => undefined);
        if (source === undefined || source.length > indexLimits.maxFileSizeBytes) continue;
        const references = /\.php$/i.test(configPath) ? symfonyPhpServiceReferences(syntaxParser!, source, symfonyEnvironmentForRoot(root))
          : /\.xml$/i.test(configPath) ? symfonyXmlServiceReferences(source, symfonyEnvironmentForRoot(root)) : symfonyYamlServiceReferences(source, symfonyEnvironmentForRoot(root));
        serviceReferenceLocations.push(...references.filter((reference) => serviceIds.has(reference.value))
          .map((reference) => ({ uri: configUri, start: reference.start, end: reference.end })));
      }
    }
    connection.console.info(`[references:${id}] container elapsedMs=${Date.now() - containerStarted}`);
    let controllerRoutes = await routeTask;
    if (routeRevision !== routeProviderCacheRevision && symfonyClassTarget && root && !externalSymfonyRoutes(document.uri)) {
      const refreshedRevision = routeProviderCacheRevision;
      controllerRoutes = await availableSymfonyRoutes(root, () => token.isCancellationRequested);
      if (refreshedRevision !== routeProviderCacheRevision) throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'routeDocumentsChanged'));
    }
    const routesUsedRevision = routeProviderCacheRevision;
    if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
    if (documents.get(document.uri)?.version !== version) throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'documentChangedReferences'));
    const controllerLocations = type ? controllerRoutes.flatMap((route) => route.controller
      && route.controller.className.toLowerCase() === type.fqcn.toLowerCase()
      ? [{ uri: route.controller.uri, start: route.controller.classStart, end: route.controller.classEnd }] : [])
      : member?.kind === 'method' ? controllerRoutes.flatMap((route) => {
        const controller = route.controller; if (!controller?.method || controller.methodStart === undefined || controller.methodEnd === undefined) return [];
        const effective = workspace.publicInstanceMethod(controller.className, controller.method);
        return effective?.fqcn.toLowerCase() === member.fqcn.toLowerCase()
          ? [{ uri: controller.uri, start: controller.methodStart, end: controller.methodEnd }] : [];
      }) : [];
    connection.console.info(`[references:${id}] routes elapsedMs=${Date.now() - routesStarted}`);
    const eventsStarted = Date.now();
    // Every event reference we can return must belong to a registered service
    // whose effective method resolves to the requested declaration. Check that
    // inexpensive condition before running the project-wide event provider.
    const registeredClasses = root ? [...new Set(symfonyServiceCatalog(root).map((service) => service.className))] : [];
    const eventRelevant = type ? registeredClasses.some((fqcn) => fqcn.toLowerCase() === type.fqcn.toLowerCase())
      : member?.kind === 'method' ? registeredClasses.some((fqcn) =>
        workspace.publicInstanceMethod(fqcn, member.name)?.fqcn.toLowerCase() === member.fqcn.toLowerCase()) : false;
    if (root && eventRelevant) {
      await runEventProvider(root, indexingGeneration, workspace, () => !token.isCancellationRequested, true);
      if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
      if (documents.get(document.uri)?.version !== version) throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'documentChangedReferences'));
    }
    const externalEvents = eventRelevant && root ? externalSymfonyEventsByRoot.get(root) : undefined;
    const subscriptions = (externalEvents?.subscriptions ?? [])
      .filter((fact) => workspace.publicInstanceMethod(fact.subscriberFqcn, fact.listener) !== undefined);
    const matchingSubscriptions = type
      ? subscriptions.filter((fact) => fact.subscriberFqcn.toLowerCase() === type.fqcn.toLowerCase())
      : member?.kind === 'method' ? subscriptions.filter((fact) => workspace.publicInstanceMethod(fact.subscriberFqcn, fact.listener)?.fqcn.toLowerCase()
        === member.fqcn.toLowerCase()) : [];
    const eventLocations = matchingSubscriptions.map((fact) => type
      ? { uri: fact.uri, start: fact.eventStart, end: fact.eventEnd }
      : { uri: fact.uri, start: fact.listenerStart, end: fact.listenerEnd });
    const matchingTaggedListeners = (type || member?.kind === 'method') ? symfonyServiceCatalog(root)
      .filter((service) => !type || service.className.toLowerCase() === type.fqcn.toLowerCase())
      .flatMap((service) => service.eventListeners.filter((listener) => {
        const effective = workspace.publicInstanceMethod(service.className, listener.method);
        return effective !== undefined && (type || effective.fqcn.toLowerCase() === member!.fqcn.toLowerCase());
      })) : [];
    const taggedEventLocations = matchingTaggedListeners.map((listener) => type
      ? { uri: listener.uri, start: listener.eventStart, end: listener.eventEnd }
      : { uri: listener.uri, start: listener.methodStart, end: listener.methodEnd });
    const subscribedEvents = new Set([...matchingSubscriptions.map((fact) => fact.event.toLowerCase()),
      ...matchingTaggedListeners.map((listener) => listener.event.toLowerCase())]);
    if (root && subscribedEvents.size) await hydrateCanonicalTypes(workspace, root, [
      'Symfony\\Contracts\\EventDispatcher\\EventDispatcherInterface',
      'Symfony\\Component\\EventDispatcher\\EventDispatcherInterface',
    ]);
    if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
    if (documents.get(document.uri)?.version !== version) throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'documentChangedReferences'));
    const dispatcherOwners = new Set([
      'symfony\\contracts\\eventdispatcher\\eventdispatcherinterface',
      'symfony\\component\\eventdispatcher\\eventdispatcherinterface',
    ]);
    const dispatchCandidates = externalEvents?.dispatches ?? [];
    const dispatchLocations = subscribedEvents.size ? dispatchCandidates.filter((fact) => {
        if (!subscribedEvents.has(fact.event.toLowerCase())) return false;
        const target = workspace.referenceMemberAt(fact.uri, fact.dispatchStart);
        if (target?.kind !== 'method' || target.name.toLowerCase() !== 'dispatch') return false;
        const owner = target.fqcn.split('::')[0]!; const normalized = owner.toLowerCase();
        return dispatcherOwners.has(normalized)
          || workspace.isSubtype(owner, 'Symfony\\Contracts\\EventDispatcher\\EventDispatcherInterface')
          || workspace.isSubtype(owner, 'Symfony\\Component\\EventDispatcher\\EventDispatcherInterface');
      }).map((fact) => ({ uri: fact.uri, start: fact.eventStart, end: fact.eventEnd })) : [];
    connection.console.info(`[references:${id}] events elapsedMs=${Date.now() - eventsStarted}`);
    // Framework queries can hydrate declarations and invalidate PHP query
    // caches. Finish that work before computing the reusable semantic result.
    const frameworkLocations = [...serviceLocations, ...serviceReferenceLocations, ...controllerLocations,
      ...eventLocations, ...taggedEventLocations, ...dispatchLocations];
    const frameworkFingerprint = referenceHasFrameworkProviders()
      ? referenceFrameworkFingerprint(workspace, frameworkLocations) : undefined;
    // The after-scan proof costs a complete source snapshot. Class references
    // already resolve in milliseconds after scanning, so only method queries
    // can recover enough semantic work to justify that extra validation.
    const frameworkCacheEligible = !frameworkFingerprint || member?.kind === 'method';
    if (frameworkFingerprint && frameworkCacheEligible && root && scope === 'project') {
      const restored = await restoreReferenceResult(root, workspace, document.uri, offset, context.includeDeclaration,
        id, () => token.isCancellationRequested, frameworkFingerprint);
      if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
      if (documents.get(document.uri)?.version !== version || routesUsedRevision !== routeProviderCacheRevision) {
        throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'referenceInputsChanged'));
      }
      if (restored) {
        connection.console.info(`[references:${id}] result count=${restored.length} coverage=validated-persistent-query elapsedMs=${Date.now() - started}`);
        return restored;
      }
    }
    const semanticStarted = Date.now();
    const writeReferenceResult = root && scope === 'project'
      ? prepareReferenceWrite(root, workspace, document.uri, offset, context.includeDeclaration, id, frameworkFingerprint,
        namedTarget ? { uri: document.uri, names: [...candidateNames].sort(),
          mode: closedPromotedTarget ? 'named-argument' : 'symbol', deferBodies: member?.kind === 'method' } : undefined,
        eventRelevant) : undefined;
    const semanticLocations = workspace.references(document.uri, offset, context.includeDeclaration);
    connection.console.info(`[references:${id}] semantic count=${semanticLocations.length} elapsedMs=${Date.now() - semanticStarted}`);
    const rawLocations = [...new Map([...semanticLocations, ...frameworkLocations]
      .map((location) => [`${location.uri}:${location.start}:${location.end}`, location])).values()];
    const resolvedLocations = await Promise.all(rawLocations.map(async (location) => {
      const openTarget = documents.get(location.uri); let source = openTarget?.getText() ?? workspace.source(location.uri);
      if (source === undefined) {
        const path = pathForUri(location.uri); if (path) try { source = await readFile(path, 'utf8'); } catch { /* Missing framework source. */ }
      }
      const languageId = location.uri.endsWith('.php') ? 'php' : location.uri.endsWith('.xml') ? 'xml' : 'yaml';
      const target = openTarget ?? (source === undefined ? undefined : TextDocument.create(location.uri, languageId, 0, source));
      return target ? { uri: location.uri, range: { start: target.positionAt(location.start), end: target.positionAt(location.end) } } : undefined;
    }));
    const locations = resolvedLocations.flatMap((location) => location ? [location] : []);
    if (token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, protocolMessage(clientDiagnosticLanguage, 'referencesCancelled'));
    if (documents.get(document.uri)?.version !== version) throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'documentChangedReferences'));
    if (symfonyClassTarget && root && routesUsedRevision !== routeProviderCacheRevision) {
      throw new ResponseError(LSPErrorCodes.ContentModified, protocolMessage(clientDiagnosticLanguage, 'routeDocumentsChanged'));
    }
    writeReferenceResult?.(locations);
    connection.console.info(`[references:${id}] result count=${locations.length} coverage=${scope === 'document' ? 'document' : 'project-and-loaded-dependencies'}`);
    return locations;
  } finally {
    recordTestQueryDuration('references', timingStarted);
    connection.console.info(`[references:${id}] end elapsedMs=${Date.now() - started}`);
  }
  } finally {
    if (openingRoot && adoptPreparation && adoptedReferenceSourcePreparations.get(openingRoot) === adoptPreparation) {
      adoptedReferenceSourcePreparations.delete(openingRoot);
    }
    if (activeReferenceRequest?.id === id) activeReferenceRequest = undefined;
  }
});

connection.onSignatureHelp(async ({ textDocument, position }, token) => {
  const document = documents.get(textDocument.uri);
  if (!document || token.isCancellationRequested) return null;
  const queryVersion = document.version;
  if (testPauseNextQueries.has('signatureHelp')) await pauseTestQuery('signatureHelp');
  const workspace = await semanticForOpenQuery(document, token); if (!workspace) return null; const offset = document.offsetAt(position);
  if (!currentQueryDocument(document, token, queryVersion)) return null;
  if (document.languageId === 'php' && phpVersionForUri(document.uri).startsWith('7.')
    && workspace.isLegacyHashCommentAt(document.uri, offset)) return null;
  const root = rootForUri(document.uri);
  const attributeConstructorType = document.languageId === 'php' ? workspace.attributeConstructorTypeAt(document.uri, offset) : undefined;
  if (root && document.languageId === 'php') refreshStaleOpenFunctionSourceAt(workspace, document.uri, offset);
  if (root && document.languageId === 'php') refreshStaleOpenTypeSourceAt(workspace, document.uri, offset,
    [...workspace.memberCallOwnerTypeNamesAt(document.uri, offset), ...(attributeConstructorType ? [attributeConstructorType] : [])]);
  if (root && attributeConstructorType && !workspace.typeByFqcn(attributeConstructorType))
    await hydrateCanonicalTypes(workspace, root, [attributeConstructorType]);
  if (token.isCancellationRequested || documents.get(document.uri)?.version !== queryVersion) return null;
  if (root && document.languageId === 'php' && !workspace.signatures(document.uri, offset).length) {
    if (!await hydrateQueryFunctionDependencies(workspace, root, document.uri, offset,
      () => !currentQueryDocument(document, token, queryVersion))) return null;
    await hydrateMemberOwnerChain(workspace, root, () => workspace.memberCallOwnerTypeNamesAt(document.uri, offset),
      () => workspace.signatures(document.uri, offset).length > 0,
      () => token.isCancellationRequested || documents.get(document.uri)?.version !== queryVersion);
  }
  if (token.isCancellationRequested || documents.get(document.uri)?.version !== queryVersion) return null;
  const signatures = workspace.signatures(document.uri, offset);
  if (!signatures.length || token.isCancellationRequested) return null;
  const activeSignature = signatures.findIndex((signature) => !signature.activeParameterUncertain
    && (signature.parameters.length === 0 || signature.activeParameter < signature.parameters.length));
  if (activeSignature < 0) return null;
  const selected = signatures[activeSignature]!;
  return {
    activeSignature,
    activeParameter: Math.min(selected.activeParameter, Math.max(0, selected.parameters.length - 1)),
    signatures: signatures.map((signature) => {
      const parameters = signature.parameters.map((parameter) => ({ label: displayPhpParameter(parameter) }));
      return { label: `${signature.name}(${parameters.map((parameter) => parameter.label).join(', ')})${signature.returnType ? `: ${signature.returnType}` : ''}`, parameters };
    }),
  };
});

connection.onPrepareRename(async ({ textDocument, position }, token) => {
  const document = documents.get(textDocument.uri); const root = rootForUri(textDocument.uri);
  if (!document || !root || token.isCancellationRequested) return null;
  if (/\.php$/i.test(document.uri)) {
    const service = await symfonyServiceRenamePlan({ textDocument: { uri: document.uri, version: document.version },
      position, source: document.getText() }, () => token.isCancellationRequested);
    if (service) return { range: service.range, placeholder: service.serviceId };
    const parameter = await symfonyParameterRenamePlan({ textDocument: { uri: document.uri, version: document.version },
      position, source: document.getText() }, () => token.isCancellationRequested);
    if (parameter) return { range: parameter.range, placeholder: parameter.parameterId };
    const route = await symfonyRouteRenamePlan({ textDocument: { uri: document.uri, version: document.version },
      position, source: document.getText() }, () => token.isCancellationRequested);
    if (route) return { range: route.range, placeholder: route.routeName };
  }
  const workspace = await semanticForUri(document.uri);
  const offset = document.offsetAt(position);
  const localTarget = workspace.localVariableRename(document.uri, offset);
  if (localTarget) return { range: { start: document.positionAt(localTarget.start), end: document.positionAt(localTarget.end) }, placeholder: localTarget.name };
  const promotedProbe = workspace.closedPromotedPropertyRename(document.uri, offset);
  if (promotedProbe) {
    if (!await scanNamedCandidates(workspace, root, new Set([promotedProbe.name.toLowerCase()]), () => token.isCancellationRequested, 2, 'named-argument')) return null;
    const promotedTarget = workspace.closedPromotedPropertyRename(document.uri, offset);
    return promotedTarget ? { range: { start: document.positionAt(promotedTarget.start), end: document.positionAt(promotedTarget.end) }, placeholder: promotedTarget.name } : null;
  }
  if (!await ensureProjectCompleteRoot(root, () => token.isCancellationRequested)) return null;
  const scopedTarget = workspace.closedPromotedPropertyRename(document.uri, offset)
    ?? workspace.localVariableRename(document.uri, offset);
  // Lazy/source-only startup does not mark the global reference index complete.
  // Ordinary Rename can establish its own complete, current PHP source scope.
  if (!scopedTarget && !completeRoots.has(root)
    && !await refreshRefactorDiskSources(workspace, root, () => token.isCancellationRequested)) return null;
  const target = scopedTarget ?? canonicalTypeRename(workspace, root, document.uri, offset)
    ?? workspace.methodRename(document.uri, offset)
    ?? workspace.propertyRename(document.uri, offset)
    ?? workspace.functionRename(document.uri, offset)
    ?? workspace.constantRename(document.uri, offset);
  if (!target || token.isCancellationRequested) return null;
  return { range: { start: document.positionAt(target.start), end: document.positionAt(target.end) }, placeholder: target.name };
});

type VerifiedDiskSource = { size: number; mtimeMs: number; ctimeMs: number; source: string; hash: string };
// Reuse only disk-backed facts; each request still inventories and stats every file.
const verifiedDiskSources = new WeakMap<SemanticWorkspace, Map<string, VerifiedDiskSource>>();

// Establish current PHP source coverage for a refactor request without marking
// framework providers or the global reference index ready.
async function refreshRefactorDiskSources(workspace: SemanticWorkspace, root: string, cancelled: () => boolean, timing = 'renameDiskRefresh', typeNames?: ReadonlySet<string>, captureVerifiedSource?: () => void, retries = 1): Promise<boolean> {
  await watchedFileChanges;
  await applyPendingFiles();
  const epoch = projectEpochs.get(root) ?? 0;
  const uriForSourcePath = indexedUriResolver(root);
  let openPathsRevision = -1;
  let openPathLocations: typeof workspaceFolderLocations | undefined;
  const openUrisByPath = new Map<string, string>();
  const openDocumentForPath = (path: string): TextDocument | undefined => {
    if (openPathsRevision !== openDocumentPathRevision || openPathLocations !== workspaceFolderLocations) {
      openPathsRevision = openDocumentPathRevision; openPathLocations = workspaceFolderLocations;
      openUrisByPath.clear();
      for (const document of documents.all()) {
        const documentPath = pathForUri(document.uri); if (!documentPath) continue;
        const key = filesystemPathKey(workspaceAliasPath(documentPath));
        if (!openUrisByPath.has(key)) openUrisByPath.set(key, document.uri);
      }
    }
    const uri = openUrisByPath.get(filesystemPathKey(workspaceAliasPath(path)));
    // Resolve the live document each time: cached URIs never cache unsaved text.
    return uri ? documents.get(uri) : undefined;
  };
  const current = new Set<string>();
  const changedUris = new Set<string>();
  let changedUri: string | undefined;
  const project = await composerProjectForRoot(root);
  const preparedProject = indexingMode === 'progressive' && project !== undefined
    && referenceSourceReadyRoots.get(root) === epoch;
  const projectPaths = preparedProject ? projectAutoloadPaths(project!) : [];
  const currentProject = new Set<string>();
  let projectSourcesCovered = preparedProject;
  const rememberProjectSource = (uri: string, path: string, source?: string): void => {
    if (!preparedProject || !projectPaths.some(sourceRoot => pathWithin(sourceRoot, path))) return;
    currentProject.add(uri);
    if (source !== undefined && workspace.source(uri) !== source) {
      projectSourcesCovered = false; changedUri = uri; changedUris.add(uri);
    }
  };
  const selectedNames = typeNames ? [...typeNames] : undefined;
  const reuseChecks = Boolean(selectedNames || captureVerifiedSource);
  const previousChecks = reuseChecks ? verifiedDiskSources.get(workspace) : undefined;
  const loadedChecks = new Map<string, Pick<VerifiedDiskSource, 'source' | 'hash'>>();
  const nextChecks = reuseChecks ? new Map<string, VerifiedDiskSource>() : undefined;
  const verifiedSources = reuseChecks ? new Map<string, string | undefined>() : undefined;
  const inspected = new Map<string, Omit<VerifiedDiskSource, 'source' | 'hash'> & { matchesHash?: boolean }>();
  const refreshStarted = testMode ? performance.now() : 0;
  const statBatches = new SourceStatBatches(() => !cancelled() && (projectEpochs.get(root) ?? 0) === epoch,
    undefined, reuseChecks ? { expectedHash: (path: string): string | undefined => {
      const known = previousChecks?.get(path); if (known) return known.hash;
      // Already indexed text is only a candidate: the worker must still hash
      // the current disk bytes before the first refactor can reuse it.
      const source = workspace.source(uriForSourcePath(path));
      if (source === undefined) return undefined;
      const candidate = { source, hash: createHash('sha256').update(source).digest('hex') };
      loadedChecks.set(path, candidate); return candidate.hash;
    },
      maxSourceBytes: indexLimits.maxFileSizeBytes, parallelism: 4 } : undefined);
  const scan = await indexComposerSources(root, {
    project, includeDependencies: true, limits: indexLimits,
    // Match the existing bounded worker batch; source and scan budgets remain enforced.
    readConcurrency: 128, yieldEvery: 100, inspectSource: async path => {
      const stamp = await statBatches.inspect(path); inspected.set(path, stamp); return stamp;
    },
    skipSource: reuseChecks ? (path, info): boolean => {
      const stamp = inspected.get(path);
      const loaded = loadedChecks.get(path);
      const known = previousChecks?.get(path) ?? (stamp && loaded ? { ...stamp, ...loaded } : undefined);
      if (!known) return false;
      // Metadata can collide after rapid equal-size writes with restored mtime.
      // Reuse only after the worker verifies the actual bytes as well.
      if (inspected.get(path)?.matchesHash !== true) return false;
      if (known.size !== info.size || known.mtimeMs !== info.mtimeMs || known.ctimeMs !== info.ctimeMs) return false;
      const uri = uriForSourcePath(path);
      const open = openDocumentForPath(path);
      if (workspace.source(uri) !== known.source || open && open.getText() !== known.source) return false;
      if (!selectedNames && workspace.implementationState(uri) !== 'loaded') return false;
      rememberProjectSource(uri, path, known.source);
      current.add(uri); nextChecks!.set(path, known); verifiedSources!.set(uri, known.source);
      return true;
    } : undefined,
    shouldContinue: () => !cancelled() && (projectEpochs.get(root) ?? 0) === epoch,
    uriForPath: uriForSourcePath,
    onSource: ({ uri, path, source }) => {
      current.add(uri);
      const open = openDocumentForPath(path);
      const effective = open?.getText() ?? source;
      const previous = workspace.source(uri);
      const normalizedSource = selectedNames ? effective.toLowerCase() : undefined;
      const relevant = !selectedNames || selectedNames.some(name => normalizedSource!.includes(name));
      // Imports need complete discovery of selected type names, not the bodies
      // of unrelated new vendor files. Refresh changed indexed files as well
      // so removed declarations cannot survive under their old names.
      if ((previous !== effective || !selectedNames && workspace.implementationState(uri) !== 'loaded') && (relevant || previous !== undefined)) {
        workspace.update(uri, effective, Boolean(open)); changedUri = uri; changedUris.add(uri);
      }
      rememberProjectSource(uri, path, effective);
      verifiedSources?.set(uri, workspace.source(uri));
      const stamp = inspected.get(path);
      if (nextChecks && stamp && effective === source && workspace.source(uri) === source) nextChecks.set(path, { size: stamp.size, mtimeMs: stamp.mtimeMs, ctimeMs: stamp.ctimeMs, source,
        hash: createHash('sha256').update(source).digest('hex') });
      return undefined;
    },
  }).finally(() => statBatches.close());
  recordTestQueryDuration(timing, refreshStarted);
  if (testPauseNextQueries.has(timing)) await pauseTestQuery(timing);
  let sourceSuperseded = false;
  for (const [uri, source] of verifiedSources ?? []) {
    if (workspace.source(uri) !== source || !selectedNames && workspace.implementationState(uri) !== 'loaded') { sourceSuperseded = true; break; }
  }
  const epochSuperseded = (projectEpochs.get(root) ?? 0) !== epoch;
  const superseded = epochSuperseded || sourceSuperseded;
  if (!scan.complete || cancelled() || superseded) {
    if (changedUri) invalidateCandidates(changedUri);
    // Watchers or a background snapshot can supersede checked refactor facts.
    // Refresh once; cancellation, further supersession and budgets fail closed.
    if (superseded && retries > 0 && !cancelled()) {
      recordTestQueryDuration(`${timing}${epochSuperseded ? 'EpochRetry' : 'SourceRetry'}`, refreshStarted);
      return refreshRefactorDiskSources(workspace, root, cancelled, timing, typeNames, captureVerifiedSource, retries - 1);
    }
    return false;
  }
  for (const uri of indexedUrisByRoot.get(root) ?? []) {
    if (!current.has(uri) && !documents.get(uri)) { workspace.remove(uri); changedUri = uri; changedUris.add(uri); }
  }
  indexedUrisByRoot.set(root, current);
  if (nextChecks) verifiedDiskSources.set(workspace, nextChecks);
  if (changedUri) {
    // Only a complete, current scan may reuse project-source preparation.
    // Unknown unrelated project files still require the ordinary preparation.
    const preserveProject = projectSourcesCovered && referenceSourceReadyRoots.get(root) === epoch;
    if (preserveProject) projectIndexedUrisByRoot.set(root, currentProject);
    invalidateCandidates(changedUri, preserveProject, changedUris);
  }
  if (cancelled()) return false;
  // Consume the verified facts before yielding to background source updates.
  captureVerifiedSource?.();
  return true;
}

connection.onRenameRequest(async (params, token) => {
  const { textDocument, position, newName } = params;
  const requested = params as typeof params & { phpCompanion?: { renameFile?: unknown; includePhpDoc?: unknown } };
  const renameFile = requested.phpCompanion?.renameFile !== false;
  const includePhpDoc = requested.phpCompanion?.includePhpDoc !== false;
  const document = documents.get(textDocument.uri); const root = rootForUri(textDocument.uri);
  if (!document || !root || token.isCancellationRequested) return null;
  if (/\.php$/i.test(document.uri)) {
    const service = await symfonyServiceRenamePlan({ textDocument: { uri: document.uri, version: document.version },
      position, source: document.getText(), newName }, () => token.isCancellationRequested);
    if (service) return { changes: service.changes, phpCompanion: { sourceHashes: service.sourceHashes } };
    const parameter = await symfonyParameterRenamePlan({ textDocument: { uri: document.uri, version: document.version },
      position, source: document.getText(), newName }, () => token.isCancellationRequested);
    if (parameter) return { changes: parameter.changes, phpCompanion: { sourceHashes: parameter.sourceHashes } };
    const route = await symfonyRouteRenamePlan({ textDocument: { uri: document.uri, version: document.version },
      position, source: document.getText(), newName }, () => token.isCancellationRequested);
    if (route) return { changes: route.changes, phpCompanion: { sourceHashes: route.sourceHashes } };
  }
  if (!isValidPhpIdentifier(newName)) return null;
  const workspace = await semanticForUri(document.uri); if (token.isCancellationRequested) return null;
  const offset = document.offsetAt(position);
  let scopedTarget: ReturnType<SemanticWorkspace['localVariableRename']> | ReturnType<SemanticWorkspace['closedPromotedPropertyRename']>
    = workspace.localVariableRename(document.uri, offset, newName);
  if (!scopedTarget) {
    const promotedProbe = workspace.closedPromotedPropertyRename(document.uri, offset);
    if (promotedProbe) {
      if (!await scanNamedCandidates(workspace, root, new Set([promotedProbe.name.toLowerCase()]), () => token.isCancellationRequested, 2, 'named-argument')) return null;
      scopedTarget = workspace.closedPromotedPropertyRename(document.uri, offset, newName);
      if (!scopedTarget) return null;
    } else {
      if (!await ensureProjectCompleteRoot(root, () => token.isCancellationRequested)) return null;
      scopedTarget = workspace.closedPromotedPropertyRename(document.uri, offset, newName)
        ?? workspace.localVariableRename(document.uri, offset, newName);
    }
  }
  // Watcher delivery can lag behind a new disk consumer. A completed earlier
  // index alone does not prove that a cross-file edit plan covers current files.
  if (!scopedTarget && !await refreshRefactorDiskSources(workspace, root, () => token.isCancellationRequested)) return null;
  const symbolPlanStarted = testMode ? performance.now() : 0;
  const typeTarget = scopedTarget ? undefined : canonicalTypeRename(workspace, root, document.uri, offset, newName, includePhpDoc);
  const target = scopedTarget ?? typeTarget
    ?? workspace.methodRename(document.uri, offset, newName)
    ?? workspace.propertyRename(document.uri, offset, newName)
    ?? workspace.functionRename(document.uri, offset, newName)
    ?? workspace.constantRename(document.uri, offset, newName);
  recordTestQueryDuration('renameSymbolPlan', symbolPlanStarted);
  if (!target) return null;
  let fileRename: { oldUri: string; newUri: string } | undefined;
  if (typeTarget && renameFile) {
    const declarationPath = pathForUri(typeTarget.declarationUri); const mappings = projectMappingsByRoot.get(root) ?? [];
    const canonical = declarationPath && new Set(resolvePsr4Class(typeTarget.fqcn, mappings).map((candidate) => resolve(candidate))).has(resolve(declarationPath));
    if (canonical && declarationPath && basename(declarationPath) === `${typeTarget.name}.php`) {
      const targetPath = resolve(dirname(declarationPath), `${newName}.php`);
      if (!await fileOperationDestinationAvailable(declarationPath, targetPath)) return null;
      fileRename = { oldUri: typeTarget.declarationUri, newUri: indexedUriForPath(root, targetPath) };
    }
  }
  // LSP documentChanges are applied in array order. Edit the existing
  // declaration document before renaming its file; addressing the destination
  // after RenameFile is not reliably representable by VS Code's WorkspaceEdit.
  const plannedEdits = [...target.locations.map(location => ({ ...location, newText: newName })), ...(typeTarget?.additionalEdits ?? [])];
  const originalUri = (uri: string): string => uri;
  const uris = [...new Set(plannedEdits.map((location) => location.uri))];
  const snapshots = uris.flatMap((uri) => {
    const sourceUri = originalUri(uri);
    const source = documents.get(sourceUri)?.getText() ?? workspace.source(sourceUri); if (source === undefined) return [];
    return [{ uri, version: documents.get(uri)?.version ?? null, length: source.length }];
  });
  if (snapshots.length !== uris.length) return null;
  const label = 'fqcn' in target ? `symbol ${target.fqcn}` : `local variable $${target.name}`;
  const plan = createEditPlan(`Rename ${label} to ${newName}`, snapshots, plannedEdits,
    fileRename ? [{ kind: 'rename', oldUri: fileRename.oldUri, newUri: fileRename.newUri }] : []);
  const changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>> = {};
  for (const edit of plan.textEdits) {
    const sourceUri = originalUri(edit.uri); const source = documents.get(sourceUri)?.getText() ?? workspace.source(sourceUri); if (source === undefined) return null;
    const targetDocument = documents.get(sourceUri) ?? TextDocument.create(edit.uri, 'php', 0, source);
    (changes[edit.uri] ??= []).push({ range: { start: targetDocument.positionAt(edit.start), end: targetDocument.positionAt(edit.end) }, newText: edit.newText });
  }
  const checkedSources = 'checkedUris' in target && Array.isArray(target.checkedUris) ? target.checkedUris.filter((uri): uri is string => typeof uri === 'string') : [];
  const checkedUris = [...new Set([...uris, ...checkedSources])];
  if (checkedUris.some(uri => (documents.get(uri)?.getText() ?? workspace.source(uri)) === undefined)) return null;
  const sourceHashes = Object.fromEntries(checkedUris.map((uri) => {
    const source = documents.get(uri)?.getText() ?? workspace.source(uri)!;
    return [uri, createHash('sha256').update(source).digest('hex')];
  }));
  if (!plan.fileOperations.length) {
    if (testPauseNextQueries.has('rename')) await pauseTestQuery('rename');
    return { changes, phpCompanion: { sourceHashes } };
  }
  if (testPauseNextQueries.has('rename')) await pauseTestQuery('rename');
  return { documentChanges: [
    ...Object.entries(changes).map(([uri, edits]) => ({ textDocument: { uri, version: null }, edits })),
    ...plan.fileOperations.map((operation) => operation.kind === 'rename'
      ? { kind: 'rename' as const, oldUri: operation.oldUri, newUri: operation.newUri, options: { overwrite: operation.overwrite ?? false } }
      : operation),
  ], phpCompanion: { sourceHashes } };
});

function interfaceExtractionHash(plan: NonNullable<ReturnType<SemanticWorkspace['extractInterface']>>, targetUri: string): string {
  return createHash('sha256').update(JSON.stringify({ classFqcn: plan.classFqcn, interfaceFqcn: plan.interfaceFqcn,
    insertOffset: plan.insertOffset, insertText: plan.insertText, interfaceSource: plan.interfaceSource, targetUri })).digest('hex');
}

async function checkedInterfaceExtraction(workspace: SemanticWorkspace, document: TextDocument,
  position: { line: number; character: number }, phpVersion: string, cancelled: () => boolean): Promise<ReturnType<SemanticWorkspace['extractInterface']>> {
  // Select the local declaration even if an old external declaration makes
  // global lookup ambiguous: the checked scan must be able to remove it.
  const localClasses = workspace.typeCandidatesAt(document.uri, document.offsetAt(position))
    .filter(type => type.kind === 'class' && type.uri === document.uri);
  const selectedClass = localClasses.length === 1 ? localClasses[0] : undefined;
  const root = selectedClass?.kind === 'class' && selectedClass.uri === document.uri ? rootForUri(document.uri) : undefined;
  if (!root || !selectedClass || !await ensureProjectCompleteRoot(root, cancelled)) return undefined;
  let plan = workspace.extractInterface(document.uri, document.offsetAt(position), phpVersion);
  const ready = await refreshRefactorDiskSources(workspace, root, cancelled, 'extractInterfaceDiskRefresh',
    new Set([selectedClass.name.toLowerCase(), `${selectedClass.name}Interface`.toLowerCase()]), () => {
      plan = workspace.extractInterface(document.uri, document.offsetAt(position), phpVersion);
    });
  return ready && !cancelled() ? plan : undefined;
}

function generationHierarchySnapshots(workspace: SemanticWorkspace, fqcn: string): Record<string, string> | undefined {
  const uris = workspace.declarationHierarchySourceUris(fqcn); if (!uris) return undefined;
  const entries: Array<[string, string]> = [];
  for (const uri of uris) {
    if (isBuiltinDocumentUri(uri)) continue;
    const text = documents.get(uri)?.getText() ?? workspace.source(uri); if (text === undefined) return undefined;
    entries.push([uri, createHash('sha256').update(text).digest('hex')]);
  }
  return Object.fromEntries(entries);
}

function generationHierarchyHash(fqcn: string, snapshots: Record<string, string>): string {
  return createHash('sha256').update(JSON.stringify([fqcn.toLowerCase(), Object.entries(snapshots)
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)])).digest('hex');
}

connection.onRequest('phpCompanion/validateGenerationHierarchy', async (params: {
  textDocument?: { uri?: unknown; version?: unknown }; classFqcn?: unknown; sourcesHash?: unknown;
}, token) => {
  const document = typeof params.textDocument?.uri === 'string' ? documents.get(params.textDocument.uri) : undefined;
  if (!document || params.textDocument?.version !== document.version || typeof params.classFqcn !== 'string'
    || !params.classFqcn || params.classFqcn.length > 1024 || typeof params.sourcesHash !== 'string'
    || !/^[a-f0-9]{64}$/.test(params.sourcesHash) || token.isCancellationRequested) return false;
  const fqcn = params.classFqcn; const version = document.version; const phpVersion = phpVersionForUri(document.uri);
  const root = rootForUri(document.uri);
  const workspace = await semanticForUri(document.uri);
  if (root && !await ensureProjectCompleteRoot(root, () => token.isCancellationRequested)) return false;
  let valid = false;
  const capture = (): void => {
    const local = workspace.typeDeclarationsNamed(fqcn.slice(fqcn.lastIndexOf('\\') + 1))
      .some(type => type.uri === document.uri && type.kind === 'class' && type.fqcn.toLowerCase() === fqcn.toLowerCase());
    const snapshots = local ? generationHierarchySnapshots(workspace, fqcn) : undefined;
    valid = Boolean(snapshots && generationHierarchyHash(fqcn, snapshots) === params.sourcesHash);
  };
  let ready: boolean;
  if (root) ready = await refreshRefactorDiskSources(workspace, root, () => token.isCancellationRequested, 'generationHierarchyDiskRefresh', undefined, capture);
  else {
    // Loose files retain their existing known-document scope; there is no project
    // inventory to scan. Pending open/close/edit events must still invalidate it.
    await watchedFileChanges; await applyPendingFiles(); capture(); ready = !token.isCancellationRequested;
  }
  return ready && valid && rootForUri(document.uri) === root && phpVersionForUri(document.uri) === phpVersion
    && currentQueryDocument(document, token, version);
});

connection.onRequest('phpCompanion/validateInterfaceExtraction', async (params: {
  textDocument?: { uri?: unknown; version?: unknown }; position?: { line?: unknown; character?: unknown }; planHash?: unknown;
}, token) => {
  const uri = params.textDocument?.uri;
  const document = typeof uri === 'string' ? documents.get(uri) : undefined;
  const position = params.position;
  if (!document || params.textDocument?.version !== document.version || typeof params.planHash !== 'string'
    || !/^[a-f0-9]{64}$/.test(params.planHash) || !position || typeof position.line !== 'number'
    || typeof position.character !== 'number' || !Number.isSafeInteger(position.line) || !Number.isSafeInteger(position.character)
    || position.line < 0 || position.character < 0 || token.isCancellationRequested) return false;
  const version = document.version; const phpVersion = phpVersionForUri(document.uri);
  const root = rootForUri(document.uri); if (!root) return false;
  const workspace = await semanticForUri(document.uri);
  const plan = await checkedInterfaceExtraction(workspace, document, position as { line: number; character: number },
    phpVersion, () => token.isCancellationRequested);
  const mappings = projectMappingsByRoot.get(root) ?? [];
  const sourcePath = pathForUri(document.uri);
  const sourceMatches = plan && sourcePath && resolvePsr4Class(plan.classFqcn, mappings).some(path => resolve(path) === resolve(sourcePath));
  const targetPaths = plan ? [...new Set(resolvePsr4Class(plan.interfaceFqcn, mappings).map(path => resolve(path)))] : [];
  const targetUri = targetPaths.length === 1 ? indexedUriForPath(root, targetPaths[0]!) : undefined;
  return Boolean(plan && sourceMatches && targetUri && rootForUri(document.uri) === root
    && interfaceExtractionHash(plan, targetUri) === params.planHash
    && phpVersionForUri(document.uri) === phpVersion && currentQueryDocument(document, token, version));
});

const typeMismatchCodes = new Set(['php.argument.type-mismatch', 'php.return.type-mismatch', 'php.assignment.type-mismatch']);

interface TypeDiagnosticExplanation {
  subject: string;
  parameter?: string;
  expectedType: string;
  actualType: string;
  expected?: Location;
  call?: { name: string; usage?: Location; definition?: Location };
}

connection.onRequest('phpCompanion/explainTypeDiagnostic', async (params: {
  uri: string; version: number; code: string; message: string; range: Range;
}, token: CancellationToken): Promise<TypeDiagnosticExplanation | undefined> => {
  const document = documents.get(params.uri);
  if (!document || !currentQueryDocument(document, token, params.version) || !typeMismatchCodes.has(params.code)) return;
  const published = lastPublishedDiagnostics.get(document.uri);
  if (published?.document !== document || published.version !== params.version) return;
  const diagnostics = JSON.parse(published.serialized) as Diagnostic[];
  const diagnostic = diagnostics.find(item => item.code === params.code && item.message === params.message
    && item.range.start.line === params.range.start.line && item.range.start.character === params.range.start.character
    && item.range.end.line === params.range.end.line && item.range.end.character === params.range.end.character);
  if (!diagnostic) return;
  const workspace = await semanticForUri(document.uri);
  if (!currentQueryDocument(document, token, params.version)) return;
  const start = document.offsetAt(diagnostic.range.start), end = document.offsetAt(diagnostic.range.end);
  const mismatches = params.code === 'php.argument.type-mismatch' ? workspace.incompatibleArguments(document.uri)
    : params.code === 'php.return.type-mismatch' ? workspace.incompatibleReturns(document.uri)
      : workspace.incompatibleAssignments(document.uri);
  const mismatch = mismatches.find(row => row.start === start && row.end === end);
  if (!mismatch) return;
  const declaration = workspace.diagnosticTypeDeclaration(mismatch);
  const call = workspace.diagnosticExpressionCall(document.uri, start, end);
  const location = (item: SemanticLocation): Location | undefined => {
    const target = documents.get(item.uri);
    const text = workspace.source(item.uri);
    const file = target ?? (text === undefined ? undefined : TextDocument.create(item.uri, 'php', 0, text));
    return file && { uri: item.uri, range: { start: file.positionAt(item.start), end: file.positionAt(item.end) } };
  };
  return {
    subject: 'variable' in mismatch && typeof mismatch.variable === 'string' ? mismatch.variable : mismatch.callable,
    parameter: 'parameter' in mismatch && typeof mismatch.parameter === 'string' ? mismatch.parameter : undefined,
    expectedType: mismatch.expectedType, actualType: mismatch.actualType, expected: declaration && location(declaration),
    call: call && { name: call.name, usage: location(call), definition: location(call.declaration) },
  };
});

connection.onCodeAction(async (params, token) => {
  const { textDocument, range, context } = params;
  const requestedImportSort = (params as typeof params & { phpCompanion?: { importSort?: unknown } }).phpCompanion?.importSort;
  const importSort = requestedImportSort === 'fqcn' ? 'fqcn' : 'grouped';
  const document = documents.get(textDocument.uri);
  if (!document || token.isCancellationRequested) return [];
  const queryVersion = document.version;
  const targetPhpVersion = phpVersionForUri(document.uri);
  const actions: CodeAction[] = [];
  const invokedQuickFix = context.triggerKind !== 2 && (!context.only || context.only.some(kind => CodeActionKind.QuickFix.startsWith(kind)));
  const localWorkspace = await semanticForUri(document.uri);
  if (invokedQuickFix) {
    for (const diagnostic of context.diagnostics) {
      if (diagnostic.source !== 'SoPHP' || !typeMismatchCodes.has(String(diagnostic.code))) continue;
      const title = codeActionTitle(clientDiagnosticLanguage, 'explainTypeDiagnostic');
      actions.push({ title, kind: CodeActionKind.QuickFix, diagnostics: [diagnostic], command: {
        title, command: 'phpCompanion.explainTypeDiagnostic', arguments: [document.uri, queryVersion, {
          code: diagnostic.code, message: diagnostic.message, range: diagnostic.range,
        }],
      } });
    }
  }
  const diagnostic = context.diagnostics.find((item) => item.code === 'php.namespace.psr4');
  const expected = (diagnostic?.data as { expectedNamespace?: unknown } | undefined)?.expectedNamespace;
  const source = document.getText();
  if (invokedQuickFix && Number(targetPhpVersion) >= 8.1 && /\bmatch\b/i.test(source)) {
    const root = rootForUri(document.uri);
    const match = await enumMatchEdit(await parser(), localWorkspace, document.uri, source, document.offsetAt(range.start),
      async name => { if (root) await hydrateCanonicalTypes(localWorkspace, root, [name], true); });
    if (match && currentQueryDocument(document, token, queryVersion)) {
      const at = document.positionAt(match.start);
      const title = codeActionTitle(clientDiagnosticLanguage, 'completeEnumMatch');
      actions.push({ title, kind: CodeActionKind.QuickFix, edit: { documentChanges: [{
        textDocument: { uri: document.uri, version: queryVersion }, edits: [{ range: { start: at, end: at }, newText: match.text }],
      }] }, command: { title, command: 'phpCompanion.selectMatchExpression', arguments: [document.uri, match.cursor] } });
    }
  }
  if (invokedQuickFix) {
    const at = document.offsetAt(range.start);
    const methodDiagnostic = context.diagnostics.find(item => item.code === 'php.member.unresolved'
      && document.offsetAt(item.range.start) <= at && at <= document.offsetAt(item.range.end));
    if (methodDiagnostic || /\$this\s*->\s*[A-Za-z0-9_]*$/u.test(source.slice(Math.max(0, at - 128), at))) {
      const target = methodDiagnostic ? document.offsetAt(methodDiagnostic.range.start) : at;
      const path = pathForUri(document.uri);
      if (path && !path.split(sep).some(part => part.toLowerCase() === 'vendor')) {
        const root = rootForUri(document.uri);
        const cancelled = (): boolean => !currentQueryDocument(document, token, queryVersion);
        if (root && indexingMode !== 'off') await hydrateMemberOwnerChain(localWorkspace, root,
          () => localWorkspace.memberOwnerTypeNamesAt(document.uri, target), () => false, cancelled);
        const edit = cancelled() ? undefined : localWorkspace.missingThisMethod(document.uri, target, Number(targetPhpVersion) >= 8);
        if (edit) {
          const newline = source.includes('\r\n') ? '\r\n' : '\n';
          const classLineStart = source.lastIndexOf('\n', edit.classStart - 1) + 1;
          const classIndent = /^[\t ]*/u.exec(source.slice(classLineStart))![0];
          const lineStart = source.lastIndexOf('\n', edit.insertOffset - 1) + 1;
          const ownLine = /^[\t ]*$/u.test(source.slice(lineStart, edit.insertOffset));
          const insertion = ownLine ? lineStart : edit.insertOffset;
          const indent = classIndent + '    ';
          const stub = "throw new \\LogicException('Not implemented');";
          const header = `${ownLine ? newline : newline + newline}${indent}private function ${edit.name}(${edit.parameters.join(', ')})${newline}${indent}{${newline}${indent}    `;
          const newText = `${header}${stub}${newline}${indent}}${newline}${ownLine ? '' : classIndent}`;
          const position = document.positionAt(insertion);
          const title = codeActionTitle(clientDiagnosticLanguage, 'generateMissingMethod', edit.name);
          actions.push({ title, kind: CodeActionKind.QuickFix, ...(methodDiagnostic ? { diagnostics: [methodDiagnostic] } : {}),
            edit: { documentChanges: [{ textDocument: { uri: document.uri, version: queryVersion },
              edits: [{ range: { start: position, end: position }, newText }] }] },
            command: { title, command: 'phpCompanion.selectGeneratedMethodBody', arguments: [document.uri, insertion + header.length, stub] },
          });
        }
      }
    }
  }
  if (diagnostic && typeof expected === 'string') {
    const declaration = /\bnamespace\s+([\\A-Za-z_\x80-\xff][A-Za-z0-9_\\\x80-\xff]*)\s*;/.exec(source);
    let edit: { range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string } | undefined;
    if (declaration?.index !== undefined) {
      const nameStart = declaration.index + declaration[0].indexOf(declaration[1]!);
      edit = expected
        ? { range: { start: document.positionAt(nameStart), end: document.positionAt(nameStart + declaration[1]!.length) }, newText: expected }
        : { range: { start: document.positionAt(declaration.index), end: document.positionAt(declaration.index + declaration[0].length) }, newText: '' };
    } else if (expected) {
      const opening = /^<\?php(?:\s+declare\s*\([^;]+;)?/.exec(source);
      if (opening) { const position = document.positionAt(opening[0].length); edit = { range: { start: position, end: position }, newText: `\n\nnamespace ${expected};` }; }
    }
    if (edit) actions.push({ title: codeActionTitle(clientDiagnosticLanguage, 'changeNamespace', expected || (clientDiagnosticLanguage === 'zh' ? '（全局）' : '(global)')),
      kind: CodeActionKind.QuickFix, diagnostics: [diagnostic], isPreferred: true, edit: { changes: { [document.uri]: [edit] } } });
  }
  const filenameDiagnostic = context.diagnostics.find((item) => item.code === 'php.type.filename');
  const expectedUri = (filenameDiagnostic?.data as { expectedUri?: unknown } | undefined)?.expectedUri;
  if (filenameDiagnostic && typeof expectedUri === 'string' && expectedUri !== document.uri) actions.push({
    title: codeActionTitle(clientDiagnosticLanguage, 'renameFile', basename(pathForUri(expectedUri) ?? expectedUri)),
    kind: CodeActionKind.QuickFix, diagnostics: [filenameDiagnostic], isPreferred: true,
    edit: { documentChanges: [{ kind: 'rename', oldUri: document.uri, newUri: expectedUri, options: { overwrite: false } }] },
  });
  for (const unused of context.diagnostics.filter((item) => item.code === 'php.import.unused')) {
    const data = unused.data as { statementStart?: unknown; statementEnd?: unknown } | undefined;
    if (typeof data?.statementStart !== 'number' || typeof data.statementEnd !== 'number') continue;
    let end = data.statementEnd;
    const newline = /^\r?\n/.exec(source.slice(end)); if (newline) end += newline[0].length;
    const plan = createEditPlan('Remove unused import', [{ uri: document.uri, version: document.version, length: source.length }], [
      { uri: document.uri, start: data.statementStart, end, newText: '' },
    ]);
    actions.push({ title: codeActionTitle(clientDiagnosticLanguage, 'removeUnusedImport'), kind: CodeActionKind.QuickFix, diagnostics: [unused], isPreferred: true,
      edit: { changes: { [document.uri]: plan.textEdits.map((edit) => ({ range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) }, newText: edit.newText })) } } });
  }
  if (SUPPORTED_PHP_VERSIONS.indexOf(targetPhpVersion) >= SUPPORTED_PHP_VERSIONS.indexOf('8.0')) {
    for (const nullable of context.diagnostics.filter((item) => item.code === 'php.member.possibly-null')) {
      const data = nullable.data as { operatorStart?: unknown; operatorEnd?: unknown } | undefined;
      if (typeof data?.operatorStart !== 'number' || typeof data.operatorEnd !== 'number' || source.slice(data.operatorStart, data.operatorEnd) !== '->') continue;
      const plan = createEditPlan('Use null-safe member access', [{ uri: document.uri, version: document.version, length: source.length }], [
        { uri: document.uri, start: data.operatorStart, end: data.operatorEnd, newText: '?->' },
      ]);
      actions.push({ title: codeActionTitle(clientDiagnosticLanguage, 'nullSafeAccess'), kind: CodeActionKind.QuickFix, diagnostics: [nullable], isPreferred: true,
        edit: { changes: { [document.uri]: plan.textEdits.map((edit) => ({ range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) }, newText: edit.newText })) } } });
    }
  }
  for (const nullable of context.diagnostics.filter((item) => item.code === 'php.parameter.implicitly-nullable')) {
    const data = nullable.data as { typeStart?: unknown; typeEnd?: unknown; newType?: unknown } | undefined;
    if (typeof data?.typeStart !== 'number' || typeof data.typeEnd !== 'number' || typeof data.newType !== 'string'
      || source.slice(data.typeStart, data.typeEnd).length === 0) continue;
    const plan = createEditPlan('Declare parameter nullability', [{ uri: document.uri, version: document.version, length: source.length }], [
      { uri: document.uri, start: data.typeStart, end: data.typeEnd, newText: data.newType },
    ]);
    actions.push({ title: codeActionTitle(clientDiagnosticLanguage, 'explicitNullability'), kind: CodeActionKind.QuickFix,
      diagnostics: [nullable], isPreferred: true,
      edit: { changes: { [document.uri]: plan.textEdits.map((edit) => ({ range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) }, newText: edit.newText })) } } });
  }
  for (const dynamic of context.diagnostics.filter((item) => item.code === 'php.property.dynamic-deprecated')) {
    const declaration = localWorkspace.dynamicPropertyDeclaration(document.uri, document.offsetAt(dynamic.range.start));
    if (!declaration) continue;
    const declarationPath = pathForUri(declaration.uri);
    if (!declarationPath || declarationPath.split(sep).some((part) => part.toLowerCase() === 'vendor')) continue;
    const openTarget = documents.get(declaration.uri); const targetSource = openTarget?.getText() ?? localWorkspace.source(declaration.uri);
    if (targetSource === undefined) continue;
    const targetDocument = openTarget ?? TextDocument.create(declaration.uri, 'php', 0, targetSource);
    const lineStart = targetSource.lastIndexOf('\n', Math.max(0, declaration.insertOffset - 1)) + 1;
    const beforeClosing = targetSource.slice(lineStart, declaration.insertOffset);
    const classIndent = /^\s*/.exec(beforeClosing)?.[0] ?? '';
    const eol = targetSource.includes('\r\n') ? '\r\n' : '\n';
    const newText = /^\s*$/.test(beforeClosing)
      ? `    public ${declaration.type} $${declaration.name};${eol}${classIndent}`
      : `${eol}${classIndent}    public ${declaration.type} $${declaration.name};${eol}${classIndent}`;
    const plan = createEditPlan(`Declare ${declaration.ownerFqcn}::$${declaration.name}`,
      [{ uri: declaration.uri, version: openTarget?.version ?? null, length: targetSource.length }],
      [{ uri: declaration.uri, start: declaration.insertOffset, end: declaration.insertOffset, newText }]);
    actions.push({ title: codeActionTitle(clientDiagnosticLanguage, 'declareProperty', declaration.name, declaration.ownerFqcn), kind: CodeActionKind.QuickFix,
      diagnostics: [dynamic], isPreferred: true, edit: { changes: { [declaration.uri]: plan.textEdits.map((edit) => ({
        range: { start: targetDocument.positionAt(edit.start), end: targetDocument.positionAt(edit.end) }, newText: edit.newText,
      })) } } });
  }
  const wantsExtract = !context.only || context.only.some((kind) => CodeActionKind.RefactorExtract.startsWith(kind));
  if (wantsExtract) {
    const extraction = localWorkspace.extractVariable(document.uri, document.offsetAt(range.start), document.offsetAt(range.end));
    if (extraction) {
      const eol = source.includes('\r\n') ? '\r\n' : '\n';
      const plan = createEditPlan(`Extract $${extraction.variable}`, [{ uri: document.uri, version: document.version, length: source.length }], [
        { uri: document.uri, start: extraction.statementStart, end: extraction.statementStart, newText: `${extraction.indent}$${extraction.variable} = ${extraction.expression};${eol}` },
        { uri: document.uri, start: extraction.expressionStart, end: extraction.expressionEnd, newText: `$${extraction.variable}` },
      ]);
      actions.push({ title: codeActionTitle(clientDiagnosticLanguage, 'extractVariable', extraction.variable), kind: CodeActionKind.RefactorExtract,
        edit: { changes: { [document.uri]: plan.textEdits.map((edit) => ({ range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) }, newText: edit.newText })) } } });
    }
    const method = localWorkspace.extractMethod(document.uri, document.offsetAt(range.start), document.offsetAt(range.end));
    if (method) {
      const plan = createEditPlan(`Extract method ${method.methodName}`, [{ uri: document.uri, version: document.version, length: source.length }], [
        { uri: document.uri, start: method.selectionStart, end: method.selectionEnd, newText: method.callText },
        { uri: document.uri, start: method.insertOffset, end: method.insertOffset, newText: method.methodText },
      ]);
      actions.push({ title: codeActionTitle(clientDiagnosticLanguage, 'extractMethod', method.methodName), kind: CodeActionKind.RefactorExtract,
        edit: { changes: { [document.uri]: plan.textEdits.map((edit) => ({ range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) }, newText: edit.newText })) } } });
    }
    const extractedInterface = await checkedInterfaceExtraction(localWorkspace, document, range.start, targetPhpVersion, () => token.isCancellationRequested);
    const interfaceRoot = extractedInterface && rootForUri(document.uri);
    if (extractedInterface && interfaceRoot) {
      const mappings = projectMappingsByRoot.get(interfaceRoot) ?? [];
      const sourcePath = pathForUri(document.uri);
      const sourceCandidates = new Set(resolvePsr4Class(extractedInterface.classFqcn, mappings).map((path) => resolve(path)));
      const targetCandidates = [...new Set(resolvePsr4Class(extractedInterface.interfaceFqcn, mappings).map((path) => resolve(path)))];
      if (sourcePath && sourceCandidates.has(resolve(sourcePath)) && targetCandidates.length === 1) {
        const targetPath = targetCandidates[0]!;
        let targetMissing = false;
        try { await stat(targetPath); } catch (error) { targetMissing = (error as NodeJS.ErrnoException).code === 'ENOENT'; }
        const parent = targetMissing ? await stat(dirname(targetPath)).catch(() => undefined) : undefined;
        if (targetMissing && parent?.isDirectory() && !token.isCancellationRequested) {
          const targetUri = indexedUriForPath(interfaceRoot, targetPath);
          const plan = createEditPlan(`Extract interface ${extractedInterface.interfaceName}`,
            [{ uri: document.uri, version: document.version, length: source.length }, { uri: targetUri, version: null, length: 0 }],
            [{ uri: document.uri, start: extractedInterface.insertOffset, end: extractedInterface.insertOffset, newText: extractedInterface.insertText },
              { uri: targetUri, start: 0, end: 0, newText: extractedInterface.interfaceSource }],
            [{ kind: 'create', uri: targetUri }]);
          actions.push({ title: codeActionTitle(clientDiagnosticLanguage, 'extractInterface', extractedInterface.interfaceName), kind: CodeActionKind.RefactorExtract,
            data: { phpCompanion: { interfaceExtraction: { position: range.start, planHash: interfaceExtractionHash(extractedInterface, targetUri) } } },
            edit: { documentChanges: [
              { kind: 'create', uri: targetUri, options: { overwrite: false, ignoreIfExists: false } },
              { textDocument: { uri: targetUri, version: null }, edits: plan.textEdits.filter((edit) => edit.uri === targetUri).map((edit) => ({ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: edit.newText })) },
              { textDocument: { uri: document.uri, version: document.version }, edits: plan.textEdits.filter((edit) => edit.uri === document.uri).map((edit) => ({ range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) }, newText: edit.newText })) },
            ] } });
        }
      }
    }
  }
  const wantsInline = !context.only || context.only.some((kind) => CodeActionKind.RefactorInline.startsWith(kind));
  if (wantsInline) {
    const inline = localWorkspace.inlineVariable(document.uri, document.offsetAt(range.start));
    if (inline) {
      const plan = createEditPlan(`Inline $${inline.variable}`, [{ uri: document.uri, version: document.version, length: source.length }], [
        { uri: document.uri, start: inline.declarationStart, end: inline.declarationEnd, newText: '' },
        { uri: document.uri, start: inline.useStart, end: inline.useEnd, newText: inline.expression },
      ]);
      actions.push({ title: codeActionTitle(clientDiagnosticLanguage, 'inlineVariable', inline.variable), kind: CodeActionKind.RefactorInline,
        edit: { changes: { [document.uri]: plan.textEdits.map((edit) => ({ range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) }, newText: edit.newText })) } } });
    }
  }
  const wantsRewrite = !context.only || context.only.some((kind) => CodeActionKind.RefactorRewrite.startsWith(kind));
  if (!context.only || context.only.includes(CodeActionKind.SourceOrganizeImports)) {
    const organization = localWorkspace.organizeImports(document.uri, importSort);
    if (organization) {
      const plan = createEditPlan('Organize imports', [{ uri: document.uri, version: document.version, length: source.length }], organization);
      actions.push({ title: codeActionTitle(clientDiagnosticLanguage, 'organizeImports'), kind: CodeActionKind.SourceOrganizeImports,
        edit: { changes: { [document.uri]: plan.textEdits.map((edit) => ({ range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) }, newText: edit.newText })) } } });
    }
  }
  const constructor = wantsRewrite ? localWorkspace.constructorGeneration(document.uri, document.offsetAt(range.start)) : undefined;
  if (constructor) {
    const lineStart = source.lastIndexOf('\n', Math.max(0, constructor.insertOffset - 1)) + 1;
    const classIndent = /^\s*/.exec(source.slice(lineStart, constructor.insertOffset))?.[0] ?? '';
    const indent = `${classIndent}    `;
    const parameters = constructor.properties.map((property) => `${property.type} $${property.name}`).join(', ');
    const assignments = constructor.properties.map((property) => `${indent}    $this->${property.name} = $${property.name};`).join('\n');
    const method = `${indent}public function __construct(${parameters})\n${indent}{\n${assignments}\n${indent}}`;
    const plan = createEditPlan(`Generate constructor in ${constructor.classFqcn}`, [{ uri: document.uri, version: document.version, length: source.length }], [
      { uri: document.uri, start: constructor.insertOffset, end: constructor.insertOffset, newText: `\n\n${method}\n${classIndent}` },
    ]);
    actions.push({ title: codeActionTitle(clientDiagnosticLanguage,
      constructor.properties.length === 1 ? 'generateConstructorProperty' : 'generateConstructorProperties', String(constructor.properties.length)), kind: CodeActionKind.RefactorRewrite,
      edit: { changes: { [document.uri]: plan.textEdits.map((edit) => ({ range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) }, newText: edit.newText })) } } });
  }
  const appendWorkspaceActions = (): void => {
    if (!currentQueryDocument(document, token, queryVersion)) return;
    const workspace = localWorkspace;
    if (wantsRewrite) {
      const removal = workspace.removeUnusedPrivateParameter(document.uri, document.offsetAt(range.start));
      if (removal) {
        const uris = [...new Set(removal.edits.map((edit) => edit.uri))];
        const snapshots = uris.flatMap((uri) => {
          const targetSource = documents.get(uri)?.getText() ?? workspace.source(uri); if (targetSource === undefined) return [];
          return [{ uri, version: documents.get(uri)?.version ?? null, length: targetSource.length }];
        });
        if (snapshots.length === uris.length) {
          const plan = createEditPlan(`Remove unused parameter $${removal.parameter}`, snapshots, removal.edits.map((edit) => ({ ...edit, newText: '' })));
          const changes: NonNullable<CodeAction['edit']>['changes'] = {};
          for (const edit of plan.textEdits) {
            const targetSource = documents.get(edit.uri)?.getText() ?? workspace.source(edit.uri); if (targetSource === undefined) continue;
            const targetDocument = documents.get(edit.uri) ?? TextDocument.create(edit.uri, 'php', 0, targetSource);
            (changes![edit.uri] ??= []).push({ range: { start: targetDocument.positionAt(edit.start), end: targetDocument.positionAt(edit.end) }, newText: edit.newText });
          }
          actions.push({ title: codeActionTitle(clientDiagnosticLanguage, 'removeUnusedParameter', removal.parameter), kind: CodeActionKind.RefactorRewrite,
            edit: { changes }, command: { title: 'Refactor source snapshots', command: 'phpCompanion.refactorSnapshots',
              arguments: [Object.fromEntries(uris.map((uri) => {
                const text = documents.get(uri)?.getText() ?? workspace.source(uri)!;
                return [uri, createHash('sha256').update(text).digest('hex')];
              }))] } });
        }
      }
    }
    const hierarchySnapshots = new Map<string, NonNullable<CodeAction['command']> | undefined>();
    const generationChecks = new Map<string, { classFqcn: string; sourcesHash: string }>();
    const generationSnapshots = (fqcn: string): NonNullable<CodeAction['command']> | undefined => {
      if (hierarchySnapshots.has(fqcn)) return hierarchySnapshots.get(fqcn);
      const snapshots = generationHierarchySnapshots(workspace, fqcn); if (!snapshots) return undefined;
      generationChecks.set(fqcn, { classFqcn: fqcn, sourcesHash: generationHierarchyHash(fqcn, snapshots) });
      const command = { title: 'Refactor source snapshots', command: 'phpCompanion.refactorSnapshots',
        arguments: [snapshots] };
      hierarchySnapshots.set(fqcn, command); return command;
    };
    const missing = workspace.missingInterfaceImplementation(document.uri, document.offsetAt(range.start));
    if (missing) {
      const lineStart = source.lastIndexOf('\n', Math.max(0, missing.insertOffset - 1)) + 1;
      const classIndent = /^\s*/.exec(source.slice(lineStart, missing.insertOffset))?.[0] ?? '';
      const indent = `${classIndent}    `;
      const methods = missing.methods.map((method) => {
        const signature = method.declarationText.replace(/\babstract\s+/i, '').replace(/;\s*$/, '');
        return `${indent}${signature}\n${indent}{\n${indent}    throw new \\LogicException('Not implemented.');\n${indent}}`;
      }).join('\n\n');
      const plan = createEditPlan(`Implement interface methods in ${missing.classFqcn}`, [{ uri: document.uri, version: document.version, length: source.length }], [
        { uri: document.uri, start: missing.insertOffset, end: missing.insertOffset, newText: `\n\n${methods}\n${classIndent}` },
      ]);
      if (generationSnapshots(missing.classFqcn)) actions.push({ title: codeActionTitle(clientDiagnosticLanguage,
        missing.methods.length === 1 ? 'implementInterfaceMethod' : 'implementInterfaceMethods', String(missing.methods.length)), kind: CodeActionKind.RefactorRewrite,
        command: generationSnapshots(missing.classFqcn),
        data: { phpCompanion: { generation: generationChecks.get(missing.classFqcn) } },
        edit: { changes: { [document.uri]: plan.textEdits.map((edit) => ({ range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) }, newText: edit.newText })) } } });
    }
    const abstractMissing = workspace.missingAbstractImplementation(document.uri, document.offsetAt(range.start));
    if (abstractMissing) {
      const covered = new Set(missing?.methods.map((method) => method.name.toLowerCase()) ?? []);
      const required = abstractMissing.methods.filter((method) => !covered.has(method.name.toLowerCase()));
      if (required.length) {
        const lineStart = source.lastIndexOf('\n', Math.max(0, abstractMissing.insertOffset - 1)) + 1;
        const classIndent = /^\s*/.exec(source.slice(lineStart, abstractMissing.insertOffset))?.[0] ?? '';
        const indent = `${classIndent}    `;
        const methods = required.map((method) => {
          const signature = method.declarationText.replace(/\babstract\s+/i, '').replace(/;\s*$/, '');
          return `${indent}${signature}\n${indent}{\n${indent}    throw new \\LogicException('Not implemented.');\n${indent}}`;
        }).join('\n\n');
        const plan = createEditPlan(`Implement abstract methods in ${abstractMissing.classFqcn}`, [{ uri: document.uri, version: document.version, length: source.length }], [
          { uri: document.uri, start: abstractMissing.insertOffset, end: abstractMissing.insertOffset, newText: `\n\n${methods}\n${classIndent}` },
        ]);
        if (generationSnapshots(abstractMissing.classFqcn)) actions.push({ title: codeActionTitle(clientDiagnosticLanguage,
          required.length === 1 ? 'implementAbstractMethod' : 'implementAbstractMethods', String(required.length)), kind: CodeActionKind.RefactorRewrite,
          command: generationSnapshots(abstractMissing.classFqcn),
          data: { phpCompanion: { generation: generationChecks.get(abstractMissing.classFqcn) } },
        edit: { changes: { [document.uri]: plan.textEdits.map((edit) => ({ range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) }, newText: edit.newText })) } } });
      }
    }
    const accessor = workspace.accessorGeneration(document.uri, document.offsetAt(range.start));
    if (accessor) {
      const lineStart = source.lastIndexOf('\n', Math.max(0, accessor.insertOffset - 1)) + 1;
      const classIndent = /^\s*/.exec(source.slice(lineStart, accessor.insertOffset))?.[0] ?? '';
      const indent = `${classIndent}    `;
      const methods = accessor.accessors.flatMap((item) => [
        item.getter ? `${indent}public function ${item.getter}(): ${item.type}\n${indent}{\n${indent}    return $this->${item.property};\n${indent}}` : undefined,
        item.setter ? `${indent}public function ${item.setter}(${item.type} $${item.property}): void\n${indent}{\n${indent}    $this->${item.property} = $${item.property};\n${indent}}` : undefined,
      ].filter((method): method is string => Boolean(method))).join('\n\n');
      const plan = createEditPlan(`Generate accessors in ${accessor.classFqcn}`, [{ uri: document.uri, version: document.version, length: source.length }], [
        { uri: document.uri, start: accessor.insertOffset, end: accessor.insertOffset, newText: `\n\n${methods}\n${classIndent}` },
      ]);
      if (generationSnapshots(accessor.classFqcn)) actions.push({ title: codeActionTitle(clientDiagnosticLanguage,
        accessor.accessors.length === 1 ? 'generateAccessor' : 'generateAccessors', String(accessor.accessors.length)), kind: CodeActionKind.RefactorRewrite,
        command: generationSnapshots(accessor.classFqcn),
        data: { phpCompanion: { generation: generationChecks.get(accessor.classFqcn) } },
        edit: { changes: { [document.uri]: plan.textEdits.map((edit) => ({ range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) }, newText: edit.newText })) } } });
    }
    const overrides = workspace.overrideGeneration(document.uri, document.offsetAt(range.start));
    if (overrides) {
      const lineStart = source.lastIndexOf('\n', Math.max(0, overrides.insertOffset - 1)) + 1;
      const classIndent = /^\s*/.exec(source.slice(lineStart, overrides.insertOffset))?.[0] ?? '';
      const indent = `${classIndent}    `;
      for (const method of overrides.methods) {
        const argumentsText = method.parameters.map((parameter) => `${parameter.variadic ? '...' : ''}$${parameter.name}`).join(', ');
        const invocation = `parent::${method.name}(${argumentsText});`;
        const statement = method.returnType?.replace(/^\?/, '').toLowerCase() === 'void' || method.returnType?.toLowerCase() === 'never' ? invocation : `return ${invocation}`;
        const generated = `${indent}${method.declarationText}\n${indent}{\n${indent}    ${statement}\n${indent}}`;
        const plan = createEditPlan(`Override ${method.fqcn} in ${overrides.classFqcn}`, [{ uri: document.uri, version: document.version, length: source.length }], [
          { uri: document.uri, start: overrides.insertOffset, end: overrides.insertOffset, newText: `\n\n${generated}\n${classIndent}` },
        ]);
        if (generationSnapshots(overrides.classFqcn)) actions.push({ title: codeActionTitle(clientDiagnosticLanguage, 'overrideMethod', method.fqcn), kind: CodeActionKind.RefactorRewrite,
          command: generationSnapshots(overrides.classFqcn),
          data: { phpCompanion: { generation: generationChecks.get(overrides.classFqcn) } },
        edit: { changes: { [document.uri]: plan.textEdits.map((edit) => ({ range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) }, newText: edit.newText })) } } });
      }
    }
  };
  const root = rootForUri(document.uri);
  if (wantsRewrite) {
    if (!root) appendWorkspaceActions();
    else if (await ensureProjectCompleteRoot(root, () => token.isCancellationRequested))
      await refreshRefactorDiskSources(localWorkspace, root, () => token.isCancellationRequested, 'generationDiskRefresh', undefined, appendWorkspaceActions);
  }
  if (context.only?.includes(CodeActionKind.SourceOrganizeImports) && testPauseNextQueries.has('organizeImports')) await pauseTestQuery('organizeImports');
  if (context.only?.some((kind) => CodeActionKind.RefactorExtract.startsWith(kind)) && testPauseNextQueries.has('refactorExtract')) await pauseTestQuery('refactorExtract');
  if (phpVersionForUri(document.uri) !== targetPhpVersion) return [];
  for (const action of actions) {
    if (action.edit && action.kind?.startsWith(CodeActionKind.Refactor))
      action.data = { phpCompanion: { ...(action.data as { phpCompanion?: Record<string, unknown> } | undefined)?.phpCompanion,
        phpVersion: targetPhpVersion } };
  }
  return currentQueryDocument(document, token, queryVersion) ? actions : [];
});

connection.onShutdown(async () => {
  shuttingDown = true;
  const pendingContainers = [...containerProviderTasks.values()].map((task) => task.promise);
  for (const task of containerProviderTasks.values()) { task.waiters.clear(); task.abortController.abort(); }
  containerProviderTasks.clear();
  for (const abortController of pendingSemanticProviderRuns.keys()) abortController.abort();
  await Promise.allSettled([...pendingContainers, ...pendingSemanticProviderRuns.values()]);
  builtinSnapshotService.dispose();
  for (const publication of pendingOpenSourcePublications.values()) publication.finish();
  await Promise.allSettled(builtinRefreshesByRoot.values());
  builtinRefreshesByRoot.clear();
  disposeSourceStatWorkers();
  indexingGeneration += 1;
  activeIndexing = undefined;
  for (const pending of relatedDiagnosticRefreshes.values()) clearTimeout(pending.timer);
  relatedDiagnosticRefreshes.clear();
  lastPublishedDiagnostics.clear();
  for (const timer of callableFactCommitTimers.values()) clearTimeout(timer);
  callableFactCommitTimers.clear();
  for (const [root] of callableFactCachesByRoot) {
    const workspace = await semanticWorkspaces.get(`root:${root}`);
    if (workspace) await persistCallableFacts(root, workspace).catch(() => connection.console.warn(outputMessage(clientDiagnosticLanguage, 'callableCacheWriteFailed')));
  }
  await Promise.allSettled(callableFactCommitChains.values());
  callableFactCachesByRoot.clear(); callableFactCommitChains.clear();
  for (const workspace of await Promise.all([...semanticWorkspaces.values()])) workspace.dispose();
  (await parserPromise)?.dispose();
  parserPromise = undefined;
  semanticWorkspaces.clear();
  phpStormMetadataLoads.clear();
  pendingDocumentClosesByRoot.clear();
  retainedClosedDocumentsByRoot.clear();
  externalSymfonyEventsByRoot.clear();
  semanticProviderRevisionsByRoot.clear();
  genericSemanticProviderRevisionsByRoot.clear();
  controllerContextProviderRevisionsByRoot.clear();
  completeRoots.clear();
  projectCompleteRoots.clear();
  for (const waiters of projectCompleteWaiters.values()) for (const resolveReady of waiters) resolveReady();
  projectCompleteWaiters.clear();
  projectIndexedUrisByRoot.clear();
  symfonyAutowireReferenceQueries.clear();
  controllerContextScanEpochs.clear();
  for (const task of controllerContextScanTasks.values()) task.waiters.clear();
  controllerContextScanTasks.clear();
  workspaceFolderRoots = [];
  workspaceFolderLocations = [];
  composerRootChecks.clear();
  detachedComposerSources.clear();
  detachedComposerChecks.clear();
});

documents.listen(connection);
connection.listen();
