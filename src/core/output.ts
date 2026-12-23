import { createHash } from 'node:crypto';
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';

const manifest = '.openapi-client-files.json';
type Files = Record<string, string>;
type PublishOptions = { readonly check: boolean; readonly sourceOnly: boolean };
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const generatedPath =
  /^(?:(?:(?:raw|operations|projections)\/[a-z][A-Za-z0-9_$]*|(?:tanstack-query|msw)\/(?:[a-z][A-Za-z0-9_$]*|_shared)|index|guards|runtime|projection-runtime|schemas|types|operations)\.(?:[jt]s|d\.ts)|validators\/(?:_validate(?:[0-9]+|_[a-f0-9]{64})\.(?:mjs|d\.mts)|chunk-[A-Za-z0-9_-]+\.mjs)|package\.json|mod\.rs)$/u;

async function stat(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

async function fileHash(root: string, path: string) {
  if (generatedPath.test(path) === false && path !== manifest)
    throw new Error(`Invalid generated file path: ${path}`);
  const target = join(root, path);
  const parent = dirname(target);
  if (parent !== root) {
    const directory = await stat(parent);
    if (directory !== undefined && directory.isDirectory() === false)
      throw new Error(`Unsafe output directory: ${parent}`);
  }
  const info = await stat(target);
  if (info === undefined) return undefined;
  if (info.isFile() === false || info.isSymbolicLink() === true)
    throw new Error(`Unsafe output file: ${path}`);
  return digest(await readFile(target));
}

async function owned(root: string): Promise<Files | undefined> {
  const marker = await fileHash(root, manifest);
  if (marker === undefined) return undefined;
  const data: unknown = JSON.parse(await readFile(join(root, manifest), 'utf8'));
  if (
    typeof data !== 'object' ||
    data === null ||
    !('version' in data) ||
    data.version !== 1 ||
    !('files' in data) ||
    typeof data.files !== 'object' ||
    data.files === null ||
    Array.isArray(data.files) === true
  )
    throw new Error('Invalid generator ownership manifest');
  const files: Files = Object.create(null);
  for (const [path, hash] of Object.entries(data.files)) {
    if (
      generatedPath.test(path) === false ||
      typeof hash !== 'string' ||
      /^[\da-f]{64}$/u.test(hash) === false
    )
      throw new Error(`Invalid ownership entry: ${path}`);
    files[path] = hash;
  }
  return files;
}

async function enumerate(directory: string) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const paths = entries
    .filter((entry) => entry.isFile() === true)
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort();
  const files: Files = Object.create(null);
  for (const path of paths) {
    const hash = await fileHash(directory, path);
    if (hash === undefined) throw new Error(`Missing generated file: ${path}`);
    files[path] = hash;
  }
  return files;
}

// The source tree is fully generated. Reject extra files and symlinks before accepting its manifest.
async function checkSourceDirectory(
  root: string,
  files: Files,
  prefix = '',
  subdirectories = new Set(Object.keys(files).map((path) => dirname(path))),
): Promise<void> {
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (path === manifest && entry.isFile() === true) continue;
    if (entry.isDirectory() === true && subdirectories.has(path) === true) {
      await checkSourceDirectory(root, files, path, subdirectories);
    } else if (entry.isFile() === false || Object.hasOwn(files, path) === false) {
      throw new Error(`Unexpected generated SDK entry: ${path}`);
    }
  }
}

