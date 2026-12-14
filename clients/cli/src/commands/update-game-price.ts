import { Command } from 'commander';
import { publicKey } from '@metaplex-foundation/umi';
import { fetchCollection } from '@metaplex-foundation/mpl-core';
import {
  findGamePda,
  PriceType,
  USDC_MINT,
  updateGamePriceV1,
} from '@breadheads/bgl-cartridge';
import ora from 'ora';
import {
  createContext,
  getOpts,
  handleError,
  loadKeypairAndSign,
} from '../setup';
import { explorerUrl } from '../utils/constants';
import {
  printSuccess,
  printDetail,
  printHeader,
  formatPrice,
  parseUsdc,
} from '../utils/display';

export function registerUpdateGamePrice(program: Command): void {
  program
    .command('update-game-price')
    .description(
      'Change the USDC price of a game (publisher only)'
    )
    .requiredOption('--game <address>', 'Game collection address')
    .requiredOption('--price <usdc>', 'New price in USDC, e.g. 4.99 (0 for free)')
    .option('--nonce <n>', 'Game nonce (default: 0)', '0')
    .action(async (opts, cmd) => {
      const globals = getOpts(cmd);

      try {
        let umi = createContext(globals);
        umi = loadKeypairAndSign(umi, globals.keypair);

        const nonce = parseInt(opts.nonce, 10);
        const price = parseUsdc(String(opts.price));

        // The PDA seeds use the on-chain collection name, so read it back
        // rather than asking for it.
        const collection = await fetchCollection(
          umi as any,
          publicKey(opts.game) as any
        );
        const [derived, collectionBump] = findGamePda(umi as any, {
          name: collection.name,
          nonce,
        });
        if (derived.toString() !== opts.game) {
          throw new Error(
            `Game ${opts.game} is not the PDA for "${collection.name}" at nonce ${nonce}. Pass the right --nonce.`
          );
        }

        printHeader('Update Game Price');
        printDetail('Game', opts.game);
        printDetail('Name', collection.name);
        printDetail('New Price', formatPrice(price));
        printDetail('Publisher', umi.identity.publicKey.toString());
        console.log();

        const spinner = ora('Submitting transaction...').start();

        const builder = updateGamePriceV1(umi as any, {
          game: publicKey(opts.game) as any,
          authority: umi.identity as any,
          collectionNonce: nonce,
          collectionBump,
          priceType: PriceType.Transfer as any,
          price,
          paymentMint: USDC_MINT,
        });

        const result = await (builder as any).sendAndConfirm(umi);
        const sig = Buffer.from(result.signature).toString('base64');
        spinner.succeed('Transaction confirmed!');

        printSuccess('Game price updated!');
        printDetail('Transaction', explorerUrl(sig, globals.cluster));
      } catch (err) {
        handleError(err);
      }
    });
}
