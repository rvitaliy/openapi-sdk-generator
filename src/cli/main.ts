#!/usr/bin/env node

import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { generateClient } from '../index.ts';

// The distributed bundle serves both the CLI and the ESM entry point.
export * from '../index.ts';

if (import.meta.main === true) {
  const args = process.argv.slice(2);
  if (args[0] === 'generate') args.shift();
  const { values } = parseArgs({
    args,
    options: {
      target: { type: 'string', default: 'typescript' },
      'rust-transport': { type: 'string' },
      'rust-validation': { type: 'string' },
      'rust-operation': { type: 'string', multiple: true },
      input: { type: 'string' },
      output: { type: 'string' },
      'package-name': { type: 'string' },
      'source-only': { type: 'boolean' },
      integrations: { type: 'string' },
      'schema-guard': { type: 'string', multiple: true },
      'parameter-guard': { type: 'string', multiple: true },
      'request-body-guard': { type: 'string', multiple: true },
      check: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help === true) {
    console.log(
      'Usage: openapi-client [generate] [--target typescript|rust|all] [--rust-transport reqwest|portable|ureq] [--rust-validation shape|strict] [--rust-operation <operationId>] --input <openapi.yaml> --output <directory> [--package-name <name>] [--source-only] [--check] [--integrations tanstack-query,msw] [--schema-guard <component>] [--request-body-guard <operationId>] [--parameter-guard <operationId>]',
    );
  } else {
    if (values.input === undefined || values.output === undefined)
      throw new Error('Both --input and --output are required');
    const {
      target,
      'rust-operation': selected,
      'rust-transport': transport,
      'rust-validation': validation,
    } = values;
    if (target !== 'typescript' && target !== 'rust' && target !== 'all')
      throw new Error('Expected --target typescript, rust or all');
    if (
      transport !== undefined &&
      transport !== 'reqwest' &&
      transport !== 'portable' &&
      transport !== 'ureq'
    )
      throw new Error('Expected --rust-transport reqwest, portable or ureq');
    if (validation !== undefined && validation !== 'shape' && validation !== 'strict')
      throw new Error('Expected --rust-validation shape or strict');
    const operations = await generateClient({
      target,
      rust:
        selected === undefined && transport === undefined && validation === undefined
          ? undefined
          : {
              ...(transport === undefined ? {} : { transport }),
              ...(validation === undefined ? {} : { validation }),
              ...(selected === undefined
                ? {}
                : { operations: Object.fromEntries(selected.map((id) => [id, {}])) }),
            },
      input: values.input,
      output: values.output,
      check: values.check,
      sourceOnly: values['source-only'],
      integrations: values.integrations?.split(','),
      schemaGuards: values['schema-guard'],
      parameterGuards: values['parameter-guard'],
      requestBodyGuards: values['request-body-guard'],
      packageName: values['package-name'],
    });
    const unit = operations === 1 ? 'operation' : 'operations';
    console.log(
      `${values.check === true ? 'Checked' : 'Generated'} ${operations} ${unit} in ${resolve(values.output)}`,
    );
  }
}
