/**
 * The Asset Cache contract on top of the binary storage that `@kubohiroya/turbowarp-kvs` owns.
 *
 * KVS implements the stores. Asset Cache keeps its own ASSET_ error codes and the storage locations
 * that released versions already use, so existing data and error handling stay valid.
 */
import type { OpfsBinaryObjectStoreOptions } from './binary-object-store.js';
export declare const DEFAULT_BUNDLE_DATABASE_NAME = "tw-asset-cache-binary-bundles-v1";
export declare function isObject(value: unknown): value is object;
export declare function assetCode(code: string): string;
/** Renames KVS error codes, including nested causes. Errors raised by the host's source stay as is. */
export declare function createErrorTranslator(): {
    translate: (error: unknown) => unknown;
    runSync<T>(operation: () => T): T;
    run<T>(operation: () => Promise<T>): Promise<T>;
    host<T>(operation: () => Promise<T> | T): Promise<T>;
};
export type ErrorTranslator = ReturnType<typeof createErrorTranslator>;
export declare function assetBackendWarning(warning: {
    readonly causeCode: string;
}): Readonly<{
    code: "ASSET_BINARY_BACKEND_FALLBACK";
    causeCode: string;
}>;
export declare function kvsOpfsOptions(options?: OpfsBinaryObjectStoreOptions): OpfsBinaryObjectStoreOptions;
