use borsh::{BorshDeserialize, BorshSerialize};
use mpl_core::{
    accounts::{BaseAssetV1, BaseCollectionV1},
    errors::MplCoreError,
    fetch_external_plugin_adapter_data_info,
    types::{ExternalPluginAdapterKey, LinkedDataKey, PluginAuthority},
};
use mpl_utils::{assert_owned_by, cmp_pubkeys};
use shank::ShankType;
use solana_program::{
    account_info::AccountInfo,
    entrypoint::ProgramResult,
    program_error::ProgramError,
    pubkey::{pubkey, Pubkey},
};

use crate::error::BglCartridgeError;

pub const MACHINE_PREFIX: &[u8] = b"machine";
pub const GAME_PREFIX: &[u8] = b"game";
pub const LOOK_PREFIX: &[u8] = b"look";

pub const USDC_MINT: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

/// Serialized size of `GameCollectionData` v1.
pub const GAME_DATA_V1_LEN: usize = 74;
/// Serialized size of `LookData` v1.
pub const LOOK_DATA_V1_LEN: usize = 147;
/// Serialized size of `MachineData` v1.
pub const MACHINE_DATA_V1_LEN: usize = 33;

// Source attestation authority. Only this account can call set_cartridge_source
// to upgrade a cartridge's recorded source from Unknown to Crypto/Stripe.
pub const SOURCE_AUTHORITY: Pubkey = pubkey!("src2kPC5JrxFrK8hHgqDMGiAMhDp7Sdbxj8NGjee4j9");

pub const LOCALNET_AUTHORITY: Pubkey = pubkey!("2gy9s5sUQY3icPwF5y1koz1UNkQW5EdAQxLm4BxiePM5");

#[repr(C)]
#[derive(BorshSerialize, BorshDeserialize, PartialEq, Eq, Debug, Copy, Clone, ShankType)]
pub struct GameCollectionData {
    pub version: u8,
    #[idl_type(PriceType)]
    pub price_type: u8,
    /// Price in base units of `payment_mint`.
    pub price: u64,
    pub publisher: Pubkey,
    /// Always USDC_MINT for new records.
    pub payment_mint: Pubkey,
}

impl GameCollectionData {
    /// Accepts only the v1 layout. Anything else, including the retired
    /// 42-byte v0 layout, is `InvalidGameData`.
    pub fn load(bytes: &[u8]) -> Result<Self, ProgramError> {
        if bytes.len() != GAME_DATA_V1_LEN {
            return Err(BglCartridgeError::InvalidGameData.into());
        }
        let data = Self::try_from_slice(bytes).map_err(|_| BglCartridgeError::InvalidGameData)?;
        if data.version != 1 {
            return Err(BglCartridgeError::InvalidGameData.into());
        }
        Ok(data)
    }
}

/// Reads the game's `GameCollectionData` from its LinkedAppData. The game must
/// be a Core collection; the caller still verifies the PDA where it matters.
pub fn read_game_data(game: &AccountInfo) -> Result<GameCollectionData, ProgramError> {
    assert_owned_by(game, &mpl_core::ID, BglCartridgeError::InvalidGameData)?;
    let (offset, length) = fetch_external_plugin_adapter_data_info::<BaseCollectionV1>(
        game,
        None,
        &ExternalPluginAdapterKey::DataSection(LinkedDataKey::LinkedAppData(
            PluginAuthority::UpdateAuthority,
        )),
    )?;
    GameCollectionData::load(&game.try_borrow_data()?[offset..offset + length])
}

#[repr(C)]
#[derive(BorshSerialize, BorshDeserialize, PartialEq, Eq, Debug, Copy, Clone, ShankType)]
pub struct LookData {
    pub version: u8,
    pub game: Pubkey,
    pub creator: Pubkey,
    #[idl_type(PriceType)]
    pub price_type: u8,
    /// Price in base units of `payment_mint`.
    pub price: u64,
    /// Always USDC_MINT for new records.
    pub payment_mint: Pubkey,
    pub content_hash: [u8; 32],
    pub look_version: u32,
    pub schema: u8,
    /// Must be 0 until revenue sharing is supported.
    pub publisher_bps: u16,
    /// Must be 0 until revenue sharing is supported.
    pub protocol_bps: u16,
}

