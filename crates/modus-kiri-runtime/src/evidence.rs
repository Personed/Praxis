//! REV-003 evidence-image selection owned by the RuntimeManager.
//!
//! The profile is compile-time pinned repository data. A missing or malformed
//! OCI digest is a typed failure; the runtime never substitutes a symbolic or
//! mutable image reference.

use crate::RuntimeManagerError;
use serde::Deserialize;

const PROFILE_JSON: &str =
    include_str!("../../../docs/super-reviewer/rev003-evidence-profile.json");

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct EvidenceProfile {
    praxis_evidence_image: PraxisEvidenceImage,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct PraxisEvidenceImage {
    base_digest_pinned: bool,
    agent_browser: String,
    user: String,
    network_policy_candidates: Vec<String>,
    evidence_output: String,
    oci_image_digest: String,
    oci_image_repository: String,
    oci_image_reference: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EvidenceImageSelection {
    pub reference: String,
    pub digest: String,
    pub agent_browser: String,
    pub user: String,
    pub evidence_output: String,
}

fn error(code: &'static str, message: impl Into<String>) -> RuntimeManagerError {
    RuntimeManagerError {
        code,
        message: message.into(),
    }
}

fn valid_digest(digest: &str) -> bool {
    digest.len() == 71
        && digest.starts_with("sha256:")
        && digest[7..]
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

/// Selects the exact REV-003 evidence image. Publication/build smoke are not
/// capability proof, but they are sufficient to prepare the exact image that
/// later executable browser/media probes must use. There is no fallback image.
pub fn selected_rev003_evidence_image() -> Result<EvidenceImageSelection, RuntimeManagerError> {
    let profile: EvidenceProfile = serde_json::from_str(PROFILE_JSON).map_err(|parse_error| {
        error(
            "PRX_ENV_IMAGE_UNPINNED",
            format!("invalid embedded REV-003 evidence profile: {parse_error}"),
        )
    })?;
    let image = profile.praxis_evidence_image;
    if !image.base_digest_pinned
        || image.agent_browser != "0.39.4"
        || image.user != "1000:1000"
        || image.evidence_output != "/evidence"
        || image.network_policy_candidates.is_empty()
        || image
            .network_policy_candidates
            .iter()
            .any(|policy| policy != "none" && policy != "web")
    {
        return Err(error(
            "PRX_ENV_IMAGE_UNPINNED",
            "REV-003 evidence profile does not match the pinned runtime selection contract",
        ));
    }
    if !valid_digest(&image.oci_image_digest) {
        return Err(error(
            "PRX_ENV_IMAGE_UNPINNED",
            "REV-003 evidence image has no distributable exact OCI sha256 digest",
        ));
    }
    let reference = image.oci_image_reference.ok_or_else(|| {
        error(
            "PRX_ENV_IMAGE_UNPINNED",
            "REV-003 evidence profile has no OCI image reference",
        )
    })?;
    let expected = format!("{}@{}", image.oci_image_repository, image.oci_image_digest);
    if reference != expected {
        return Err(error(
            "PRX_ENV_IMAGE_UNPINNED",
            "REV-003 evidence image reference does not pin the selected digest",
        ));
    }
    Ok(EvidenceImageSelection {
        reference,
        digest: image.oci_image_digest,
        agent_browser: image.agent_browser,
        user: image.user,
        evidence_output: image.evidence_output,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_exact_published_digest_without_mutable_reference() {
        let selected = selected_rev003_evidence_image().unwrap();
        assert_eq!(
            selected.digest,
            "sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773"
        );
        assert!(selected.reference.ends_with(&selected.digest));
        assert!(!selected.reference.contains(":latest"));
    }
}
