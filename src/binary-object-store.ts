import {
  createIndexedDBBinaryObjectStore as createKvsIndexedDBBinaryObjectStore,
  createOpfsBinaryObjectStore as createKvsOpfsBinaryObjectStore
} from '@kubohiroya/turbowarp-kvs/binary-object-store';

import {createErrorTranslator, isObject, kvsOpfsOptions} from './kvs-adapter.js';

const DEFAULT_DATABASE_NAME = 'tw-asset-cache-binary-objects-v1';

export type BinaryStorageBackendPolicy = 'indexeddb' | 'opfs-prefer' | 'opfs-required';

export interface BinaryObjectDescriptor {
  readonly key: string;
  readonly size: number;
  readonly integrity: string;
  readonly contentType?: string;
}

export interface BinaryObjectResult extends BinaryObjectDescriptor {
  readonly bytes: Uint8Array;
}

export interface BinaryObjectOperationOptions {
  readonly signal?: AbortSignal;
}

export interface BinaryObjectStoreStats {
  readonly physicalObjectBytes: number;
  readonly stagingBytes: number;
  readonly orphanBytes: number;
  readonly pendingDeletionBytes: number;
}

export interface BinaryObjectStatsOptions extends BinaryObjectOperationOptions {
  readonly referencedKeys?: ReadonlySet<string>;
  readonly pendingDeletionKeys?: ReadonlySet<string>;
}

export interface BinaryObjectStore {
  readonly kind: 'indexeddb' | 'opfs';
  put(
    descriptor: BinaryObjectDescriptor,
    source: ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>,
    options?: BinaryObjectOperationOptions
  ): Promise<void>;
  get(
    descriptor: BinaryObjectDescriptor,
    options?: BinaryObjectOperationOptions
  ): Promise<BinaryObjectResult>;
  delete(key: string, options?: BinaryObjectOperationOptions): Promise<void>;
  listOrphans?(options?: {readonly limit?: number; readonly signal?: AbortSignal}): AsyncIterable<string>;
  cleanupStaging?(options?: {
    readonly limit?: number;
    readonly createdBefore?: number;
    readonly signal?: AbortSignal;
  }): Promise<number>;
  getStats?(options?: BinaryObjectStatsOptions): Promise<BinaryObjectStoreStats>;
  release(): Promise<void>;
}

export interface OpfsStorageManager {
  getDirectory(): Promise<FileSystemDirectoryHandle>;
}

export interface OpfsBinaryObjectStoreOptions {
  readonly rootDirectory?: FileSystemDirectoryHandle;
  readonly storage?: OpfsStorageManager;
  readonly subtleCrypto?: SubtleCrypto;
}

export interface IndexedDBBinaryObjectStoreOptions {
  readonly indexedDB?: IDBFactory;
  readonly databaseName?: string;
  readonly subtleCrypto?: SubtleCrypto;
}

function assetObjectStore(create: () => BinaryObjectStore): BinaryObjectStore {
  const errors = createErrorTranslator();
  const store = errors.runSync(create);
  const {listOrphans, cleanupStaging, getStats} = store;
  return Object.freeze({
    kind: store.kind,
    put: (descriptor, source, options) => errors.run(() => store.put(descriptor, source, options)),
    get: (descriptor, options) => errors.run(() => store.get(descriptor, options)),
    delete: (key, options) => errors.run(() => store.delete(key, options)),
    ...(listOrphans
      ? {
          async *listOrphans(options) {
            try {
              yield* listOrphans.call(store, options);
            } catch (error) {
              throw errors.translate(error);
            }
          }
        }
      : {}),
    ...(cleanupStaging
      ? {cleanupStaging: (options) => errors.run(() => cleanupStaging.call(store, options))}
      : {}),
    ...(getStats ? {getStats: (options) => errors.run(() => getStats.call(store, options))} : {}),
    release: () => errors.run(() => store.release())
  } satisfies BinaryObjectStore);
}

export function createOpfsBinaryObjectStore(
  options: OpfsBinaryObjectStoreOptions = {}
): BinaryObjectStore {
  return assetObjectStore(() => createKvsOpfsBinaryObjectStore(kvsOpfsOptions(options)));
}

/** IndexedDB adapter for consumers that want the object contract without OPFS. */
export function createIndexedDBBinaryObjectStore(
  options: IndexedDBBinaryObjectStoreOptions = {}
): BinaryObjectStore {
  return assetObjectStore(() =>
    createKvsIndexedDBBinaryObjectStore(
      isObject(options)
        ? {...options, databaseName: options.databaseName ?? DEFAULT_DATABASE_NAME}
        : options
    )
  );
}
