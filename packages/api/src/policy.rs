// Who may call each role-gated endpoint: the one table, any-of. Narrow an action here and in the spec table.
// spec: docs/product-specs/api-authorization-fordefi-roles.md#policy-table
use crate::auth::Claims;
use crate::error::ApiError;

pub const STAFF_ROLE: &str = "staff";
const RISK_COUNCIL: &str = "risk_council";
const TRUSTEE: &str = "trustee";
const CASH_REPORTER: &str = "cash_reporter";
const SECURITY_AGENT: &str = "security_agent";
const INSPECTION_OPERATOR: &str = "inspection_operator";

/// Roles that come only from an email session plus Fordefi, with `staff`; never from a wallet token.
pub const SIGNING_ROLES: [&str; 5] = [
    RISK_COUNCIL,
    TRUSTEE,
    CASH_REPORTER,
    SECURITY_AGENT,
    INSPECTION_OPERATOR,
];

#[derive(Debug, Clone, Copy)]
pub enum Action {
    ReviewSubmission,
    DecideKyb,
    ReviewDocument,
    RecordBankDeposit,
    ReviewRampEvent,
    SubmitCollateral,
    LoanTransfersWrite,
    CompleteDisbursement,
    ListSubmissions,
    StaffRead,
}

impl Action {
    #[allow(clippy::match_same_arms)]
    pub const fn roles(self) -> &'static [&'static str] {
        match self {
            Self::ReviewSubmission => &[RISK_COUNCIL],
            Self::DecideKyb => &[TRUSTEE],
            Self::ReviewDocument => &[TRUSTEE],
            Self::ReviewRampEvent => &[TRUSTEE],
            Self::LoanTransfersWrite => &[TRUSTEE],
            Self::CompleteDisbursement => &[TRUSTEE],
            Self::RecordBankDeposit => &[CASH_REPORTER, TRUSTEE],
            Self::SubmitCollateral => &[SECURITY_AGENT, INSPECTION_OPERATOR, RISK_COUNCIL],
            Self::ListSubmissions => &SIGNING_ROLES,
            Self::StaffRead => &[STAFF_ROLE],
        }
    }
}

pub fn require(claims: &Claims, action: Action) -> Result<(), ApiError> {
    let roles = action.roles();
    if roles.iter().any(|r| claims.has_role(r)) {
        return Ok(());
    }
    Err(ApiError::RoleRequired(roles))
}