impl LookData {
    /// Accepts only the v1 layout.
    pub fn load(bytes: &[u8]) -> Result<Self, ProgramError> {
        if bytes.len() != LOOK_DATA_V1_LEN {
            return Err(BglCartridgeError::InvalidLookData.into());
        }
        let data = Self::try_from_slice(bytes).map_err(|_| BglCartridgeError::InvalidLookData)?;
        if data.version != 1 {
            return Err(BglCartridgeError::InvalidLookData.into());
        }
        Ok(data)
    }
}

/// Reads the look's `LookData` from its LinkedAppData. The look must be a Core
/// collection; the caller still verifies the PDA where it matters.
pub fn read_look_data(look: &AccountInfo) -> Result<LookData, ProgramError> {
    assert_owned_by(look, &mpl_core::ID, BglCartridgeError::InvalidLookData)?;
    let (offset, length) = fetch_external_plugin_adapter_data_info::<BaseCollectionV1>(
        look,
        None,
        &ExternalPluginAdapterKey::DataSection(LinkedDataKey::LinkedAppData(
            PluginAuthority::UpdateAuthority,
        )),
    )?;
    LookData::load(&look.try_borrow_data()?[offset..offset + length])
}

/// Look ids are `[a-z0-9-]{1,32}`.
pub fn is_look_id(s: &str) -> bool {
    (1..=32).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The mpl-core Execute asset signer PDA for `cartridge`.
pub fn find_asset_signer(cartridge: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[b"mpl-core-execute", cartridge.as_ref()], &mpl_core::ID).0
}

/// The look collection PDA for `game`, `creator` and `look_id`. The creator is a
/// seed so nobody can squat another creator's look id.
pub fn look_pda(game: &Pubkey, creator: &Pubkey, look_id: &str) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[
            LOOK_PREFIX,
            game.as_ref(),
            creator.as_ref(),
            look_id.as_bytes(),
        ],
        &crate::ID,
    )
}

/// Only USDC is accepted as a payment mint.
pub fn validate_payment(mint: &Pubkey) -> ProgramResult {
    if !cmp_pubkeys(mint, &USDC_MINT) {
        return Err(BglCartridgeError::InvalidPaymentMint.into());
    }
    Ok(())
}

/// How a price is collected. The only kind is a transfer to the payee. The
/// stored `price_type: u8` and the borsh tag in instruction args are both 0.
#[repr(C)]
#[derive(BorshSerialize, BorshDeserialize, PartialEq, Eq, Debug, Copy, Clone, ShankType)]
pub enum PriceType {
    Transfer,
}

impl TryFrom<u8> for PriceType {
    type Error = ();

    /// Any stored value other than 0 is not a valid price type.
    fn try_from(value: u8) -> Result<Self, ()> {
        match value {
            0 => Ok(PriceType::Transfer),
            _ => Err(()),
        }
    }
}

/// What a machine's AppData holds: the key of the cabinet that may play the
/// machine's cartridges.
#[repr(C)]
#[derive(BorshSerialize, BorshDeserialize, PartialEq, Eq, Debug, Copy, Clone, ShankType)]
pub struct MachineData {
    pub version: u8,
    /// The cabinet's device key. The all-zero key means no operator.
    pub operator: Pubkey,
}

impl MachineData {
    pub fn new(operator: Pubkey) -> Self {
        Self {
            version: 1,
            operator,
        }
    }
}

/// Decodes a cartridge's link slot: the machine it is inserted into, if any.
///
/// The slot is empty when it has no bytes. It is also empty when it holds the
/// cartridge's own key: the retired `InsertCartridgeV1` wrote that by mistake,
/// and a cartridge is never a machine.
pub fn cartridge_link(bytes: &[u8], cartridge: &Pubkey) -> Result<Option<Pubkey>, ProgramError> {
    if bytes.is_empty() {
        return Ok(None);
    }
    let key: [u8; 32] = bytes
        .try_into()
        .map_err(|_| BglCartridgeError::InvalidCartridgeLink)?;
    let machine = Pubkey::new_from_array(key);
    if machine == *cartridge {
        return Ok(None);
    }
    Ok(Some(machine))
}

