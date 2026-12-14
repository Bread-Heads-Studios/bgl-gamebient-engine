import { publicKey } from '@metaplex-foundation/umi';
import {
  GameCollectionData,
  getGameCollectionDataSerializer,
} from '../generated';

export const USDC_MINT = publicKey(
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
);

const V1_LEN = 74;

/**
 * Decodes a game's LinkedAppData bytes. Only the v1 layout (74 bytes) exists;
 * the retired 42-byte v0 layout and anything else throws.
 */
export function readGameCollectionData(bytes: Uint8Array): GameCollectionData {
  if (bytes.length !== V1_LEN) {
    throw new Error(`Unknown game data layout (${bytes.length} bytes)`);
  }
  if (bytes[0] !== 1) {
    throw new Error(`Invalid v1 game data version (${bytes[0]})`);
  }
  return getGameCollectionDataSerializer().deserialize(bytes)[0];
}
