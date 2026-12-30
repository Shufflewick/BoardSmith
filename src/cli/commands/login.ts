import { styleText } from 'node:util';
import open from 'open';
import { configFile, getApiKey, saveApiKey } from '../lib/config.js';
import { getPlatformUrl, isPublishError, type PlatformTarget } from '../lib/publish-api.js';
import { SIGN_IN_MINUTES, SignInStopped, signIn } from '../lib/sign-in.js';

// Unlike publish, it may default to the live platform: signing in changes nothing players see.
export async function loginCommand(options: { dev?: boolean }): Promise<void> {
  const target: PlatformTarget = options.dev ? 'dev' : 'prod';
  const platformUrl = getPlatformUrl(target);
  // Read first, so a broken key file is found before a key is made that it could not hold.
  getApiKey(target);

  const { key, publisher } = await signIn(platformUrl, async (address) => {
    console.log(`Opening ${platformUrl} in your browser. Approve the sign-in there, then come back here.\n`);
    console.log(`If no page opens, open this address in a browser on this computer:\n\n  ${address}\n`);
    console.log(styleText('dim', `No browser on this computer? Make a key at ${platformUrl}/account/api-keys, then publish with it once:`));
    console.log(styleText('dim', `  npx boardsmith publish --${target} --api-key <key>\n`));
    await open(address).catch(() => console.log(styleText('yellow', 'Could not open a browser. Use one of the two ways above.')));
    console.log(styleText('dim', `Waiting up to ${SIGN_IN_MINUTES} minutes. Press Ctrl-C to stop.`));
  }).catch((error: Error) => {
    if (error instanceof SignInStopped) throw new Error(`${error.message}\nRun \`npx boardsmith login --${target}\` to try again.`);
    throw isPublishError(error) ? new Error(error.message) : error;
  });

  saveApiKey(target, key);
  console.log(styleText('green', `\nSigned in. This computer can now publish to ${platformUrl} as ${publisher.name} (${publisher.slug}).`));
  console.log(styleText('dim', `The key is saved in ${configFile()}. Revoke it at ${platformUrl}/account/api-keys.`));
  console.log(`\nShare a game with friends:\n  npx boardsmith publish --${target} --preview --publisher ${publisher.slug}\n`);
}
