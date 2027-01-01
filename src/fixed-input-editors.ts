import {createFixedInputRegistration, parseFixedNumberInput} from '@kubohiroya/turbowarp-extension-data-editor';
import type {FixedInputBinding, FixedInputEditorOptions, JsonValue, LiteralValue} from '@kubohiroya/turbowarp-extension-data-editor';
import type {SchemaDocument} from '@kubohiroya/turbowarp-extension-data-editor/schema';
import {fixedInputBundle, fixedSchemas} from './fixed-input-schema.js';
import {normalizeTextStyleProperty, normalizeTextStyleValue, TEXT_STYLE_PROPERTIES, type TextStyleProperty} from './text-style.js';

const extensionId = 'kubohiroyaassetcache';
const choices = (values: readonly string[]) => values.map(value => ({value}));
const context = () => ({consumerId: 'turbowarp-asset-cache', nowMs: 0, settings: null});
const string = (value: JsonValue | LiteralValue): string => {
  if (typeof value !== 'string') throw new TypeError('Expected a string literal.');
  return value;
};
const issue = () => [{message: 'Invalid asset style value.'}];

/** New edits preserve the candidate token; existing aliases are display projections only. */
export function styleBinding(property: TextStyleProperty): FixedInputBinding {
  const values = property === 'animation' ? ['', 'none', 'type', 'rainbow', 'zoom', 'shake'] :
    property === 'align' ? ['', 'left', 'center', 'right'] : undefined;
  return {
    argument: 'VALUE', schemaBundle: fixedInputBundle(property, fixedSchemas[property] as SchemaDocument),
    control: {kind: values ? 'enum' : property === 'color' ? 'color' : property === 'width' ? 'number' : 'text',
      reset: '', ...(values ? {choices: choices(values)} : {})},
    read(value) {
      const raw = string(value);
      // Preserve the STRING storage contract, including empty reset and number tokens.
      return normalizeTextStyleValue(property, raw);
    },
    encode(value) {
      const raw = string(value);
      if (property !== 'width' || raw === '') return raw;
      normalizeTextStyleValue(property, raw);
      return raw;
    },
    validateCandidate(value) {
      try {
        const raw = string(value);
        normalizeTextStyleValue(property, raw);
        return [];
      } catch {return issue();}
    }
  };
}

export const fixedInputEditors: readonly FixedInputEditorOptions[] = [
  {
    apiVersion: 1, extensionId, editorId: 'text-style-fixed', opcodes: [`${extensionId}_setTextStyle`],
    contractId: 'CP-asset-cache', contractRevision: '1', validationContext: context,
    bindings: [
      {argument: 'PROPERTY', schemaBundle: fixedInputBundle('setTextStyle-PROPERTY', fixedSchemas.setTextStyle.properties.PROPERTY),
        control: {kind: 'enum', choices: choices(TEXT_STYLE_PROPERTIES)},
        read(value) {
          const raw = string(value);
          try {return normalizeTextStyleProperty(raw);} catch {return raw;}
        },
        encode: value => string(value),
        validateCandidate(value) {try {normalizeTextStyleProperty(value); return [];} catch {return issue();}}},
      {argument: 'VALUE', schemaBundle: fixedInputBundle('setTextStyle-VALUE', fixedSchemas.setTextStyle.properties.VALUE),
        read: value => string(value), encode: value => string(value), validateCandidate: () => []}
    ],
    dependencies: [{selector: 'PROPERTY', dependents: ['VALUE']}],
    branchPolicies: [{selector: 'PROPERTY', normalize: {trim: true, lowercase: true},
      cases: TEXT_STYLE_PROPERTIES.map(property => ({values: [property], activeDependents: ['VALUE'], bindings: [styleBinding(property)]}))}]
  },
  {
    apiVersion: 1, extensionId, editorId: 'loading-costume-index-fixed', opcodes: [`${extensionId}_loadingCostumeAt`],
    contractId: 'turbowarp-asset-cache/loadingCostumeAt.INDEX', contractRevision: '1', validationContext: context,
    bindings: [{argument: 'INDEX', schemaBundle: fixedInputBundle('loadingCostumeAt-INDEX', fixedSchemas.loadingCostumeAt.properties.INDEX),
      control: {kind: 'number'},
      read(value) {
        if ((typeof value !== 'number' && typeof value !== 'string') ||
            (typeof value === 'string' && value.trim() === '')) throw new TypeError('Non-numeric index.');
        const number = Number(value);
        if (!Number.isFinite(number)) throw new TypeError('Nonfinite index.');
        return number;
      },
      encode(value) {
        const parsed = parseFixedNumberInput(value);
        if (parsed.kind !== 'valid') throw new TypeError('Invalid index.');
        return parsed.token;
      },
      validateCandidate(value) {return Number.isFinite(Number(value)) ? [] : [{message: 'Invalid index.'}];}
    }]
  }
];

/** Keeps the editors of the visible blocks registered across project loads. Only `dispose()` is final. */
export const fixedInputRegistration = (scratch: unknown) => createFixedInputRegistration(scratch, () => fixedInputEditors);
