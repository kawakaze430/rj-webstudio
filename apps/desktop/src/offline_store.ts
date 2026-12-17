import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
  scryptSync,
} from "node:crypto";
import { performance } from "node:perf_hooks";

export const R08_CIPHER_ALGORITHM = "aes-256-gcm" as const;

export interface EncryptedPageEnvelope {
  readonly algorithm: typeof R08_CIPHER_ALGORITHM;
  readonly keyId: string;
  readonly ivHex: string;
  readonly authTagHex: string;
  readonly ciphertextHex: string;
  readonly aadHash: string;
}

export interface LocalCipherEngine {
  readonly keyId: string;
  readonly encryptJson: (
    value: unknown,
    aadContext: string
  ) => EncryptedPageEnvelope;
  readonly decryptJson: <T>(
    envelope: EncryptedPageEnvelope,
    aadContext: string
  ) => T;
}

export type WalOperationType = "PUT" | "DELETE" | "CHECKPOINT";

export interface WalFrame {
  readonly lsn: number;
  readonly txId: string;
  readonly op: WalOperationType;
  readonly tenantId: string;
  readonly collection: string;
  readonly recordId: string;
  readonly encryptedPayload: EncryptedPageEnvelope | null;
  readonly checksumHex: string;
  readonly committed: boolean;
  readonly timestamp: string;
}

export interface WalRecoveryReport {
  readonly replayedFrames: number;
  readonly discardedUncommittedFrames: number;
  readonly discardedCorruptFrames: number;
  readonly recoveredRecords: number;
  readonly lastCommittedLsn: number;
  readonly zeroDataLossVerified: boolean;
}

export interface OfflineRecordEnvelope<T = Record<string, unknown>> {
  readonly tenantId: string;
  readonly collection: string;
  readonly recordId: string;
  readonly version: number;
  readonly data: T;
  readonly updatedAt: string;
  readonly lsn: number;
}

export interface OfflineOutboxOp {
  readonly opId: string;
  readonly tenantId: string;
  readonly collection: string;
  readonly recordId: string;
  readonly opType: "UPSERT" | "DELETE";
  readonly baseSeq: number;
  readonly clientSeq: number;
  readonly payload: Record<string, unknown> | null;
  readonly timestamp: string;
}

export interface LocalGitCommit {
  readonly sha: string;
  readonly message: string;
  readonly author: string;
  readonly files: readonly string[];
  readonly committedAt: string;
}

export interface LocalGitRepoState {
  readonly repoPath: string;
  readonly branch: string;
  readonly headCommitSha: string | null;
  readonly stagedFiles: readonly string[];
  readonly dirtyFiles: readonly string[];
  readonly aheadCount: number;
  readonly behindCount: number;
  readonly lastSyncAt: string | null;
  readonly commits: readonly LocalGitCommit[];
}

export interface LocalGitRepoStateManager {
  readonly getState: () => LocalGitRepoState;
  readonly markDirty: (filePath: string) => LocalGitRepoState;
  readonly stageFile: (filePath: string) => LocalGitRepoState;
  readonly commitLocal: (message: string, author: string) => LocalGitCommit;
  readonly markSynced: (remoteCommitSha: string) => LocalGitRepoState;
}

export type CachedAssetKind = "font" | "image" | "svg" | "stylesheet";

export interface CachedAssetEntry {
  readonly assetId: string;
  readonly kind: CachedAssetKind;
  readonly mimeType: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly content: Buffer;
  readonly cachedAt: string;
  readonly lastAccessedAt: string;
}

export interface OfflineAssetCacheStats {
  readonly totalEntries: number;
  readonly totalBytes: number;
  readonly fontCount: number;
  readonly assetCount: number;
}

export interface OfflineAssetCache {
  readonly putAsset: (input: {
    readonly assetId: string;
    readonly kind: CachedAssetKind;
    readonly mimeType: string;
    readonly content: Buffer;
  }) => CachedAssetEntry;
  readonly getAsset: (assetId: string) => CachedAssetEntry | null;
  readonly verifyIntegrity: (assetId: string) => boolean;
  readonly evictLru: (maxBytes: number) => number;
  readonly getStats: () => OfflineAssetCacheStats;
}

