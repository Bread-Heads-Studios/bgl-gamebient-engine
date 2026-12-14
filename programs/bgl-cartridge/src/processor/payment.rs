use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, program::invoke};

/// The accounts a payment step touches.
pub(crate) struct Payment<'a, 'b> {
    pub token_program: &'b AccountInfo<'a>,
    pub payer: &'b AccountInfo<'a>,
    pub payer_token_account: &'b AccountInfo<'a>,
    pub payee_token_account: &'b AccountInfo<'a>,
}

/// Transfer the payment to the payee with the payer as signer.
pub(crate) fn take_payment(p: &Payment, amount: u64) -> ProgramResult {
    invoke(
        &spl_token::instruction::transfer(
            p.token_program.key,
            p.payer_token_account.key,
            p.payee_token_account.key,
            p.payer.key,
            &[],
            amount,
        )?,
        &[
            p.payer_token_account.clone(),
            p.payee_token_account.clone(),
            p.payer.clone(),
        ],
    )
}