async function publish(
  staging: string,
  root: string,
  { check, sourceOnly }: PublishOptions,
  recovery: string,
) {
  const info = await stat(root);
  if (info !== undefined && info.isDirectory() === false)
    throw new Error(`Unsafe output directory: ${root}`);
  const previous = info === undefined ? undefined : await owned(root);
  if (previous === undefined && check === true)
    throw new Error(`Generated SDK is missing its ownership manifest: ${root}`);
  if (sourceOnly === true && info !== undefined) await checkSourceDirectory(root, previous ?? {});
  if (previous === undefined && info !== undefined && (await readdir(root)).length !== 0)
    throw new Error(`Output directory must be empty or owned by this generator: ${root}`);

  const next = await enumerate(staging);
  if (previous !== undefined && Object.hasOwn(previous, 'mod.rs') !== Object.hasOwn(next, 'mod.rs'))
    throw new Error('Use separate output directories for Rust and TypeScript');
  const changed = [];
  for (const path of new Set([...Object.keys(previous ?? {}), ...Object.keys(next)])) {
    const actual = await fileHash(root, path);
    if (actual !== previous?.[path])
      throw new Error(`Output conflict: ${path} was edited, removed or belongs to the consumer`);
    if (actual !== next[path]) changed.push(path);
  }
  if (check === true && changed.length !== 0)
    throw new Error(`Generated SDK is outdated: ${changed.join(', ')}`);
  if (check === true || (previous !== undefined && changed.length === 0)) return;

  await writeFile(
    join(staging, manifest),
    JSON.stringify({ version: 1, files: next }, null, 2) + '\n',
  );
  if (previous === undefined) {
    await rename(staging, root);
    return;
  }
  // Existing consumer-owned files stay in place. Publish the new manifest last.
  // Exclusive hard links also reject a file created between preflight and installation.
  const backup = join(recovery, 'backup');
  const moved: string[] = [];
  const installed: string[] = [];
  const createdDirectories: string[] = [];
  const removedDirectories: string[] = [];
  const install = async (path: string) => {
    const file = join(root, path);
    if (previous[path] !== undefined || path === manifest) {
      const saved = join(backup, path);
      await mkdir(dirname(saved), { recursive: true });
      await rename(file, saved);
      moved.push(path);
    }
    if (next[path] !== undefined || path === manifest) {
      const directory = await mkdir(dirname(file), { recursive: true });
      if (sourceOnly === true && directory !== undefined) createdDirectories.push(directory);
      await link(join(staging, path), file);
      installed.push(path);
    }
  };
  try {
    for (const path of changed) await install(path);
    if (sourceOnly === true) {
      const oldDirectories = new Set(Object.keys(previous).map((path) => dirname(path)));
      const newDirectories = new Set(Object.keys(next).map((path) => dirname(path)));
      for (const directory of oldDirectories.difference(newDirectories)) {
        if (directory === '.') continue;
        const path = join(root, directory);
        await rmdir(path);
        removedDirectories.push(path);
      }
    }
    await install(manifest);
  } catch (error) {
    try {
      for (const path of installed.reverse()) await rm(join(root, path));
      for (const directory of removedDirectories.reverse()) await mkdir(directory);
      for (const path of moved.reverse()) await link(join(backup, path), join(root, path));
      for (const directory of createdDirectories.reverse()) await rmdir(directory);
    } catch (rollback) {
      // Preserve originals for recovery when an external writer conflicts with rollback.
      throw new AggregateError([error, rollback], `Output recovery required at ${recovery}`, {
        cause: rollback,
      });
    }
    throw error;
  }
}

// Serializes cooperating generators. A process killed during publication leaves its lock/backup
// for inspection rather than letting a later run discard the last known originals.
export async function publishClient(
  output: string,
  options: PublishOptions,
  write: (directory: string) => Promise<void>,
) {
  const root = resolve(output);
  const parent = dirname(root);
  if (root === parent) throw new Error('Expected a dedicated SDK directory');
  if (options.check === false) await mkdir(parent, { recursive: true });
  const lock = join(parent, `.${basename(root)}.openapi-client-lock`);
  await mkdir(lock);
  let cleanup = true;
  try {
    const staging = await mkdtemp(join(lock, 'generated-'));
    await write(staging);
    await publish(staging, root, options, lock);
  } catch (error) {
    if (error instanceof AggregateError && error.message === `Output recovery required at ${lock}`)
      cleanup = false;
    throw error;
  } finally {
    if (cleanup === true) await rm(lock, { recursive: true, force: true });
  }
}
