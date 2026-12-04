use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use serde::{Deserialize, Serialize};

pub const FS_READ_CAPABILITY: &str = "fs-read";
pub const TEST_SIGNING_KEY_BYTES: [u8; 32] = [7u8; 32];
pub const TEST_VERIFYING_KEY_BYTES: [u8; 32] = [
    234, 74, 108, 99, 226, 156, 82, 10, 190, 245, 80, 123, 19, 46, 197, 249, 149, 71, 118, 174,
    190, 190, 123, 146, 66, 30, 234, 105, 20, 70, 210, 44,
];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PluginCapabilityDeclaration {
    pub capability: String,
    pub scope: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PluginDeclaredLimits {
    pub fuel: u64,
    pub memory: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PluginManifestPayload {
    pub artifact_sha256: String,
    pub plugin_id: String,
    pub version: String,
    pub capabilities_declaradas: Vec<PluginCapabilityDeclaration>,
    pub limits: PluginDeclaredLimits,
    pub expiry_epoch: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PluginManifest {
    pub artifact_sha256: String,
    pub plugin_id: String,
    pub version: String,
    pub capabilities_declaradas: Vec<PluginCapabilityDeclaration>,
    pub limits: PluginDeclaredLimits,
    pub expiry_epoch: u64,
    pub signature: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ManifestValidationError {
    MalformedJson,
    InvalidArtifactHash,
    InvalidSignatureEncoding,
    InvalidSignature,
    Expired,
    EmptyPluginId,
    EmptyVersion,
    UnknownCapability(String),
    MissingFsReadScope,
    EmptyFsReadScope,
    NonAbsoluteFsReadScope,
    InvalidLimits,
}

impl PluginManifest {
    pub fn payload(&self) -> PluginManifestPayload {
        PluginManifestPayload {
            artifact_sha256: self.artifact_sha256.clone(),
            plugin_id: self.plugin_id.clone(),
            version: self.version.clone(),
            capabilities_declaradas: self.capabilities_declaradas.clone(),
            limits: self.limits.clone(),
            expiry_epoch: self.expiry_epoch,
        }
    }

    pub fn parse(json: &str) -> Result<Self, ManifestValidationError> {
        serde_json::from_str(json).map_err(|_| ManifestValidationError::MalformedJson)
    }

    pub fn validate_structure(&self, now_epoch: u64) -> Result<(), ManifestValidationError> {
        if self.artifact_sha256.len() != 64
            || !self
                .artifact_sha256
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(ManifestValidationError::InvalidArtifactHash);
        }
        if self.signature.len() != 128
            || !self.signature.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(ManifestValidationError::InvalidSignatureEncoding);
        }
        if self.expiry_epoch <= now_epoch {
            return Err(ManifestValidationError::Expired);
        }
        if self.plugin_id.trim().is_empty() {
            return Err(ManifestValidationError::EmptyPluginId);
        }
        if self.version.trim().is_empty() {
            return Err(ManifestValidationError::EmptyVersion);
        }
        if self.limits.fuel == 0 || self.limits.memory == 0 {
            return Err(ManifestValidationError::InvalidLimits);
        }
        for declaration in &self.capabilities_declaradas {
            if declaration.capability != FS_READ_CAPABILITY {
                return Err(ManifestValidationError::UnknownCapability(
                    declaration.capability.clone(),
                ));
            }
            let Some(scope) = declaration.scope.as_deref() else {
                return Err(ManifestValidationError::MissingFsReadScope);
            };
            if scope.is_empty() {
                return Err(ManifestValidationError::EmptyFsReadScope);
            }
            if !std::path::Path::new(scope).is_absolute() {
                return Err(ManifestValidationError::NonAbsoluteFsReadScope);
            }
        }
        Ok(())
    }

    pub fn canonical_payload_bytes(&self) -> Vec<u8> {
        serde_json::to_vec(&self.payload()).expect("manifest payload serialization is total")
    }

    pub fn verify_signature(
        &self,
        verifying_key_bytes: &[u8; 32],
    ) -> Result<(), ManifestValidationError> {
        self.validate_structure(0)?;
        let signature_bytes = hex::decode(&self.signature)
            .map_err(|_| ManifestValidationError::InvalidSignatureEncoding)?;
        let signature_bytes: [u8; 64] = signature_bytes
            .try_into()
            .map_err(|_| ManifestValidationError::InvalidSignatureEncoding)?;
        let signature = Signature::from_bytes(&signature_bytes);
        let key = VerifyingKey::from_bytes(verifying_key_bytes)
            .map_err(|_| ManifestValidationError::InvalidSignature)?;
        key.verify_strict(&self.canonical_payload_bytes(), &signature)
            .map_err(|_| ManifestValidationError::InvalidSignature)
    }

    pub fn fs_read_scope(&self) -> Option<&str> {
        self.capabilities_declaradas
            .iter()
            .find(|declaration| declaration.capability == FS_READ_CAPABILITY)
            .and_then(|declaration| declaration.scope.as_deref())
    }
}

pub fn verifying_key_bytes_for_signing_key(signing_key_bytes: &[u8; 32]) -> [u8; 32] {
    SigningKey::from_bytes(signing_key_bytes)
        .verifying_key()
        .to_bytes()
}

pub fn sign_payload_with_key(
    payload: &PluginManifestPayload,
    signing_key_bytes: &[u8; 32],
) -> String {
    let key = SigningKey::from_bytes(signing_key_bytes);
    let bytes = serde_json::to_vec(payload).expect("manifest payload serialization is total");
    hex::encode(key.sign(&bytes).to_bytes())
}

pub fn sign_test_payload(payload: &PluginManifestPayload) -> String {
    let key = SigningKey::from_bytes(&TEST_SIGNING_KEY_BYTES);
    let bytes = serde_json::to_vec(payload).expect("manifest payload serialization is total");
    hex::encode(key.sign(&bytes).to_bytes())
}

pub fn signed_test_manifest(payload: PluginManifestPayload) -> PluginManifest {
    let signature = sign_test_payload(&payload);
    PluginManifest {
        artifact_sha256: payload.artifact_sha256,
        plugin_id: payload.plugin_id,
        version: payload.version,
        capabilities_declaradas: payload.capabilities_declaradas,
        limits: payload.limits,
        expiry_epoch: payload.expiry_epoch,
        signature,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload() -> PluginManifestPayload {
        PluginManifestPayload {
            artifact_sha256: "a".repeat(64),
            plugin_id: "fixture".into(),
            version: "1.0.0".into(),
            capabilities_declaradas: vec![PluginCapabilityDeclaration {
                capability: FS_READ_CAPABILITY.into(),
                scope: Some("/tmp".into()),
            }],
            limits: PluginDeclaredLimits {
                fuel: 1_000,
                memory: 1024,
            },
            expiry_epoch: 4_102_444_800,
        }
    }

    #[test]
    fn signed_manifest_verifies() {
        let manifest = signed_test_manifest(payload());
        manifest.validate_structure(1).unwrap();
        manifest
            .verify_signature(&TEST_VERIFYING_KEY_BYTES)
            .unwrap();
    }

    #[test]
    fn rejects_negative_manifest_cases() {
        let mut malformed = signed_test_manifest(payload());
        malformed.capabilities_declaradas[0].capability = "net".into();
        assert_eq!(
            malformed.validate_structure(1),
            Err(ManifestValidationError::UnknownCapability("net".into()))
        );
        let mut expired = signed_test_manifest(payload());
        expired.expiry_epoch = 1;
        assert_eq!(
            expired.validate_structure(2),
            Err(ManifestValidationError::Expired)
        );
        let mut empty_scope = signed_test_manifest(payload());
        empty_scope.capabilities_declaradas[0].scope = Some(String::new());
        assert_eq!(
            empty_scope.validate_structure(1),
            Err(ManifestValidationError::EmptyFsReadScope)
        );
        let mut bad_signature = signed_test_manifest(payload());
        bad_signature.signature.replace_range(0..2, "00");
        assert_eq!(
            bad_signature.verify_signature(&TEST_VERIFYING_KEY_BYTES),
            Err(ManifestValidationError::InvalidSignature)
        );
    }

    #[test]
    fn deny_unknown_manifest_fields() {
        let json = format!(
            "{},\"unexpected\":1}}",
            serde_json::to_string(&signed_test_manifest(payload()))
                .unwrap()
                .trim_end_matches('}')
        );
        assert_eq!(
            PluginManifest::parse(&json),
            Err(ManifestValidationError::MalformedJson)
        );
    }
}