/// Reads a cartridge's link slot from its LinkedAppData. A cartridge that was
/// never inserted has no data section yet, which reads as empty.
pub fn read_cartridge_link(cartridge: &AccountInfo) -> Result<Option<Pubkey>, ProgramError> {
    assert_owned_by(
        cartridge,
        &mpl_core::ID,
        BglCartridgeError::DeserializationError,
    )?;
    let info = fetch_external_plugin_adapter_data_info::<BaseAssetV1>(
        cartridge,
        None,
        &ExternalPluginAdapterKey::DataSection(LinkedDataKey::LinkedAppData(
            PluginAuthority::UpdateAuthority,
        )),
    );
    let (offset, length) = match info {
        Ok(found) => found,
        // mpl-core 0.12.1 surfaces "no such data section" as a `std::io::Error`
        // built from `MplCoreError::ExternalPluginAdapterNotFound.to_string()`,
        // so matching on that text is the only signal available. An mpl-core
        // upgrade must re-verify it: if the text changes, this arm stops
        // matching and inserting a never-inserted cartridge fails closed.
        Err(e) if e.to_string() == MplCoreError::ExternalPluginAdapterNotFound.to_string() => {
            return Ok(None)
        }
        Err(e) => return Err(e.into()),
    };
    let data = cartridge.try_borrow_data()?;
    let slot = offset
        .checked_add(length)
        .and_then(|end| data.get(offset..end))
        .ok_or(BglCartridgeError::InvalidCartridgeLink)?;
    cartridge_link(slot, cartridge.key)
}

#[repr(C)]
#[derive(BorshSerialize, BorshDeserialize, PartialEq, Eq, Debug, Copy, Clone, ShankType)]
pub struct CartridgeData {
    pub version: u8,
    #[idl_type(Source)]
    pub source: u8,
}

#[repr(C)]
#[derive(BorshSerialize, BorshDeserialize, PartialEq, Eq, Debug, Copy, Clone, ShankType)]
pub enum Source {
    Unknown,
    Crypto,
    Stripe,
}

