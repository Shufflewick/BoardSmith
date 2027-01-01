import type { Command } from 'commander';
import { createProgram } from '../cli/cli.js';
import { releaseCommand } from './release-command.js';
import { deploySiteCommand, serveSiteCommand } from './site-command.js';

export function ownerProgram(): Command {
  const program = createProgram();
  program
    .command('release')
    .description("Build this version of the package and release it on boardsmith.dev for good, with wrangler's Cloudflare login")
    .argument('[version]', 'The version its owner said yes to, needed where there is no terminal to ask at')
    .option('--to <folder>', 'Release to this folder instead, for a private copy of the site')
    .action(releaseCommand);

  const site = program.command('site').description('boardsmith.dev, which is its home page, the docs and the npm registry');
  site
    .command('serve')
    .description('Build the site and serve a private copy of it on this machine')
    .option('-p, --port <port>', 'Port to serve it on', '4280')
    .option('--releases <folder>', 'The folder of releases its registry serves (from boardsmith release --to)', '.boardsmith/releases')
    .action(serveSiteCommand);
  site
    .command('deploy')
    .description("Make the site public, with wrangler's Cloudflare login")
    .argument('[domain]', 'The domain its owner said yes to, needed where there is no terminal to ask at')
    .action(deploySiteCommand);
  return program;
}
