import type { FixedInputBinding, FixedInputEditorOptions } from '@kubohiroya/turbowarp-extension-data-editor';
import { type TextStyleProperty } from './text-style.js';
/** New edits preserve the candidate token; existing aliases are display projections only. */
export declare function styleBinding(property: TextStyleProperty): FixedInputBinding;
export declare const fixedInputEditors: readonly FixedInputEditorOptions[];
/** Keeps the editors of the visible blocks registered across project loads. Only `dispose()` is final. */
export declare const fixedInputRegistration: (scratch: unknown) => import("@kubohiroya/turbowarp-extension-data-editor").FixedInputRegistration;
