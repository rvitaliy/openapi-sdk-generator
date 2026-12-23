import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _, Ajv2020 } from 'ajv/dist/2020.js';
import { regexpCode } from 'ajv/dist/compile/codegen/index.js';
import standalone from 'ajv/dist/standalone/index.js';
import addFormats from 'ajv-formats';
import { build, transform } from 'esbuild';
import { API } from 'typescript/sync';
import { cleanValidatorBundle, splitValidatorSource } from './validators-source.ts';
import { isList, isRecord } from '../core/profile.ts';
import type { OpenApiDocument } from '../core/model.ts';

type ValidatorDefinition = {
  readonly name: string;
  readonly resource: string;
  readonly pointer: string;
  readonly operationId: string;
};
export type ValidatorRegistry = {
  readonly requests?: OpenApiDocument | undefined;
  readonly definitions: ReadonlyMap<string, ValidatorDefinition>;
  readonly register: (pointer: string, operationId: string) => string;
  readonly request: (
    operationId: string,
    field?: 'path' | 'query' | 'headers',
  ) => string | undefined;
};

const schemaDocumentId = 'https://openapi-client.invalid/schema';
const requestDocumentId = 'https://openapi-client.invalid/request';
const annotations = new Set([
  '$comment',
  'default',
  'deprecated',
  'description',
  'example',
  'examples',
  'readOnly',
  'title',
  'writeOnly',
]);
const scopeKeywords = [
  '$anchor',
  '$dynamicAnchor',
  '$dynamicRef',
  '$id',
  '$recursiveAnchor',
  '$recursiveRef',
  '$schema',
];
const schemaMaps = new Set(['$defs', 'dependentSchemas', 'patternProperties', 'properties']);
const schemaLists = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);
const schemaFields = new Set([
  'additionalProperties',
  'contains',
  'else',
  'if',
  'items',
  'not',
  'propertyNames',
  'then',
  'unevaluatedItems',
  'unevaluatedProperties',
]);

function hasScopeKeyword(schema: object): boolean {
  return scopeKeywords.some((key) => Object.hasOwn(schema, key) === true);
}

function sortKeys(_key: string, value: unknown): unknown {
  return isRecord(value) === true
    ? Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, value[key]]),
      )
    : value;
}

function canonicalKey(document: unknown, pointer: string): string {
  let canShare = true;
  let schema: unknown = document;
  for (const token of pointer.slice(2).split('/')) {
    const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
    if (isRecord(schema) === false || Object.hasOwn(schema, key) === false)
      throw new Error(`Unknown schema at ${pointer}`);
    canShare &&= hasScopeKeyword(schema) === false;
    schema = schema[key];
  }

  function removeAnnotations(schema: unknown): unknown {
    if (isRecord(schema) === false) return schema;
    canShare &&= hasScopeKeyword(schema) === false;
    return Object.fromEntries(
      Object.entries(schema)
        .filter(([key]) => annotations.has(key) === false)
        .map(([key, value]) => {
          if (schemaMaps.has(key) === true && isRecord(value) === true)
            return [
              key,
              Object.fromEntries(
                Object.entries(value).map(([name, child]) => [name, removeAnnotations(child)]),
              ),
            ];
          if (schemaLists.has(key) === true && isList(value) === true)
            return [key, value.map(removeAnnotations)];
          if (schemaFields.has(key) === true) return [key, removeAnnotations(value)];
          return [key, value];
        }),
    );
  }

  const signature = JSON.stringify(removeAnnotations(schema), sortKeys);
  // Only schemas evaluated in the common OpenAPI resource share by structure.
  return canShare === true && signature !== undefined ? signature : pointer;
}

