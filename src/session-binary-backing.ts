import {createSessionBinaryBacking as createKvsSessionBinaryBacking} from '@kubohiroya/turbowarp-kvs/session-binary-backing';

import type {
  BinaryBundleBackendWarning,
  BinaryBundleFileInput,
  BinaryBundleFileRegistration,
  BinaryBundleKeyInput,
  BinaryBundleOperationOptions,
  BinaryBundleResult
} from './binary-bundle-store.js';
import type {
  BinaryStorageBackendPolicy,
  OpfsBinaryObjectStoreOptions
} from './binary-object-store.js';
import {
  assetBackendWarning,
  assetCode,
  createErrorTranslator,
  DEFAULT_BUNDLE_DATABASE_NAME,
  isObject,
  kvsOpfsOptions,
  type ErrorTranslator
} from './kvs-adapter.js';

const DEFAULT_DATABASE_NAME = 'tw-asset-cache-session-binary-v1';

type KvsInput = Parameters<typeof createKvsSessionBinaryBacking>[0];
type KvsOptions = NonNullable<Parameters<typeof createKvsSessionBinaryBacking>[1]>;

export type SessionBinaryBackingPolicy = 'prefer' | 'required' | 'disabled';
export type SessionBinaryBackingMode = 'session' | 'direct';

export interface SessionBinaryBackingAssetInput extends BinaryBundleKeyInput {
  readonly files: ReadonlyArray<BinaryBundleFileRegistration>;
}

export interface SessionBinaryBackingSourceAsset extends BinaryBundleKeyInput {
  readonly files: ReadonlyArray<BinaryBundleFileInput>;
}

export interface SessionBinaryBackingSource {
  read(
    asset: SessionBinaryBackingAssetInput,
    options?: BinaryBundleOperationOptions
  ): Promise<SessionBinaryBackingSourceAsset>;
  release(): Promise<void> | void;
}

export interface SessionBinaryBackingWarning {
  readonly code: 'ASSET_SESSION_BINARY_DIRECT_FALLBACK';
  readonly causeCode: string;
}

export interface SessionBinaryBackingInput {
  readonly policy: unknown;
  readonly sessionId: unknown;
  readonly assets: ReadonlyArray<SessionBinaryBackingAssetInput>;
  readonly source: SessionBinaryBackingSource;
  readonly onFatalError?: (error: Error) => void;
}

export interface SessionBinaryBackingOptions {
  readonly indexedDB?: IDBFactory;
  readonly subtleCrypto?: SubtleCrypto;
  readonly databaseName?: string;
  readonly now?: () => number;
  readonly maxFilesPerAsset?: number;
  readonly maxAssetBytes?: number;
  readonly maxSessionAssets?: number;
  readonly maxSessionBytes?: number;
  readonly leaseTtlMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly orphanCleanupBatchSize?: number;
  readonly backendPolicy?: BinaryStorageBackendPolicy;
  readonly opfs?: OpfsBinaryObjectStoreOptions;
  readonly opfsMetadataDatabaseName?: string;
}

export interface SessionBinaryBacking {
  readonly sessionId: string;
  readonly mode: SessionBinaryBackingMode;
  readonly backend: 'direct' | 'indexeddb' | 'opfs';
  readonly warning?: SessionBinaryBackingWarning;
  readonly storageWarning?: BinaryBundleBackendWarning;
  get(
    input: BinaryBundleKeyInput,
    options?: BinaryBundleOperationOptions
  ): Promise<BinaryBundleResult>;
  renewLease(): Promise<void>;
  dispose(): Promise<void>;
}

function kvsInput(input: SessionBinaryBackingInput, errors: ErrorTranslator): KvsInput {
  // KVS reports malformed input, so leave anything unexpected for it to reject.
  if (!isObject(input)) return input;
  const {source, onFatalError} = input;
  return {
    ...input,
    ...(typeof source?.read === 'function' && typeof source.release === 'function'
      ? {
          source: {
            read: (asset, options) => errors.host(() => source.read(asset, options)),
            release: () => errors.host(() => source.release())
          }
        }
      : {}),
    ...(typeof onFatalError === 'function'
      ? {onFatalError: (error: Error) => onFatalError(errors.translate(error) as Error)}
      : {})
  };
}

function kvsOptions(options: SessionBinaryBackingOptions): KvsOptions {
  if (!isObject(options)) return options;
  if (!options.backendPolicy || options.backendPolicy === 'indexeddb') {
    return {...options, databaseName: options.databaseName ?? DEFAULT_DATABASE_NAME};
  }
  return {
    ...options,
    databaseName: options.databaseName ?? DEFAULT_BUNDLE_DATABASE_NAME,
    opfs: kvsOpfsOptions(options.opfs)
  };
}

/**
 * Establish a fixed direct or storage-backed binary session without changing persistent caches.
 *
 * The source must remain readable until `release` is called. A `prefer` fallback keeps that same
 * source for direct reads; an established session releases it only after every bundle passes
 * commit and integrity read-back. A failed `dispose` can be called again to retry the cleanup.
 */
export async function createSessionBinaryBacking(
  input: SessionBinaryBackingInput,
  options: SessionBinaryBackingOptions = {},
  operationOptions: BinaryBundleOperationOptions = {}
): Promise<SessionBinaryBacking> {
  const errors = createErrorTranslator();
  const backing = await errors.run(() =>
    createKvsSessionBinaryBacking(kvsInput(input, errors), kvsOptions(options), operationOptions)
  );
  const {warning, storageWarning} = backing;
  let kvsDisposal: Promise<void> | null = null;
  let disposal: Promise<void> | null = null;
  return Object.freeze({
    sessionId: backing.sessionId,
    mode: backing.mode,
    backend: backing.backend,
    ...(warning
      ? {
          warning: Object.freeze({
            code: 'ASSET_SESSION_BINARY_DIRECT_FALLBACK' as const,
            causeCode: assetCode(warning.causeCode)
          })
        }
      : {}),
    ...(storageWarning ? {storageWarning: assetBackendWarning(storageWarning)} : {}),
    get: (key: BinaryBundleKeyInput, getOptions?: BinaryBundleOperationOptions) =>
      errors.run(() => backing.get(key, getOptions)),
    renewLease: () => errors.run(() => backing.renewLease()),
    dispose() {
      // KVS returns one promise per cleanup attempt; keep that identity for concurrent callers.
      const current = backing.dispose();
      if (!disposal || current !== kvsDisposal) {
        kvsDisposal = current;
        disposal = errors.run(() => current);
      }
      return disposal;
    }
  });
}