impl From<u8> for Source {
    fn from(value: u8) -> Self {
        match value {
            0 => Source::Unknown,
            1 => Source::Crypto,
            2 => Source::Stripe,
            _ => panic!("Invalid source"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn machine_data_is_33_bytes_version_1() {
        let operator = Pubkey::new_unique();
        let bytes = borsh::to_vec(&MachineData::new(operator)).unwrap();
        assert_eq!(bytes.len(), MACHINE_DATA_V1_LEN);
        assert_eq!(bytes[0], 1);
        assert_eq!(&bytes[1..], operator.as_ref());
    }

    #[test]
    fn empty_link_slot_reads_as_none() {
        let cartridge = Pubkey::new_unique();
        assert_eq!(cartridge_link(&[], &cartridge).unwrap(), None);
    }

    #[test]
    fn link_slot_holding_a_machine_reads_as_that_machine() {
        let cartridge = Pubkey::new_unique();
        let machine = Pubkey::new_unique();
        assert_eq!(
            cartridge_link(machine.as_ref(), &cartridge).unwrap(),
            Some(machine)
        );
    }

    #[test]
    fn link_slot_holding_the_cartridge_itself_reads_as_none() {
        let cartridge = Pubkey::new_unique();
        assert_eq!(
            cartridge_link(cartridge.as_ref(), &cartridge).unwrap(),
            None
        );
    }

    #[test]
    fn link_slot_of_another_length_is_rejected() {
        let cartridge = Pubkey::new_unique();
        assert_eq!(
            cartridge_link(&[7u8; 31], &cartridge).unwrap_err(),
            BglCartridgeError::InvalidCartridgeLink.into()
        );
    }

    fn v0_bytes(price_type: u8, price: u64, publisher: Pubkey) -> Vec<u8> {
        let mut out = vec![0u8, price_type];
        out.extend_from_slice(&price.to_le_bytes());
        out.extend_from_slice(publisher.as_ref());
        out
    }

    #[test]
    fn v0_data_is_rejected() {
        let bytes = v0_bytes(0, 50_000_000_000, Pubkey::new_unique());
        assert_eq!(bytes.len(), 42);
        assert_eq!(
            GameCollectionData::load(&bytes),
            Err(BglCartridgeError::InvalidGameData.into())
        );
    }

    #[test]
    fn v1_data_round_trips() {
        let data = GameCollectionData {
            version: 1,
            price_type: PriceType::Transfer as u8,
            price: 2_990_000,
            publisher: Pubkey::new_unique(),
            payment_mint: USDC_MINT,
        };
        let bytes = borsh::to_vec(&data).unwrap();
        assert_eq!(bytes.len(), GAME_DATA_V1_LEN);
        assert_eq!(GameCollectionData::load(&bytes).unwrap(), data);
    }

    #[test]
    fn unknown_layouts_are_rejected() {
        let mut v1 = borsh::to_vec(&GameCollectionData {
            version: 1,
            price_type: 0,
            price: 1,
            publisher: Pubkey::new_unique(),
            payment_mint: USDC_MINT,
        })
        .unwrap();
        v1[0] = 2;
        assert!(GameCollectionData::load(&v1).is_err());
        assert!(GameCollectionData::load(&[0u8; 10]).is_err());
    }

    #[test]
    fn payment_rules() {
        assert!(validate_payment(&USDC_MINT).is_ok());
        let retired_token = pubkey!("BQDMYwgnWr9UBcUCvLX67yXriTVe1bkPEiTQ1TzKpump");
        for mint in [retired_token, Pubkey::new_unique(), Pubkey::default()] {
            assert_eq!(
                validate_payment(&mint),
                Err(BglCartridgeError::InvalidPaymentMint.into())
            );
        }
    }

    #[test]
    fn price_type_accepts_only_transfer() {
        assert_eq!(PriceType::try_from(0u8), Ok(PriceType::Transfer));
        assert!(PriceType::try_from(1u8).is_err());
        assert!(PriceType::try_from(255u8).is_err());
        assert_eq!(borsh::to_vec(&PriceType::Transfer).unwrap(), vec![0]);
        assert!(PriceType::try_from_slice(&[1]).is_err());
    }

    fn sample_look() -> LookData {
        LookData {
            version: 1,
            game: Pubkey::new_unique(),
            creator: Pubkey::new_unique(),
            price_type: PriceType::Transfer as u8,
            price: 1_500_000,
            payment_mint: USDC_MINT,
            content_hash: [7u8; 32],
            look_version: 3,
            schema: 1,
            publisher_bps: 0,
            protocol_bps: 0,
        }
    }

    #[test]
    fn look_data_round_trips() {
        let look = sample_look();
        let bytes = borsh::to_vec(&look).unwrap();
        assert_eq!(bytes.len(), LOOK_DATA_V1_LEN);
        assert_eq!(LookData::load(&bytes).unwrap(), look);
    }

    #[test]
    fn look_data_rejects_other_layouts() {
        let invalid: ProgramError = BglCartridgeError::InvalidLookData.into();
        let mut bytes = borsh::to_vec(&sample_look()).unwrap();
        assert_eq!(LookData::load(&bytes[..146]), Err(invalid.clone()));
        let mut long = bytes.clone();
        long.push(0);
        assert_eq!(LookData::load(&long), Err(invalid.clone()));
        bytes[0] = 2;
        assert_eq!(LookData::load(&bytes), Err(invalid));
    }

    #[test]
    fn look_id_rule() {
        for ok in ["fizzix", "fae-wilds", "a", &"a".repeat(32)] {
            assert!(is_look_id(ok), "{ok} should be valid");
        }
        for bad in [
            "",
            &"a".repeat(33),
            "Fizzix",
            "fizz_ix",
            "fizz ix",
            "fizz.ix",
        ] {
            assert!(!is_look_id(bad), "{bad} should be invalid");
        }
    }

    #[test]
    fn asset_signer_matches_mpl_core() {
        let k = Pubkey::new_unique();
        assert_eq!(
            find_asset_signer(&k),
            Pubkey::find_program_address(&[b"mpl-core-execute", k.as_ref()], &mpl_core::ID).0
        );
    }
}