export interface LocalPreviewServerDescriptor {
  readonly serverId: string;
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly protocol: "http" | "https";
  readonly baseUrl: string;
  readonly hotReloadSocketUrl: string;
  readonly projectId: string;
  readonly liveReloadEnabled: boolean;
  readonly status: "stopped" | "running";
  readonly startedAt: string | null;
}

export interface LocalPreviewServerManager {
  readonly startPreview: (input: {
    readonly projectId: string;
    readonly port?: number;
    readonly protocol?: "http" | "https";
    readonly liveReloadEnabled?: boolean;
  }) => LocalPreviewServerDescriptor;
  readonly stopPreview: () => LocalPreviewServerDescriptor | null;
  readonly getDescriptor: () => LocalPreviewServerDescriptor | null;
}

export interface NormalizedDesignToken {
  readonly path: string;
  readonly type: string;
  readonly value: string | number | boolean | Record<string, unknown>;
  readonly description: string;
  readonly source: "dtcg" | "figma";
  readonly cssVariableName: string;
}

export type TokenImportInput =
  | {
      readonly format: "dtcg";
      readonly document: Record<string, unknown>;
    }
  | {
      readonly format: "figma";
      readonly document: {
        readonly collections?: ReadonlyArray<{
          readonly name: string;
          readonly defaultModeId?: string;
          readonly variables: ReadonlyArray<{
            readonly name: string;
            readonly resolvedType: string;
            readonly description?: string;
            readonly valuesByMode: Record<string, unknown>;
          }>;
        }>;
      };
    };

export interface TokenImportResult {
  readonly format: "dtcg" | "figma";
  readonly tenantId: string;
  readonly importedCount: number;
  readonly skippedCount: number;
  readonly tokens: readonly NormalizedDesignToken[];
  readonly cssVariables: Readonly<Record<string, string>>;
  readonly durationMs: number;
}

export interface EncryptedOfflineStoreConfig {
  readonly passphrase?: string;
  readonly saltHex?: string;
  readonly keyId?: string;
  readonly gitRepoPath?: string;
  readonly gitBranch?: string;
}

export interface EncryptedOfflineStore {
  readonly cipher: LocalCipherEngine;
  readonly git: LocalGitRepoStateManager;
  readonly assetCache: OfflineAssetCache;
  readonly previewServer: LocalPreviewServerManager;
  readonly putRecord: <T extends Record<string, unknown>>(
    tenantId: string,
    collection: string,
    recordId: string,
    data: T
  ) => OfflineRecordEnvelope<T>;
  readonly getRecord: <T extends Record<string, unknown>>(
    tenantId: string,
    collection: string,
    recordId: string
  ) => OfflineRecordEnvelope<T> | null;
  readonly deleteRecord: (
    tenantId: string,
    collection: string,
    recordId: string
  ) => boolean;
  readonly listRecords: <T extends Record<string, unknown>>(
    tenantId: string,
    collection: string
  ) => readonly OfflineRecordEnvelope<T>[];
  readonly getEncryptedPageRaw: (
    tenantId: string,
    collection: string,
    recordId: string
  ) => EncryptedPageEnvelope | null;
  readonly stageUncommittedWriteForTest: (
    tenantId: string,
    collection: string,
    recordId: string,
    data: Record<string, unknown>
  ) => WalFrame;
  readonly checkpoint: () => {
    readonly checkpointLsn: number;
    readonly flushedPages: number;
  };
  readonly simulateAbruptPowerOff: () => void;
  readonly recoverFromWal: () => WalRecoveryReport;
  readonly listWalFrames: () => readonly WalFrame[];
  readonly listOutboxOps: (tenantId: string) => readonly OfflineOutboxOp[];
  readonly clearOutboxThroughSeq: (tenantId: string, ackSeq: number) => number;
}

