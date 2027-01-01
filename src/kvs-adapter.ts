/**
 * The Asset Cache contract on top of the binary storage that `@kubohiroya/turbowarp-kvs` owns.
 *
 * KVS implements the stores. Asset Cache keeps its own ASSET_ error codes and the storage locations
 * that released versions already use, so existing data and error handling stay valid.
 */
import type {OpfsBinaryObjectStoreOptions} from './binary-object-store.js';

export const DEFAULT_BUNDLE_DATABASE_NAME = 'tw-asset-cache-binary-bundles-v1';
const OPFS_DIRECTORY = 'tw-asset-cache';
const KVS_OPFS_DIRECTORY = 'tw-kvs';

export function isObject(value: unknown): value is object {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function assetCode(code: string): string {
  return code.replace(/^KVS_(?=(?:SESSION_)?BINARY_)/u, 'ASSET_');
}

/** Renames KVS error codes, including nested causes. Errors raised by the host's source stay as is. */
export function createErrorTranslator() {
  const hostErrors = new WeakSet<object>();
  // The same fatal error is reported repeatedly, so it must keep one identity.
  const translated = new WeakMap<Error, Error>();

  const translate = (error: unknown): unknown => {
    if (!(error instanceof Error) || hostErrors.has(error)) return error;
    const known = translated.get(error);
    if (known) return known;
    const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
    const cause = translate(error.cause);
    const errors = error instanceof AggregateError ? error.errors.map(translate) : undefined;
    const changed =
      (code !== undefined && assetCode(code) !== code) ||
      cause !== error.cause ||
      errors?.some((item, index) => item !== (error as AggregateError).errors[index]);
    if (!changed) return error;
    const init = cause === undefined ? undefined : {cause};
    const result = errors
      ? new AggregateError(errors, error.message, init)
      : new Error(error.message, init);
    if (result.name !== error.name) result.name = error.name;
    if (error.stack) result.stack = error.stack;
    if (code !== undefined) {
      Object.defineProperty(result, 'code', {value: assetCode(code), enumerable: true});
    }
    translated.set(error, result);
    return result;
  };

  return {
    translate,
    runSync<T>(operation: () => T): T {
      try {
        return operation();
      } catch (error) {
        throw translate(error);
      }
    },
    async run<T>(operation: () => Promise<T>): Promise<T> {
      try {
        return await operation();
      } catch (error) {
        throw translate(error);
      }
    },
    async host<T>(operation: () => Promise<T> | T): Promise<T> {
      try {
        return await operation();
      } catch (error) {
        if (isObject(error)) hostErrors.add(error);
        throw error;
      }
    }
  };
}

export type ErrorTranslator = ReturnType<typeof createErrorTranslator>;

export function assetBackendWarning(warning: {readonly causeCode: string}) {
  return Object.freeze({
    code: 'ASSET_BINARY_BACKEND_FALLBACK' as const,
    causeCode: assetCode(warning.causeCode)
  });
}

/** Maps the product directory KVS opens at the OPFS root onto the one Asset Cache has always used. */
function assetCacheRoot(root: FileSystemDirectoryHandle): FileSystemDirectoryHandle {
  return {
    getDirectoryHandle: (name: string, options?: FileSystemGetDirectoryOptions) =>
      root.getDirectoryHandle(name === KVS_OPFS_DIRECTORY ? OPFS_DIRECTORY : name, options)
  } as FileSystemDirectoryHandle;
}

export function kvsOpfsOptions(
  options: OpfsBinaryObjectStoreOptions = {}
): OpfsBinaryObjectStoreOptions {
  // KVS reports malformed options.
  if (!isObject(options)) return options;
  if (options.rootDirectory) {
    return {...options, rootDirectory: assetCacheRoot(options.rootDirectory)};
  }
  return {
    ...options,
    storage: {
      async getDirectory() {
        const storage = options.storage ?? globalThis.navigator?.storage;
        const root = await storage?.getDirectory();
        // KVS reports a missing root as unsupported OPFS.
        return root ? assetCacheRoot(root) : root;
      }
    }
  };
}