export function createValidatorRegistry(
  document: unknown,
  requests?: OpenApiDocument,
): ValidatorRegistry {
  const definitions = new Map<string, ValidatorDefinition>();
  const namesByPointer = new Map<string, string>();
  function register(pointer: string, operationId: string, request = false) {
    const resource = request === true ? requestDocumentId : schemaDocumentId;
    const previous = namesByPointer.get(resource + pointer);
    if (previous !== undefined) return previous;

    // The same local $ref can describe different request and response shapes.
    const key =
      request === true
        ? 'request:' + canonicalKey(requests, pointer)
        : canonicalKey(document, pointer);
    let definition = definitions.get(key);
    if (definition === undefined) {
      const digest = createHash('sha256').update(JSON.stringify(key)).digest('hex');
      definition = { name: `_validate_${digest}`, resource, pointer, operationId };
      definitions.set(key, definition);
    }
    namesByPointer.set(resource + pointer, definition.name);
    return definition.name;
  }
  return {
    requests,
    register,
    request(operationId, field) {
      const key = field === undefined ? operationId : `${operationId}.${field}`;
      return requests !== undefined && Object.hasOwn(requests.paths, key) === true
        ? register('#/paths/' + key, operationId, true)
        : undefined;
    },
    definitions,
  };
}

function allowFormatDelegation(ajv: Ajv2020): void {
  const definition = ajv.getKeyword('format');
  const formats = ajv.opts.code.formats;
  if (typeof definition !== 'object' || 'code' in definition === false || formats === undefined)
    throw new Error('Expected the Ajv format code generator and standalone formats');
  ajv.removeKeyword('format').addKeyword({
    ...definition,
    code(context, type) {
      const { schema: name, gen, data } = context;
      const format = typeof name === 'string' ? ajv.formats[name] : undefined;
      if (format === undefined) {
        definition.code(context, type);
        return;
      }
      if (format === true) return;
      const structured = typeof format === 'object' && format instanceof RegExp === false;
      const formatType = structured === true ? (format.type ?? 'string') : 'string';
      if (formatType !== type) return;
      const reference = gen.scopeValue('formats', {
        key: name,
        ref: format,
        code: format instanceof RegExp ? regexpCode(format) : _`${formats}[${name}]`,
      });
      const validator = structured === true ? _`${reference}.validate` : reference;
      const validation =
        (structured === true ? format.validate : format) instanceof RegExp
          ? _`${validator}.test(${data})`
          : _`${validator}(${data})`;
      // passContext also forwards the call's option through recursive and shared $refs.
      context.pass(_`this?.delegateFormats?.includes(${name}) === true || ${validation}`);
    },
  });
}

function compileValidators(
  document: OpenApiDocument,
  definitions: readonly ValidatorDefinition[],
  requests?: OpenApiDocument,
): string {
  const ajv = new Ajv2020({
    messages: false,
    inlineRefs: false,
    passContext: true,
    code: { source: true, esm: true },
  });
  // Paths and components contain schemas addressed by pointer. OpenAPI example is an annotation.
  ajv.addKeyword('paths').addKeyword('components').addKeyword('example');
  addFormats.default(ajv);
  allowFormatDelegation(ajv);
  ajv.addSchema({ $id: schemaDocumentId, paths: document.paths, components: document.components });
  if (requests !== undefined) ajv.addSchema({ $id: requestDocumentId, ...requests });

  const exports: Record<string, string> = {};
  for (const { name, resource, pointer, operationId } of definitions) {
    try {
      const fragment = encodeURI(pointer.slice(1)).replaceAll('#', '%23');
      const schemaId = `${resource}#${fragment}`;
      const validate = ajv.getSchema(schemaId);
      if (validate === undefined) throw new Error(`Unresolved schema at ${pointer}`);
      exports[name] = schemaId;
    } catch (error) {
      throw new Error(`Cannot compile OpenAPI schema for ${operationId} at ${pointer}`, {
        cause: error,
      });
    }
  }
  return standalone.default(ajv, exports);
}

