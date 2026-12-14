import { generateSigner, publicKey, Umi } from '@metaplex-foundation/umi';
import test from 'ava';
import { fetchCollection } from '@metaplex-foundation/mpl-core';
import {
  findGamePda,
  USDC_MINT,
  readGameCollectionData,
  PriceType,
  releaseGameV1,
  updateGamePriceV1,
} from '../src';
import { createUmi, loadLocalnetAuthority } from './_setup';

/** The retired token the program used to accept alongside USDC. */
const RETIRED_MINT = publicKey('BQDMYwgnWr9UBcUCvLX67yXriTVe1bkPEiTQ1TzKpump');

const release = async (
  umi: Umi
): Promise<{ game: ReturnType<typeof publicKey>; gameBump: number }> => {
  const name = Math.random().toString(36).substring(2, 15);
  const [game, gameBump] = findGamePda(umi, { name, nonce: 0 });

  await releaseGameV1(umi, {
    name,
    uri: 'https://test-game.com',
    priceType: PriceType.Transfer,
    price: 100,
  }).sendAndConfirm(umi);

  return { game: publicKey(game), gameBump };
};

const gameData = async (umi: Umi, game: ReturnType<typeof publicKey>) => {
  const collection = await fetchCollection(umi, game);
  return readGameCollectionData(collection.dataSections![0].data!);
};

test('the publisher can update the price of a game', async (t) => {
  const umi = await createUmi();
  const { game, gameBump } = await release(umi);

  await updateGamePriceV1(umi, {
    game,
    collectionNonce: 0,
    collectionBump: gameBump,
    priceType: PriceType.Transfer,
    price: 250,
    paymentMint: USDC_MINT,
  }).sendAndConfirm(umi);

  t.like(await gameData(umi, game), {
    version: 1,
    priceType: PriceType.Transfer,
    price: 250n,
    publisher: umi.identity.publicKey,
    paymentMint: USDC_MINT,
  });
});

test('the publisher can make a game free', async (t) => {
  const umi = await createUmi();
  const { game, gameBump } = await release(umi);

  await updateGamePriceV1(umi, {
    game,
    collectionNonce: 0,
    collectionBump: gameBump,
    priceType: PriceType.Transfer,
    price: 0,
    paymentMint: USDC_MINT,
  }).sendAndConfirm(umi);

  t.like(await gameData(umi, game), {
    version: 1,
    priceType: PriceType.Transfer,
    price: 0n,
    publisher: umi.identity.publicKey,
    paymentMint: USDC_MINT,
  });
});

test('it rejects a signer that is not the publisher', async (t) => {
  const umi = await createUmi();
  const imposter = generateSigner(umi);
  const { game, gameBump } = await release(umi);

  const promise = updateGamePriceV1(umi, {
    game,
    authority: imposter,
    collectionNonce: 0,
    collectionBump: gameBump,
    priceType: PriceType.Transfer,
    price: 1,
    paymentMint: USDC_MINT,
  }).sendAndConfirm(umi);

  await t.throwsAsync(promise, { name: 'InvalidPublisher' });

  // And the game data is unchanged.
  t.like(await gameData(umi, game), {
    version: 1,
    priceType: PriceType.Transfer,
    price: 100n,
    publisher: umi.identity.publicKey,
    paymentMint: USDC_MINT,
  });
});

test('it rejects a wrong collection nonce', async (t) => {
  const umi = await createUmi();
  const { game, gameBump } = await release(umi);

  const promise = updateGamePriceV1(umi, {
    game,
    collectionNonce: 1,
    collectionBump: gameBump,
    priceType: PriceType.Transfer,
    price: 1,
    paymentMint: USDC_MINT,
  }).sendAndConfirm(umi);

  await t.throwsAsync(promise, { name: 'InvalidGamePdaDerivation' });
});

test('it rejects a Burn price type on the wire', async (t) => {
  const umi = await createUmi();
  const { game, gameBump } = await release(umi);
  const builder = updateGamePriceV1(umi, {
    game,
    collectionNonce: 0,
    collectionBump: gameBump,
    priceType: PriceType.Transfer,
    price: 1,
    paymentMint: USDC_MINT,
  });
  // Layout: discriminator, nonce, bump, then the price type byte. 1 was the
  // retired Burn.
  const items = builder.items.map((item) => {
    const data = item.instruction.data.slice();
    data[3] = 1;
    return { ...item, instruction: { ...item.instruction, data } };
  });
  await t.throwsAsync(builder.setItems(items).sendAndConfirm(umi));
  t.like(await gameData(umi, game), { price: 100n });
});

test('it rejects the retired mint', async (t) => {
  const umi = await createUmi();
  const { game, gameBump } = await release(umi);
  const promise = updateGamePriceV1(umi, {
    game,
    collectionNonce: 0,
    collectionBump: gameBump,
    priceType: PriceType.Transfer,
    price: 1,
    paymentMint: RETIRED_MINT,
  }).sendAndConfirm(umi);
  await t.throwsAsync(promise, { name: 'InvalidPaymentMint' });
});

test('it rejects a mint that is not USDC', async (t) => {
  const umi = await createUmi();
  const { game, gameBump } = await release(umi);
  const promise = updateGamePriceV1(umi, {
    game,
    collectionNonce: 0,
    collectionBump: gameBump,
    priceType: PriceType.Transfer,
    price: 1,
    paymentMint: generateSigner(umi).publicKey,
  }).sendAndConfirm(umi);
  await t.throwsAsync(promise, { name: 'InvalidPaymentMint' });
});

// A clone of mainnet's "Tire Stack" (v0 data, 42 bytes) with its publisher
// swapped for the localnet authority (configs/fixtures/accounts). The v0 layout
// is retired, so the program refuses to read it and it can never be repriced.
const TIRE_STACK = publicKey('AQxtV3VaGZ7fdCfw9nRqeHmJ1ywNzkEVUGWPiEmpb7bn');

test('a real v0 game is rejected as invalid game data', async (t) => {
  const umi = await createUmi();
  const authority = loadLocalnetAuthority(umi);

  // The program ID matches mainnet's, so the cloned account is the game PDA.
  const nonce = [...Array(10).keys()].find(
    (n) => findGamePda(umi, { name: 'Tire Stack', nonce: n })[0] === TIRE_STACK
  );
  t.not(nonce, undefined);
  const gameBump = findGamePda(umi, { name: 'Tire Stack', nonce: nonce! })[1];

  const before = await fetchCollection(umi, TIRE_STACK);
  t.is(before.dataSections![0].data!.length, 42);
  t.throws(() => readGameCollectionData(before.dataSections![0].data!));

  const promise = updateGamePriceV1(umi, {
    game: TIRE_STACK,
    authority,
    collectionNonce: nonce!,
    collectionBump: gameBump,
    priceType: PriceType.Transfer,
    price: 2_990_000,
    paymentMint: USDC_MINT,
  }).sendAndConfirm(umi);
  await t.throwsAsync(promise, { name: 'InvalidGameData' });
  t.is(
    (await fetchCollection(umi, TIRE_STACK)).dataSections![0].data!.length,
    42
  );
});
