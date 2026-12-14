import { publicKey, some } from '@metaplex-foundation/umi';
import test from 'ava';
import {
  CollectionV1,
  DataSectionPlugin,
  fetchCollection,
  LinkedAppDataPlugin,
  Key as MplCoreKey,
} from '@metaplex-foundation/mpl-core';
import { findAssociatedTokenPda } from '@metaplex-foundation/mpl-toolbox';
import {
  findGamePda,
  PriceType,
  readGameCollectionData,
  releaseGameV1,
  USDC_MINT,
} from '../src';
import { createUmi } from './_setup';

/** The retired token the program used to accept alongside USDC. */
const RETIRED_MINT = publicKey('BQDMYwgnWr9UBcUCvLX67yXriTVe1bkPEiTQ1TzKpump');

test('it can release a new game', async (t) => {
  // Given a Umi instance and a new signer.
  const umi = await createUmi();
  // Set the name to a random string
  const name = Math.random().toString(36).substring(2, 15);
  const game = findGamePda(umi, {
    name,
    nonce: 0,
  });

  // When we create a new game.
  await releaseGameV1(umi, {
    name,
    uri: 'https://test-game.com',
    priceType: PriceType.Transfer,
    price: 100,
  }).sendAndConfirm(umi);

  // Then an account was created with the correct data.
  const collectionData = await fetchCollection(umi, publicKey(game));
  t.like(collectionData, <CollectionV1>{
    key: MplCoreKey.CollectionV1,
    name,
    uri: 'https://test-game.com',
    updateAuthority: publicKey(game),
    numMinted: 0,
    currentSize: 0,
  });
  t.like(collectionData.linkedAppDatas, <LinkedAppDataPlugin[]>[
    {
      authority: { type: 'UpdateAuthority' },
      dataAuthority: { type: 'UpdateAuthority' },
      data: undefined,
      schema: 0,
    },
  ]);
  t.like(collectionData.dataSections, <DataSectionPlugin[]>[
    {
      type: 'DataSection',
      parentKey: {
        type: 'LinkedAppData',
        dataAuthority: { type: 'UpdateAuthority' },
      },
    },
  ]);
  t.like(readGameCollectionData(collectionData.dataSections![0].data!), {
    version: 1,
    priceType: PriceType.Transfer,
    price: 100n,
    publisher: umi.identity.publicKey,
    paymentMint: USDC_MINT,
  });

  // And the permanent delegates should be set for AML compliance
  t.like(collectionData.permanentTransferDelegate, {
    authority: { type: 'UpdateAuthority' },
  });
  t.like(collectionData.permanentBurnDelegate, {
    authority: { type: 'UpdateAuthority' },
  });
});

test('it can release a USDC-priced game with no game token account', async (t) => {
  const umi = await createUmi();
  const name = Math.random().toString(36).substring(2, 15);
  const [game] = findGamePda(umi, { name, nonce: 0 });

  await releaseGameV1(umi, {
    name,
    uri: 'https://test-game.com',
    priceType: PriceType.Transfer,
    price: 2_990_000,
    paymentMintChoice: some(USDC_MINT),
    paymentMint: USDC_MINT,
  }).sendAndConfirm(umi);

  const collection = await fetchCollection(umi, publicKey(game));
  t.like(readGameCollectionData(collection.dataSections![0].data!), {
    version: 1,
    price: 2_990_000n,
    paymentMint: USDC_MINT,
  });
  t.false(
    await umi.rpc.accountExists(
      publicKey(
        findAssociatedTokenPda(umi, { mint: USDC_MINT, owner: publicKey(game) })
      )
    )
  );
});

test('it rejects releasing with the retired mint', async (t) => {
  const umi = await createUmi();
  const name = Math.random().toString(36).substring(2, 15);
  const promise = releaseGameV1(umi, {
    name,
    uri: 'https://test-game.com',
    priceType: PriceType.Transfer,
    price: 100,
    paymentMintChoice: some(RETIRED_MINT),
    paymentMint: RETIRED_MINT,
  }).sendAndConfirm(umi);
  await t.throwsAsync(promise, { name: 'InvalidPaymentMint' });
});

test('it rejects a Burn price type on the wire', async (t) => {
  const umi = await createUmi();
  const name = Math.random().toString(36).substring(2, 15);
  const uri = 'https://test-game.com';
  const builder = releaseGameV1(umi, {
    name,
    uri,
    priceType: PriceType.Transfer,
    price: 100,
  });
  // Layout: discriminator, name (u32 + bytes), uri (u32 + bytes), nonce,
  // then the price type byte. 1 was the retired Burn.
  const priceTypeOffset = 1 + 4 + name.length + 4 + uri.length + 1;
  const items = builder.items.map((item) => {
    const data = item.instruction.data.slice();
    data[priceTypeOffset] = 1;
    return { ...item, instruction: { ...item.instruction, data } };
  });
  const promise = builder.setItems(items).sendAndConfirm(umi);
  await t.throwsAsync(promise);
  t.false(
    await umi.rpc.accountExists(publicKey(findGamePda(umi, { name, nonce: 0 })))
  );
});

test('it rejects a payment mint account that does not match the arg', async (t) => {
  const umi = await createUmi();
  const name = Math.random().toString(36).substring(2, 15);
  const promise = releaseGameV1(umi, {
    name,
    uri: 'https://test-game.com',
    priceType: PriceType.Transfer,
    price: 2_990_000,
    paymentMintChoice: some(USDC_MINT),
    paymentMint: RETIRED_MINT,
  }).sendAndConfirm(umi);
  await t.throwsAsync(promise, { name: 'InvalidPaymentMint' });
});

test('a legacy release instruction without the trailing option byte releases a v1 USDC game', async (t) => {
  const umi = await createUmi();
  const name = Math.random().toString(36).substring(2, 15);
  const [game] = findGamePda(umi, { name, nonce: 0 });

  // SDK 0.3.0 sends the data ending right after `price`, with no option byte.
  const builder = releaseGameV1(umi, {
    name,
    uri: 'https://test-game.com',
    priceType: PriceType.Transfer,
    price: 100,
  });
  const items = builder.items.map((item) => ({
    ...item,
    instruction: {
      ...item.instruction,
      data: item.instruction.data.slice(0, -1),
    },
  }));
  await builder.setItems(items).sendAndConfirm(umi);

  const collection = await fetchCollection(umi, publicKey(game));
  t.like(readGameCollectionData(collection.dataSections![0].data!), {
    version: 1,
    priceType: PriceType.Transfer,
    price: 100n,
    publisher: umi.identity.publicKey,
    paymentMint: USDC_MINT,
  });
});
