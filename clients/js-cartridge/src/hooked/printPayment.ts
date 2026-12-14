import { findAssociatedTokenPda } from '@metaplex-foundation/mpl-toolbox';
import { Context, PublicKey } from '@metaplex-foundation/umi';
import { GameCollectionData } from '../generated';

/**
 * The payment accounts `printGameCartridgeV1` needs for this game: games are
 * paid in USDC, straight into the publisher's USDC token account. Spread the
 * result into the call.
 */
export function findPrintPaymentAccounts(
  context: Pick<Context, 'eddsa' | 'programs'>,
  input: { game: PublicKey; payer: PublicKey; data: GameCollectionData }
): {
  paymentMint: PublicKey;
  gameTokenAccount: PublicKey;
  payerTokenAccount: PublicKey;
} {
  const mint = input.data.paymentMint;
  const [gameTokenAccount] = findAssociatedTokenPda(context, {
    mint,
    owner: input.data.publisher,
  });
  const [payerTokenAccount] = findAssociatedTokenPda(context, {
    mint,
    owner: input.payer,
  });
  return { paymentMint: mint, gameTokenAccount, payerTokenAccount };
}
