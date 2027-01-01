import {IDBDatabase, IDBFactory} from 'fake-indexeddb';
import {describe, expect, it, vi} from 'vitest';

import {createBinaryBundleStore} from '../src/binary-bundle-store.js';
import {
  createIndexedDBBinaryObjectStore,
  createOpfsBinaryObjectStore,
} from '../src/binary-object-store.js';
import {createSessionBinaryBacking} from '../src/session-binary-backing.js';

class MemoryFile {
  bytes = new Uint8Array();
}

class MemoryWritable {
  private pending = new Uint8Array();

  constructor(private readonly file: MemoryFile) {}

  async write(data: FileSystemWriteChunkType): Promise<void> {
    if (!(data instanceof Uint8Array) && !(data instanceof ArrayBuffer)) throw new Error('unexpected write');
    const chunk = data instanceof Uint8Array ? Uint8Array.from(data) : new Uint8Array(data.slice(0));
    const combined = new Uint8Array(this.pending.byteLength + chunk.byteLength);
    combined.set(this.pending);
    combined.set(chunk, this.pending.byteLength);
    this.pending = combined;
  }

  async close(): Promise<void> {
    this.file.bytes = this.pending;
  }

  async abort(): Promise<void> {}
}

class MemoryFileHandle {
  readonly kind = 'file';

  constructor(readonly name: string, private readonly file: MemoryFile) {}

  async createWritable(): Promise<FileSystemWritableFileStream> {
    return new MemoryWritable(this.file) as unknown as FileSystemWritableFileStream;
  }

  async getFile(): Promise<File> {
    return new File([this.file.bytes], this.name);
  }
}

class MemoryDirectory {
  readonly kind = 'directory';
  readonly entries = new Map<string, MemoryDirectory | MemoryFileHandle>();
  failValues = false;

  constructor(readonly name: string) {}

  async getDirectoryHandle(name: string, options?: FileSystemGetDirectoryOptions) {
    const existing = this.entries.get(name);
    if (existing instanceof MemoryDirectory) return existing as unknown as FileSystemDirectoryHandle;
    if (existing || !options?.create) throw new DOMException('missing', 'NotFoundError');
    const directory = new MemoryDirectory(name);
    this.entries.set(name, directory);
    return directory as unknown as FileSystemDirectoryHandle;
  }

  async getFileHandle(name: string, options?: FileSystemGetFileOptions) {
    const existing = this.entries.get(name);
    if (existing instanceof MemoryFileHandle) return existing as unknown as FileSystemFileHandle;
    if (existing || !options?.create) throw new DOMException('missing', 'NotFoundError');
    const handle = new MemoryFileHandle(name, new MemoryFile());
    this.entries.set(name, handle);
    return handle as unknown as FileSystemFileHandle;
  }

  async removeEntry(name: string): Promise<void> {
    if (!this.entries.delete(name)) throw new DOMException('missing', 'NotFoundError');
  }

  async *values(): AsyncIterableIterator<FileSystemHandle> {
    if (this.failValues) throw new Error('directory scan failed');
    yield* this.entries.values() as Iterable<FileSystemHandle>;
  }
}

