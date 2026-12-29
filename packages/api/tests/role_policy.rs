// spec: docs/product-specs/api-authorization-fordefi-roles.md#policy-table
use pipeline_api::auth::Claims;
use pipeline_api::error::ApiError;
use pipeline_api::policy::{require, Action, SIGNING_ROLES};

fn claims(roles: &[&str]) -> Claims {
    Claims {
        sub: "sub".to_owned(),
        account_id: uuid::Uuid::nil(),
        roles: roles.iter().map(|r| (*r).to_owned()).collect(),
        exp: 0,
        iat: 0,
    }
}

const MATRIX: [(Action, &[&str]); 10] = [
    (Action::ReviewSubmission, &["risk_council"]),
    (Action::DecideKyb, &["trustee"]),
    (Action::ReviewDocument, &["trustee"]),
    (Action::RecordBankDeposit, &["cash_reporter", "trustee"]),
    (Action::ReviewRampEvent, &["trustee"]),
    (
        Action::SubmitCollateral,
        &["security_agent", "inspection_operator", "risk_council"],
    ),
    (Action::LoanTransfersWrite, &["trustee"]),
    (Action::CompleteDisbursement, &["trustee"]),
    (Action::ListSubmissions, &SIGNING_ROLES),
    (Action::StaffRead, &["staff"]),
];

#[test]
fn each_action_accepts_its_roles_and_refuses_other_staff_roles() {
    for (action, allowed) in MATRIX {
        assert_eq!(action.roles(), allowed, "{action:?}");
        for role in allowed {
            assert!(require(&claims(&["staff", role]), action).is_ok());
        }
        for other in SIGNING_ROLES.iter().filter(|r| !allowed.contains(r)) {
            let err = require(&claims(&[other]), action).unwrap_err();
            assert!(
                matches!(err, ApiError::RoleRequired(r) if r == allowed),
                "{action:?}"
            );
        }
    }
}

#[test]
fn staff_alone_reads_but_signs_nothing() {
    for (action, _) in MATRIX {
        let ok = require(&claims(&["staff"]), action).is_ok();
        assert_eq!(ok, matches!(action, Action::StaffRead), "{action:?}");
    }
}

#[test]
fn originator_staff_session_cannot_list_all_submissions() {
    let err = require(&claims(&["staff", "originator"]), Action::ListSubmissions).unwrap_err();
    assert!(matches!(err, ApiError::RoleRequired(r) if r == SIGNING_ROLES));
}
