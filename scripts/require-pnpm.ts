import manifest from '../package.json' with { type: 'json' };

// Some package managers run scripts even when devEngines rejects them.
const manager = manifest.devEngines.packageManager;
const caller = process.env.npm_config_user_agent?.split(' ', 1)[0];
if (caller !== `${manager.name}/${manager.version}`) {
  console.error(
    `This repository requires ${manifest.packageManager}. Run "mise run setup" to get started.`,
  );
  process.exitCode = 1;
}