async function integrity(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes)));
  return `sha256-${[...digest].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return {promise, resolve, reject};
}

async function corruptOpfsManifestTotal(
  indexedDB: IDBFactory,
  databaseName: string
): Promise<void> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(`${databaseName}-opfs-metadata`);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const transaction = database.transaction('activeManifests', 'readwrite');
    const store = transaction.objectStore('activeManifests');
    const records = await new Promise<unknown[]>((resolve, reject) => {
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    store.put({...records[0] as object, totalBytes: 999});
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

describe('OPFS binary object store', () => {
  it('provides an API-compatible IndexedDB adapter', async () => {
    const bytes = Uint8Array.from([9, 8, 7]);
    const digest = await integrity(bytes);
    const descriptor = {key: digest.slice(7), size: bytes.byteLength, integrity: digest};
    const store = createIndexedDBBinaryObjectStore({
      indexedDB: new IDBFactory(),
      databaseName: 'indexeddb-object-adapter-test'
    });

    await store.put(descriptor, bytes);
    await expect(store.get(descriptor)).resolves.toMatchObject({bytes});
    await store.delete(descriptor.key);
    await expect(store.get(descriptor)).rejects.toMatchObject({
      code: 'ASSET_BINARY_OBJECT_NOT_FOUND'
    });
  });

  it('uses only version and hash-derived path segments and verifies round trips', async () => {
    const root = new MemoryDirectory('root');
    const bytes = Uint8Array.from([1, 2, 3]);
    const digest = await integrity(bytes);
    const key = 'object:logical-key';
    const store = createOpfsBinaryObjectStore({
      rootDirectory: root as unknown as FileSystemDirectoryHandle
    });
    const descriptor = {key, size: bytes.byteLength, integrity: digest};
    const pathDigest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
    );
    const objectName = [...pathDigest]
      .map((value) => value.toString(16).padStart(2, '0'))
      .join('');

    await store.put(descriptor, bytes);
    await expect(store.get(descriptor)).resolves.toMatchObject({key, bytes});

    const product = root.entries.get('tw-asset-cache') as MemoryDirectory;
    const version = product.entries.get('opfs-v1') as MemoryDirectory;
    const objects = version.entries.get('objects') as MemoryDirectory;
    expect([...objects.entries.keys()]).toEqual([objectName.slice(0, 2)]);
    const prefix = objects.entries.get(objectName.slice(0, 2)) as MemoryDirectory;
    expect([...prefix.entries.keys()]).toEqual([objectName]);
  });

  it('writes a multi-chunk ReadableStream without requiring a hash-shaped key', async () => {
    const root = new MemoryDirectory('root');
    const bytes = Uint8Array.from([1, 2, 3, 4]);
    const descriptor = {
      key: 'stream:asset',
      size: bytes.byteLength,
      integrity: await integrity(bytes)
    };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 2));
        controller.enqueue(bytes.slice(2));
        controller.close();
      }
    });
    const store = createOpfsBinaryObjectStore({
      rootDirectory: root as unknown as FileSystemDirectoryHandle
    });

    await store.put(descriptor, stream);
    await expect(store.get(descriptor)).resolves.toMatchObject({bytes});
  });

  it.each(['NotReadableError', 'NotFoundError'] as const)(
    'reacquires files invalidated by a concurrent commit with %s', async (name) => {
      const root = new MemoryDirectory('root');
      const bytes = Uint8Array.from([1, 2, 3]);
      const descriptor = {key: 'concurrent-snapshot', size: 3, integrity: await integrity(bytes)};
      const store = createOpfsBinaryObjectStore({
        rootDirectory: root as unknown as FileSystemDirectoryHandle
      });
      const original = MemoryFileHandle.prototype.getFile;
      let invalidate = true;
      let invalidations = 0;
      const getFile = vi.spyOn(MemoryFileHandle.prototype, 'getFile').mockImplementation(async function (this: MemoryFileHandle) {
        const file = await original.call(this);
        if (invalidate && this.name.length === 64 && file.size === bytes.byteLength) {
          invalidate = false;
          invalidations += 1;
          if (name === 'NotFoundError') throw new DOMException('Handle replaced after lookup', name);
          vi.spyOn(file, 'arrayBuffer').mockRejectedValue(
            new DOMException('File changed after getFile()', name)
          );
        }
        return file;
      });
      try {
        await store.put(descriptor, bytes);
        expect(invalidations).toBe(1);
        invalidate = true;
        await expect(store.get(descriptor)).resolves.toMatchObject({bytes});
        expect(invalidations).toBe(2);
      } finally {
        getFile.mockRestore();
      }
    }
  );

  it.each([
    ['NotReadableError', 4],
    ['NotFoundError', 4],
    ['NotAllowedError', 1]
  ] as const)('stops on persistent %s without unbounded read retries', async (name, attempts) => {
    const root = new MemoryDirectory('root');
    const bytes = Uint8Array.from([1, 2, 3]);
    const descriptor = {key: 'unreadable-snapshot', size: 3, integrity: await integrity(bytes)};
    const store = createOpfsBinaryObjectStore({
      rootDirectory: root as unknown as FileSystemDirectoryHandle
    });
    const original = MemoryFileHandle.prototype.getFile;
    let reads = 0;
    const getFile = vi.spyOn(MemoryFileHandle.prototype, 'getFile').mockImplementation(async function (this: MemoryFileHandle) {
      const file = await original.call(this);
      if (this.name.length === 64 && file.size === bytes.byteLength) {
        reads += 1;
        vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new DOMException('unreadable', name));
      }
      return file;
    });
    try {
      await expect(store.put(descriptor, bytes)).rejects.toMatchObject({
        code: 'ASSET_BINARY_OPFS_WRITE_FAILED',
        cause: {name}
      });
      expect(reads).toBe(attempts);
    } finally {
      getFile.mockRestore();
    }
  });

  it.each(['abort', 'release'] as const)('stops snapshot retries after %s', async (operation) => {
    const root = new MemoryDirectory('root');
    const bytes = Uint8Array.from([1, 2, 3]);
    const descriptor = {key: 'cancelled-snapshot', size: 3, integrity: await integrity(bytes)};
    const store = createOpfsBinaryObjectStore({
      rootDirectory: root as unknown as FileSystemDirectoryHandle
    });
    const controller = new AbortController();
    const original = MemoryFileHandle.prototype.getFile;
    let reads = 0;
    const getFile = vi.spyOn(MemoryFileHandle.prototype, 'getFile').mockImplementation(async function (this: MemoryFileHandle) {
      const file = await original.call(this);
      if (this.name.length === 64 && file.size === bytes.byteLength) {
        reads += 1;
        vi.spyOn(file, 'arrayBuffer').mockImplementation(async () => {
          if (operation === 'abort') controller.abort();
          else await store.release();
          throw new DOMException('snapshot invalidated', 'NotReadableError');
        });
      }
      return file;
    });
    try {
      await expect(store.put(descriptor, bytes, {signal: controller.signal})).rejects.toMatchObject({
        code: operation === 'abort' ? 'ASSET_BINARY_ABORTED' : 'ASSET_BINARY_STORE_RELEASED'
      });
      expect(reads).toBe(1);
    } finally {
      getFile.mockRestore();
    }
  });

  it.each(['read', 'delete'] as const)(
    'continues staging cleanup when another tab removes an entry before %s', async (phase) => {
      const root = new MemoryDirectory('root');
      const bytes = Uint8Array.from([1]);
      const store = createOpfsBinaryObjectStore({
        rootDirectory: root as unknown as FileSystemDirectoryHandle
      });
      await store.put({key: 'cleanup-race', size: 1, integrity: await integrity(bytes)}, bytes);
      const product = root.entries.get('tw-asset-cache') as MemoryDirectory;
      const version = product.entries.get('opfs-v1') as MemoryDirectory;
      const staging = version.entries.get('staging') as MemoryDirectory;
      const vanished = await staging.getFileHandle('vanished-stage', {create: true});
      await staging.getFileHandle('remaining-stage', {create: true});
      if (phase === 'read') {
        vi.spyOn(vanished, 'getFile').mockImplementation(async () => {
          staging.entries.delete('vanished-stage');
          throw new DOMException('concurrent commit removed staging', 'NotFoundError');
        });
      } else {
        const remove = staging.removeEntry;
        vi.spyOn(staging, 'removeEntry').mockImplementation(async (name) => {
          if (name === 'vanished-stage') {
            staging.entries.delete(name);
            throw new DOMException('concurrent cleanup removed staging', 'NotFoundError');
          }
          return remove.call(staging, name);
        });
      }
      await expect(store.cleanupStaging?.({createdBefore: Date.now() + 1_000})).resolves.toBe(1);
      expect(staging.entries.size).toBe(0);
    }
  );

  it('reports physical, staging, pending-deletion, and orphan OPFS bytes', async () => {
    const root = new MemoryDirectory('root');
    const referencedBytes = Uint8Array.from([1, 2]);
    const pendingBytes = Uint8Array.from([3, 4, 5]);
    const referenced = {
      key: 'stats:referenced',
      size: referencedBytes.byteLength,
      integrity: await integrity(referencedBytes)
    };
    const pending = {
      key: 'stats:pending',
      size: pendingBytes.byteLength,
      integrity: await integrity(pendingBytes)
    };
    const store = createOpfsBinaryObjectStore({
      rootDirectory: root as unknown as FileSystemDirectoryHandle
    });
    await store.put(referenced, referencedBytes);
    await store.put(pending, pendingBytes);
    const product = root.entries.get('tw-asset-cache') as MemoryDirectory;
    const version = product.entries.get('opfs-v1') as MemoryDirectory;
    const staging = version.entries.get('staging') as MemoryDirectory;
    const stage = await staging.getFileHandle('pending-stage', {create: true});
    const writable = await stage.createWritable();
    await writable.write(Uint8Array.from([8, 9, 10, 11]));
    await writable.close();

    await expect(store.getStats?.({
      referencedKeys: new Set([referenced.key]),
      pendingDeletionKeys: new Set([pending.key])
    })).resolves.toEqual({
      physicalObjectBytes: 5,
      stagingBytes: 4,
      orphanBytes: 0,
      pendingDeletionBytes: 3
    });
    await expect(store.getStats?.({
      referencedKeys: new Set([referenced.key])
    })).resolves.toMatchObject({orphanBytes: 3, pendingDeletionBytes: 0});
  });

  it('does not create a final object when release happens during staged verification', async () => {
    const root = new MemoryDirectory('root');
    const bytes = Uint8Array.from([5, 4, 3]);
    const descriptor = {key: 'release:during-digest', size: 3, integrity: await integrity(bytes)};
    const digestStarted = deferred();
    const continueDigest = deferred();
    let digestCalls = 0;
    const subtleCrypto = {
      async digest(algorithm: AlgorithmIdentifier, data: BufferSource) {
        digestCalls += 1;
        if (digestCalls === 1) {
          digestStarted.resolve();
          await continueDigest.promise;
        }
        return crypto.subtle.digest(algorithm, data);
      }
    } as SubtleCrypto;
    const store = createOpfsBinaryObjectStore({
      rootDirectory: root as unknown as FileSystemDirectoryHandle,
      subtleCrypto
    });

    const put = store.put(descriptor, bytes);
    await digestStarted.promise;
    await store.release();
    continueDigest.resolve();

    await expect(put).rejects.toMatchObject({code: 'ASSET_BINARY_STORE_RELEASED'});
    const product = root.entries.get('tw-asset-cache') as MemoryDirectory;
    const version = product.entries.get('opfs-v1') as MemoryDirectory;
    const objects = version.entries.get('objects') as MemoryDirectory;
    expect(objects.entries.size).toBe(0);
  });

  it('selects OPFS once and preserves all-or-nothing bundle visibility', async () => {
    const root = new MemoryDirectory('root');
    const indexedDB = new IDBFactory();
    const bytes = Uint8Array.from([4, 5, 6]);
    const fileIntegrity = await integrity(bytes);
    const input = {
      namespace: 'story/private-name',
      name: '../not-an-opfs-path',
      integrity: `sha256-${'1'.repeat(64)}`,
      files: [{path: 'assets/model.bin', size: 3, integrity: fileIntegrity, bytes}]
    };
    const store = createBinaryBundleStore({
      backendPolicy: 'opfs-required',
      indexedDB,
      databaseName: 'opfs-bundle-test',
      opfs: {rootDirectory: root as unknown as FileSystemDirectoryHandle}
    });

    expect(store.getBackendStatus()).toMatchObject({selected: 'pending'});
    await store.put(input);
    expect(store.getBackendStatus()).toMatchObject({selected: 'opfs'});
    await expect(store.getStats()).resolves.toEqual({
      backend: 'opfs',
      bundles: 1,
      logicalBytes: 3,
      physicalObjectBytes: 3,
      stagingBytes: 0,
      orphanBytes: 0,
      pendingDeletionBytes: 0
    });
    await expect(store.get(input)).resolves.toMatchObject({name: input.name, totalBytes: 3});
    await store.delete(input);
    await expect(store.get(input)).rejects.toMatchObject({code: 'ASSET_BINARY_BUNDLE_NOT_FOUND'});
  });

  it('falls back only during OPFS establishment when preferred', async () => {
    const indexedDB = new IDBFactory();
    const getDirectory = vi.fn(async () => {
      throw new DOMException('private mode', 'InvalidStateError');
    });
    const bytes = Uint8Array.from([7]);
    const fileIntegrity = await integrity(bytes);
    const input = {
      namespace: 'story',
      name: 'asset',
      integrity: `sha256-${'2'.repeat(64)}`,
      files: [{path: 'asset.bin', size: 1, integrity: fileIntegrity, bytes}]
    };
    const store = createBinaryBundleStore({
      backendPolicy: 'opfs-prefer',
      indexedDB,
      databaseName: 'opfs-fallback-test',
      opfs: {storage: {getDirectory}}
    });

    await store.put(input);
    expect(store.getBackendStatus()).toEqual({
      policy: 'opfs-prefer',
      selected: 'indexeddb',
      warning: {
        code: 'ASSET_BINARY_BACKEND_FALLBACK',
        causeCode: 'ASSET_BINARY_OPFS_OPEN_FAILED'
      }
    });
    await expect(store.get(input)).resolves.toMatchObject({totalBytes: 1});
    expect(getDirectory).toHaveBeenCalledTimes(1);
  });

  it('does not fallback when OPFS recovery itself fails', async () => {
    const root = new MemoryDirectory('root');
    const product = new MemoryDirectory('tw-asset-cache');
    const version = new MemoryDirectory('opfs-v1');
    const objects = new MemoryDirectory('objects');
    const staging = new MemoryDirectory('staging');
    staging.failValues = true;
    root.entries.set('tw-asset-cache', product);
    product.entries.set('opfs-v1', version);
    version.entries.set('objects', objects);
    version.entries.set('staging', staging);
    const store = createBinaryBundleStore({
      backendPolicy: 'opfs-prefer',
      indexedDB: new IDBFactory(),
      databaseName: 'opfs-recovery-failure-test',
      opfs: {rootDirectory: root as unknown as FileSystemDirectoryHandle}
    });

    await expect(store.getStats()).rejects.toMatchObject({
      code: 'ASSET_BINARY_OPFS_RECOVERY_FAILED'
    });
    expect(store.getBackendStatus()).toMatchObject({selected: 'pending'});
  });

  it('does not delete an object referenced by a concurrent writer in another store', async () => {
    const root = new MemoryDirectory('root');
    const indexedDB = new IDBFactory();
    const bytes = Uint8Array.from([8, 6, 4, 2]);
    const fileIntegrity = await integrity(bytes);
    const common = {
      backendPolicy: 'opfs-required' as const,
      indexedDB,
      databaseName: 'opfs-concurrent-delete-test',
      opfs: {rootDirectory: root as unknown as FileSystemDirectoryHandle}
    };
    const firstStore = createBinaryBundleStore(common);
    const secondStore = createBinaryBundleStore(common);
    const first = {
      namespace: 'story',
      name: 'first',
      integrity: `sha256-${'4'.repeat(64)}`,
      files: [{path: 'shared.bin', size: bytes.byteLength, integrity: fileIntegrity, bytes}]
    };
    const second = {...first, name: 'second', integrity: `sha256-${'5'.repeat(64)}`};
    await firstStore.put(first);

    await Promise.all([secondStore.put(second), firstStore.delete(first)]);
    await expect(secondStore.get(second)).resolves.toMatchObject({totalBytes: bytes.byteLength});
  });

  it('rejects an active manifest whose aggregate metadata is corrupt', async () => {
    const root = new MemoryDirectory('root');
    const indexedDB = new IDBFactory();
    const databaseName = 'opfs-corrupt-manifest-test';
    const bytes = Uint8Array.from([2, 4]);
    const input = {
      namespace: 'story',
      name: 'corrupt',
      integrity: `sha256-${'6'.repeat(64)}`,
      files: [{path: 'file.bin', size: 2, integrity: await integrity(bytes), bytes}]
    };
    const store = createBinaryBundleStore({
      backendPolicy: 'opfs-required',
      indexedDB,
      databaseName,
      opfs: {rootDirectory: root as unknown as FileSystemDirectoryHandle}
    });
    await store.put(input);
    await corruptOpfsManifestTotal(indexedDB, databaseName);

    await expect(store.get(input)).rejects.toMatchObject({
      code: 'ASSET_BINARY_BUNDLE_CORRUPT'
    });
  });

  it('retries a failed OPFS session cleanup on the next dispose', async () => {
    const root = new MemoryDirectory('root');
    const bytes = Uint8Array.from([3, 2, 1]);
    const file = {path: 'model.bin', size: 3, integrity: await integrity(bytes)};
    const asset = {
      namespace: 'story/source',
      name: 'session-model',
      integrity: `sha256-${'4'.repeat(64)}`,
      files: [file]
    };
    const backing = await createSessionBinaryBacking({
      policy: 'required',
      sessionId: 'session-opfs-retry',
      assets: [asset],
      source: {
        read: async () => ({...asset, files: [{...file, bytes}]}),
        release: vi.fn()
      }
    }, {
      backendPolicy: 'opfs-required',
      indexedDB: new IDBFactory(),
      databaseName: 'opfs-session-retry',
      opfs: {rootDirectory: root as unknown as FileSystemDirectoryHandle}
    });
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
      throw new Error('metadata unavailable');
    });
    try {
      await expect(backing.dispose()).rejects.toMatchObject({
        code: 'ASSET_SESSION_BINARY_CLEANUP_FAILED'
      });
    } finally {
      spy.mockRestore();
    }
    await expect(backing.dispose()).resolves.toBeUndefined();
  });

  it('uses the OPFS object contract for an explicitly selected session backing', async () => {
    const root = new MemoryDirectory('root');
    const bytes = Uint8Array.from([3, 2, 1]);
    const fileIntegrity = await integrity(bytes);
    const release = vi.fn();
    const onFatalError = vi.fn();
    const asset = {
      namespace: 'story/source',
      name: 'session-model',
      integrity: `sha256-${'3'.repeat(64)}`,
      files: [{path: 'model.bin', size: 3, integrity: fileIntegrity}]
    };
    const backing = await createSessionBinaryBacking({
      policy: 'required',
      sessionId: 'session-opfs-test',
      onFatalError,
      assets: [asset],
      source: {
        async read() {
          return {
            namespace: asset.namespace,
            name: asset.name,
            integrity: asset.integrity,
            files: [{path: 'model.bin', size: 3, integrity: fileIntegrity, bytes}]
          };
        },
        release
      }
    }, {
      backendPolicy: 'opfs-required',
      indexedDB: new IDBFactory(),
      databaseName: 'opfs-session-test',
      opfs: {rootDirectory: root as unknown as FileSystemDirectoryHandle}
    });

    expect(backing.backend).toBe('opfs');
    // Released versions store session objects here; KVS's own directory must not appear.
    expect([...root.entries.keys()]).toEqual(['tw-asset-cache']);
    expect(release).toHaveBeenCalledTimes(1);
    await expect(backing.get(asset)).resolves.toMatchObject({totalBytes: 3});
    const renewal = backing.renewLease();
    const disposal = backing.dispose();
    await Promise.allSettled([renewal]);
    await disposal;
    expect(onFatalError).not.toHaveBeenCalled();
    await expect(backing.get(asset)).rejects.toMatchObject({
      code: 'ASSET_SESSION_BINARY_RELEASED'
    });
  });
});