export const createLocalCipherEngine = (
  passphrase: string,
  saltHex: string,
  keyId = "r08-local-sqlcipher-v1"
): LocalCipherEngine => {
  const derivedKey = scryptSync(passphrase, Buffer.from(saltHex, "hex"), 32);

  const encryptJson = (
    value: unknown,
    aadContext: string
  ): EncryptedPageEnvelope => {
    const iv = randomBytes(12);
    const aad = Buffer.from(aadContext, "utf8");
    const cipher = createCipheriv(R08_CIPHER_ALGORITHM, derivedKey, iv);
    cipher.setAAD(aad);
    const serialized = JSON.stringify(value);
    const encrypted = Buffer.concat([
      cipher.update(serialized, "utf8"),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    const aadHash = createHash("sha256").update(aad).digest("hex");

    return {
      algorithm: R08_CIPHER_ALGORITHM,
      keyId,
      ivHex: iv.toString("hex"),
      authTagHex: authTag.toString("hex"),
      ciphertextHex: encrypted.toString("hex"),
      aadHash,
    };
  };

  const decryptJson = <T>(
    envelope: EncryptedPageEnvelope,
    aadContext: string
  ): T => {
    const aad = Buffer.from(aadContext, "utf8");
    const expectedAadHash = createHash("sha256").update(aad).digest("hex");
    if (envelope.aadHash !== expectedAadHash) {
      throw new Error("R08_AAD_MISMATCH: Encrypted page context mismatch");
    }
    const decipher = createDecipheriv(
      R08_CIPHER_ALGORITHM,
      derivedKey,
      Buffer.from(envelope.ivHex, "hex")
    );
    decipher.setAAD(aad);
    decipher.setAuthTag(Buffer.from(envelope.authTagHex, "hex"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertextHex, "hex")),
      decipher.final(),
    ]);
    return JSON.parse(plaintext.toString("utf8")) as T;
  };

  return {
    keyId,
    encryptJson,
    decryptJson,
  };
};