export async function writeValidators(
  document: OpenApiDocument,
  registry: ValidatorRegistry,
  directory: string,
  generationHeader: string,
): Promise<void> {
  // Keep the response graph first so optional guards and event decoders do
  // not renumber Ajv's response functions and invalidate existing chunks.
  const priority = ({ resource, pointer }: ValidatorDefinition) =>
    resource === requestDocumentId
      ? 2
      : pointer.startsWith('#/components/schemas/') === true
        ? 1
        : 0;
  const definitions = [...registry.definitions.values()].sort((a, b) => {
    const order = priority(a) - priority(b);
    if (order !== 0 || priority(a) === 0 || a.pointer === b.pointer) return order;
    return a.pointer < b.pointer ? -1 : 1;
  });
  if (definitions.length === 0) return;
  using api = new API();
  const modules = splitValidatorSource(
    api,
    compileValidators(document, definitions, registry.requests),
  );
  const resolveDir = dirname(fileURLToPath(import.meta.url));
  const outdir = join(directory, 'validators');
  const { outputFiles } = await build({
    absWorkingDir: resolveDir,
    entryPoints: definitions.map(({ name }) => ({ in: `validator:${name}`, out: name })),
    outdir,
    outExtension: { '.js': '.mjs' },
    chunkNames: 'chunk-[hash]',
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    bundle: true,
    splitting: true,
    write: false,
    minifyIdentifiers: true,
    minifySyntax: true,
    legalComments: 'eof',
    logLevel: 'silent',
    plugins: [
      {
        name: 'openapi-validator-entries',
        setup(context) {
          // esbuild hashes module paths before printing chunks. Key the Ajv runtime
          // and its helpers by import specifier so installation depth cannot leak
          // into the generated files or cause spurious --check failures.
          const helper = 'openapi-validator-helper';
          const binding = 'openapi-validator-binding';
          for (const namespace of [binding, helper]) {
            context.onResolve(
              {
                filter: /^(?:ajv\/dist\/runtime\/|ajv-formats\/dist\/formats|fast-deep-equal$)/,
                namespace,
              },
              async ({ path, resolveDir, kind }) => {
                const resolved = await context.resolve(path, { resolveDir, kind });
                if (resolved.errors.length !== 0) return { errors: resolved.errors };
                return { path, namespace: helper, pluginData: resolved.path };
              },
            );
          }
          context.onLoad({ filter: /./, namespace: helper }, async ({ pluginData }) => {
            if (typeof pluginData !== 'string') throw new Error('Missing validator helper path');
            const filename = pluginData;
            return { contents: await readFile(filename, 'utf8'), resolveDir: dirname(filename) };
          });
          // esbuild runs the plugin filters in its Go process.
          context.onResolve({ filter: /^validator:/ }, ({ path }) => ({
            path: path.slice('validator:'.length),
            namespace: binding,
            sideEffects: false,
          }));
          context.onLoad({ filter: /./, namespace: binding }, async ({ path }) => {
            const contents = modules.get(path);
            if (contents === undefined) throw new Error(`Cannot resolve Ajv binding ${path}`);
            // Simplify Ajv's fail-fast branches before the bundler removes unreachable
            // loop exits and initializers. esbuild preserves labels and var hoisting.
            const { code } = await transform(contents, {
              target: 'es2022',
              minifySyntax: true,
              treeShaking: false,
            });
            return { contents: code, resolveDir };
          });
        },
      },
    ],
  });
  await mkdir(outdir);
  await Promise.all([
    ...outputFiles.map(({ path, text }) => {
      // esbuild may add bare imports to order shared chunks. Validator initialization is
      // side-effect-free, and every binding dependency is linked by a named import.
      // The virtual module banners contain Ajv's traversal-dependent binding names.
      return writeFile(path, cleanValidatorBundle(api, text));
    }),
    ...definitions.map(({ name }) =>
      writeFile(
        join(outdir, `${name}.d.mts`),
        `${generationHeader}export const ${name}: (body: unknown) => boolean;\n`,
      ),
    ),
  ]);
}