const computeWalChecksum = (frame: Omit<WalFrame, "checksumHex">): string => {
  const canonical = JSON.stringify({
    lsn: frame.lsn,
    txId: frame.txId,
    op: frame.op,
    tenantId: frame.tenantId,
    collection: frame.collection,
    recordId: frame.recordId,
    encryptedPayload: frame.encryptedPayload,
    committed: frame.committed,
    timestamp: frame.timestamp,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
};

export const createLocalGitRepoStateManager = (
  repoPath = "/local/webstudio-workspace",
  branch = "main"
): LocalGitRepoStateManager => {
  let headCommitSha: string | null = null;
  const dirtySet = new Set<string>();
  const stagedSet = new Set<string>();
  let aheadCount = 0;
  let behindCount = 0;
  let lastSyncAt: string | null = null;
  const commits: LocalGitCommit[] = [];

  const getState = (): LocalGitRepoState => {
    return {
      repoPath,
      branch,
      headCommitSha,
      stagedFiles: Array.from(stagedSet),
      dirtyFiles: Array.from(dirtySet),
      aheadCount,
      behindCount,
      lastSyncAt,
      commits: [...commits],
    };
  };

  const markDirty = (filePath: string): LocalGitRepoState => {
    dirtySet.add(filePath);
    return getState();
  };

  const stageFile = (filePath: string): LocalGitRepoState => {
    dirtySet.delete(filePath);
    stagedSet.add(filePath);
    return getState();
  };

  const commitLocal = (message: string, author: string): LocalGitCommit => {
    const files = Array.from(stagedSet);
    const committedAt = new Date().toISOString();
    const sha = createHash("sha256")
      .update(
        JSON.stringify({
          parent: headCommitSha,
          branch,
          message,
          author,
          files,
          committedAt,
        })
      )
      .digest("hex")
      .slice(0, 40);

    const commit: LocalGitCommit = {
      sha,
      message,
      author,
      files,
      committedAt,
    };
    commits.push(commit);
    headCommitSha = sha;
    stagedSet.clear();
    aheadCount += 1;
    return commit;
  };

  const markSynced = (remoteCommitSha: string): LocalGitRepoState => {
    headCommitSha = remoteCommitSha;
    aheadCount = 0;
    behindCount = 0;
    lastSyncAt = new Date().toISOString();
    return getState();
  };

  return {
    getState,
    markDirty,
    stageFile,
    commitLocal,
    markSynced,
  };
};

export const createOfflineAssetCache = (): OfflineAssetCache => {
  const entries = new Map<string, CachedAssetEntry>();
  let accessTick = 0;
  const accessOrder = new Map<string, number>();

  const putAsset = (input: {
    readonly assetId: string;
    readonly kind: CachedAssetKind;
    readonly mimeType: string;
    readonly content: Buffer;
  }): CachedAssetEntry => {
    const now = new Date().toISOString();
    const sha256 = createHash("sha256").update(input.content).digest("hex");
    const entry: CachedAssetEntry = {
      assetId: input.assetId,
      kind: input.kind,
      mimeType: input.mimeType,
      sha256,
      byteLength: input.content.byteLength,
      content: Buffer.from(input.content),
      cachedAt: now,
      lastAccessedAt: now,
    };
    entries.set(input.assetId, entry);
    accessTick += 1;
    accessOrder.set(input.assetId, accessTick);
    return entry;
  };

  const getAsset = (assetId: string): CachedAssetEntry | null => {
    const existing = entries.get(assetId);
    if (!existing) {
      return null;
    }
    const updated: CachedAssetEntry = {
      ...existing,
      lastAccessedAt: new Date().toISOString(),
    };
    entries.set(assetId, updated);
    accessTick += 1;
    accessOrder.set(assetId, accessTick);
    return updated;
  };

  const verifyIntegrity = (assetId: string): boolean => {
    const entry = entries.get(assetId);
    if (!entry) {
      return false;
    }
    const actual = createHash("sha256").update(entry.content).digest("hex");
    return actual === entry.sha256;
  };

  const evictLru = (maxBytes: number): number => {
    let totalBytes = 0;
    for (const entry of entries.values()) {
      totalBytes += entry.byteLength;
    }
    if (totalBytes <= maxBytes) {
      return 0;
    }
    const orderedIds = Array.from(entries.keys()).sort((a, b) => {
      return (accessOrder.get(a) ?? 0) - (accessOrder.get(b) ?? 0);
    });
    let evicted = 0;
    for (const id of orderedIds) {
      if (totalBytes <= maxBytes) {
        break;
      }
      const entry = entries.get(id);
      if (entry) {
        totalBytes -= entry.byteLength;
        entries.delete(id);
        accessOrder.delete(id);
        evicted += 1;
      }
    }
    return evicted;
  };

  const getStats = (): OfflineAssetCacheStats => {
    let totalBytes = 0;
    let fontCount = 0;
    let assetCount = 0;
    for (const entry of entries.values()) {
      totalBytes += entry.byteLength;
      if (entry.kind === "font") {
        fontCount += 1;
      } else {
        assetCount += 1;
      }
    }
    return {
      totalEntries: entries.size,
      totalBytes,
      fontCount,
      assetCount,
    };
  };

  return {
    putAsset,
    getAsset,
    verifyIntegrity,
    evictLru,
    getStats,
  };
};

export const createLocalPreviewServerManager =
  (): LocalPreviewServerManager => {
    let descriptor: LocalPreviewServerDescriptor | null = null;

    const startPreview = (input: {
      readonly projectId: string;
      readonly port?: number;
      readonly protocol?: "http" | "https";
      readonly liveReloadEnabled?: boolean;
    }): LocalPreviewServerDescriptor => {
      const port = input.port ?? 4173;
      const protocol = input.protocol ?? "http";
      const wsProtocol = protocol === "https" ? "wss" : "ws";
      const liveReloadEnabled = input.liveReloadEnabled ?? true;
      descriptor = {
        serverId: randomUUID(),
        host: "127.0.0.1",
        port,
        protocol,
        baseUrl: `${protocol}://127.0.0.1:${port}`,
        hotReloadSocketUrl: `${wsProtocol}://127.0.0.1:${port}/__webstudio_hmr`,
        projectId: input.projectId,
        liveReloadEnabled,
        status: "running",
        startedAt: new Date().toISOString(),
      };
      return descriptor;
    };

    const stopPreview = (): LocalPreviewServerDescriptor | null => {
      if (!descriptor) {
        return null;
      }
      descriptor = {
        ...descriptor,
        status: "stopped",
      };
      return descriptor;
    };

    const getDescriptor = (): LocalPreviewServerDescriptor | null => {
      return descriptor;
    };

    return {
      startPreview,
      stopPreview,
      getDescriptor,
    };
  };

export const createEncryptedOfflineStore = (
  config: EncryptedOfflineStoreConfig = {}
): EncryptedOfflineStore => {
  const passphrase = config.passphrase ?? randomBytes(32).toString("hex");
  const saltHex = config.saltHex ?? randomBytes(16).toString("hex");
  const cipher = createLocalCipherEngine(
    passphrase,
    saltHex,
    config.keyId ?? "r08-local-sqlcipher-v1"
  );
  const git = createLocalGitRepoStateManager(
    config.gitRepoPath,
    config.gitBranch
  );
  const assetCache = createOfflineAssetCache();
  const previewServer = createLocalPreviewServerManager();

  // Simulated SQLCipher persisted disk pages (flushed only on checkpoint)
  const diskEncryptedPages = new Map<string, EncryptedPageEnvelope>();
  // Active in-memory B-tree encrypted page cache (wiped on abrupt power-off)
  const activeEncryptedPages = new Map<string, EncryptedPageEnvelope>();
  // Durable Write-Ahead Log (survives abrupt power-off)
  const walFrames: WalFrame[] = [];
  const outboxOps: OfflineOutboxOp[] = [];
  let currentLsn = 0;
  let clientSeqCounter = 0;

  const pageKey = (
    tenantId: string,
    collection: string,
    recordId: string
  ): string => {
    return `${tenantId}:${collection}:${recordId}`;
  };

  const appendWalFrame = (
    op: WalOperationType,
    tenantId: string,
    collection: string,
    recordId: string,
    encryptedPayload: EncryptedPageEnvelope | null,
    committed: boolean
  ): WalFrame => {
    currentLsn += 1;
    const baseFrame: Omit<WalFrame, "checksumHex"> = {
      lsn: currentLsn,
      txId: randomUUID(),
      op,
      tenantId,
      collection,
      recordId,
      encryptedPayload,
      committed,
      timestamp: new Date().toISOString(),
    };
    const frame: WalFrame = {
      ...baseFrame,
      checksumHex: computeWalChecksum(baseFrame),
    };
    walFrames.push(frame);
    return frame;
  };

  const putRecord = <T extends Record<string, unknown>>(
    tenantId: string,
    collection: string,
    recordId: string,
    data: T
  ): OfflineRecordEnvelope<T> => {
    const key = pageKey(tenantId, collection, recordId);
    const existingRaw = activeEncryptedPages.get(key);
    let nextVersion = 1;
    if (existingRaw) {
      const prev = cipher.decryptJson<OfflineRecordEnvelope<T>>(
        existingRaw,
        key
      );
      nextVersion = prev.version + 1;
    }

    const updatedAt = new Date().toISOString();
    const pendingLsn = currentLsn + 1;
    const envelope: OfflineRecordEnvelope<T> = {
      tenantId,
      collection,
      recordId,
      version: nextVersion,
      data,
      updatedAt,
      lsn: pendingLsn,
    };

    const encrypted = cipher.encryptJson(envelope, key);
    appendWalFrame("PUT", tenantId, collection, recordId, encrypted, true);
    activeEncryptedPages.set(key, encrypted);

    clientSeqCounter += 1;
    outboxOps.push({
      opId: randomUUID(),
      tenantId,
      collection,
      recordId,
      opType: "UPSERT",
      baseSeq: nextVersion - 1,
      clientSeq: clientSeqCounter,
      payload: data,
      timestamp: updatedAt,
    });

    return envelope;
  };

  const getRecord = <T extends Record<string, unknown>>(
    tenantId: string,
    collection: string,
    recordId: string
  ): OfflineRecordEnvelope<T> | null => {
    const key = pageKey(tenantId, collection, recordId);
    const encrypted = activeEncryptedPages.get(key);
    if (!encrypted) {
      return null;
    }
    return cipher.decryptJson<OfflineRecordEnvelope<T>>(encrypted, key);
  };

  const deleteRecord = (
    tenantId: string,
    collection: string,
    recordId: string
  ): boolean => {
    const key = pageKey(tenantId, collection, recordId);
    const existingRaw = activeEncryptedPages.get(key);
    if (!existingRaw) {
      return false;
    }
    const prev = cipher.decryptJson<OfflineRecordEnvelope>(existingRaw, key);
    appendWalFrame("DELETE", tenantId, collection, recordId, null, true);
    activeEncryptedPages.delete(key);

    clientSeqCounter += 1;
    outboxOps.push({
      opId: randomUUID(),
      tenantId,
      collection,
      recordId,
      opType: "DELETE",
      baseSeq: prev.version,
      clientSeq: clientSeqCounter,
      payload: null,
      timestamp: new Date().toISOString(),
    });
    return true;
  };

  const listRecords = <T extends Record<string, unknown>>(
    tenantId: string,
    collection: string
  ): readonly OfflineRecordEnvelope<T>[] => {
    const prefix = `${tenantId}:${collection}:`;
    const results: OfflineRecordEnvelope<T>[] = [];
    for (const [key, encrypted] of activeEncryptedPages.entries()) {
      if (key.startsWith(prefix)) {
        results.push(
          cipher.decryptJson<OfflineRecordEnvelope<T>>(encrypted, key)
        );
      }
    }
    return results.sort((a, b) => a.lsn - b.lsn);
  };

  const getEncryptedPageRaw = (
    tenantId: string,
    collection: string,
    recordId: string
  ): EncryptedPageEnvelope | null => {
    return (
      activeEncryptedPages.get(pageKey(tenantId, collection, recordId)) ?? null
    );
  };

  const stageUncommittedWriteForTest = (
    tenantId: string,
    collection: string,
    recordId: string,
    data: Record<string, unknown>
  ): WalFrame => {
    const key = pageKey(tenantId, collection, recordId);
    const envelope: OfflineRecordEnvelope = {
      tenantId,
      collection,
      recordId,
      version: 1,
      data,
      updatedAt: new Date().toISOString(),
      lsn: currentLsn + 1,
    };
    const encrypted = cipher.encryptJson(envelope, key);
    return appendWalFrame(
      "PUT",
      tenantId,
      collection,
      recordId,
      encrypted,
      false
    );
  };

  const checkpoint = (): {
    readonly checkpointLsn: number;
    readonly flushedPages: number;
  } => {
    diskEncryptedPages.clear();
    for (const [key, value] of activeEncryptedPages.entries()) {
      diskEncryptedPages.set(key, value);
    }
    const frame = appendWalFrame(
      "CHECKPOINT",
      "__system__",
      "__wal__",
      "checkpoint",
      null,
      true
    );
    return {
      checkpointLsn: frame.lsn,
      flushedPages: diskEncryptedPages.size,
    };
  };

  const simulateAbruptPowerOff = (): void => {
    // Emulates sudden power loss: volatile page cache is lost;
    // only checkpointed disk pages + durable WAL survive.
    activeEncryptedPages.clear();
  };

  const recoverFromWal = (): WalRecoveryReport => {
    activeEncryptedPages.clear();
    for (const [key, value] of diskEncryptedPages.entries()) {
      activeEncryptedPages.set(key, value);
    }

    let replayedFrames = 0;
    let discardedUncommittedFrames = 0;
    let discardedCorruptFrames = 0;
    let lastCommittedLsn = 0;

    const orderedFrames = [...walFrames].sort((a, b) => a.lsn - b.lsn);
    for (const frame of orderedFrames) {
      const expectedChecksum = computeWalChecksum({
        lsn: frame.lsn,
        txId: frame.txId,
        op: frame.op,
        tenantId: frame.tenantId,
        collection: frame.collection,
        recordId: frame.recordId,
        encryptedPayload: frame.encryptedPayload,
        committed: frame.committed,
        timestamp: frame.timestamp,
      });

      if (expectedChecksum !== frame.checksumHex) {
        discardedCorruptFrames += 1;
        continue;
      }

      if (!frame.committed) {
        discardedUncommittedFrames += 1;
        continue;
      }

      lastCommittedLsn = frame.lsn;
      if (frame.op === "CHECKPOINT") {
        continue;
      }

      const key = pageKey(frame.tenantId, frame.collection, frame.recordId);
      if (frame.op === "PUT" && frame.encryptedPayload) {
        // Verify decryptability during recovery
        cipher.decryptJson<OfflineRecordEnvelope>(frame.encryptedPayload, key);
        activeEncryptedPages.set(key, frame.encryptedPayload);
        replayedFrames += 1;
      } else if (frame.op === "DELETE") {
        activeEncryptedPages.delete(key);
        replayedFrames += 1;
      }
    }

    return {
      replayedFrames,
      discardedUncommittedFrames,
      discardedCorruptFrames,
      recoveredRecords: activeEncryptedPages.size,
      lastCommittedLsn,
      zeroDataLossVerified: discardedCorruptFrames === 0,
    };
  };

  const listWalFrames = (): readonly WalFrame[] => {
    return [...walFrames];
  };

  const listOutboxOps = (tenantId: string): readonly OfflineOutboxOp[] => {
    return outboxOps.filter((op) => op.tenantId === tenantId);
  };

  const clearOutboxThroughSeq = (tenantId: string, ackSeq: number): number => {
    let removed = 0;
    for (let i = outboxOps.length - 1; i >= 0; i -= 1) {
      const item = outboxOps[i];
      if (item && item.tenantId === tenantId && item.clientSeq <= ackSeq) {
        outboxOps.splice(i, 1);
        removed += 1;
      }
    }
    return removed;
  };

  return {
    cipher,
    git,
    assetCache,
    previewServer,
    putRecord,
    getRecord,
    deleteRecord,
    listRecords,
    getEncryptedPageRaw,
    stageUncommittedWriteForTest,
    checkpoint,
    simulateAbruptPowerOff,
    recoverFromWal,
    listWalFrames,
    listOutboxOps,
    clearOutboxThroughSeq,
  };
};

const toCssVariableName = (tokenPath: string): string => {
  const sanitized = tokenPath
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `--ws-${sanitized}`;
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const formatTokenValueForCss = (value: unknown): string => {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }
  if (isPlainRecord(value)) {
    const r = value["r"];
    const g = value["g"];
    const b = value["b"];
    const a = value["a"];
    if (
      typeof r === "number" &&
      typeof g === "number" &&
      typeof b === "number"
    ) {
      const red = Math.round(r <= 1 ? r * 255 : r);
      const green = Math.round(g <= 1 ? g * 255 : g);
      const blue = Math.round(b <= 1 ? b * 255 : b);
      const alpha = typeof a === "number" ? a : 1;
      return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
    }
    return JSON.stringify(value);
  }
  return "";
};

const flattenDtcgNode = (
  node: Record<string, unknown>,
  prefix: readonly string[],
  inheritedType: string,
  out: NormalizedDesignToken[]
): void => {
  const nodeType =
    typeof node["$type"] === "string" ? node["$type"] : inheritedType;

  if ("$value" in node) {
    const path = prefix.join(".");
    const rawValue = node["$value"];
    const description =
      typeof node["$description"] === "string" ? node["$description"] : "";
    if (
      typeof rawValue === "string" ||
      typeof rawValue === "number" ||
      typeof rawValue === "boolean" ||
      isPlainRecord(rawValue)
    ) {
      out.push({
        path,
        type: nodeType || "unknown",
        value: rawValue,
        description,
        source: "dtcg",
        cssVariableName: toCssVariableName(path),
      });
    }
    return;
  }

  for (const [key, child] of Object.entries(node)) {
    if (key.startsWith("$")) {
      continue;
    }
    if (isPlainRecord(child)) {
      flattenDtcgNode(child, [...prefix, key], nodeType, out);
    }
  }
};

export const importDesignTokens = (
  store: EncryptedOfflineStore,
  tenantId: string,
  input: TokenImportInput
): TokenImportResult => {
  const startMs = performance.now();
  const normalized: NormalizedDesignToken[] = [];
  let skippedCount = 0;

  if (input.format === "dtcg") {
    flattenDtcgNode(input.document, [], "unknown", normalized);
  } else {
    const collections = input.document.collections ?? [];
    for (const collection of collections) {
      for (const variable of collection.variables) {
        const modeKeys = Object.keys(variable.valuesByMode);
        const modeId = collection.defaultModeId ?? modeKeys[0];
        if (!modeId || !(modeId in variable.valuesByMode)) {
          skippedCount += 1;
          continue;
        }
        const rawValue = variable.valuesByMode[modeId];
        if (
          typeof rawValue !== "string" &&
          typeof rawValue !== "number" &&
          typeof rawValue !== "boolean" &&
          !isPlainRecord(rawValue)
        ) {
          skippedCount += 1;
          continue;
        }
        const path = `${collection.name}.${variable.name.replace(/\//g, ".")}`;
        normalized.push({
          path,
          type: variable.resolvedType.toLowerCase(),
          value: rawValue,
          description: variable.description ?? "",
          source: "figma",
          cssVariableName: toCssVariableName(path),
        });
      }
    }
  }

  const cssVariables: Record<string, string> = {};
  for (const token of normalized) {
    cssVariables[token.cssVariableName] = formatTokenValueForCss(token.value);
    store.putRecord(tenantId, "design_tokens", token.path, {
      path: token.path,
      type: token.type,
      value: token.value,
      description: token.description,
      source: token.source,
      cssVariableName: token.cssVariableName,
    });
  }

  return {
    format: input.format,
    tenantId,
    importedCount: normalized.length,
    skippedCount,
    tokens: normalized,
    cssVariables,
    durationMs: Number((performance.now() - startMs).toFixed(3)),
  };
};
