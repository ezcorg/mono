// SPDX-License-Identifier: AGPL-3.0-only
//! An application's key: what a daemon knows a native application by.
//!
//! Two algorithms. Ed25519 is what every application had first, and the only
//! key an iroh endpoint can have (there, the application key is its node key).
//! SLH-DSA-SHA2-128f (FIPS 205) is hash-based and post-quantum: the `f`
//! parameter set, fast to sign, since an application signs on every socket
//! it opens (`s`, which plugin signatures use, makes a signature half the
//! size in some twenty times as long: a sixth of a second here). A daemon
//! accepts either, and an application moves from one key to another without
//! losing what it holds by proving the old key and then calling
//! `applications.rekey` with the new one ([`crate::Session::moving_from`]).
//!
//! **Text.** An Ed25519 key is its 32 bytes in unpadded base64url (43
//! characters), as before there was a second algorithm, so a stored
//! registration and a configured key read as they always have. Any other key
//! names its algorithm first: `slh-dsa-sha2-128f:<base64url of its 32 bytes>`.
//!
//! **Signatures** are over `domain ‖ parts…`, whatever the algorithm (FIPS
//! 205's pure form with an empty context, hedged with fresh randomness), so a
//! protocol names one message for both. An SLH-DSA signature is 17,088
//! bytes and takes some milliseconds to make, and under one to check: async
//! code signs with [`sign_off_thread`], which keeps that off the runtime's
//! threads.

use std::fmt;
use std::str::FromStr;
use std::sync::Arc;

use anyhow::Context as _;
use base64::Engine as _;
use sha2::{Digest as _, Sha256};
use slh_dsa::Sha2_128f;

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::URL_SAFE_NO_PAD;

/// What an SLH-DSA-SHA2-128f key's text, and its secret's, start with.
const SLH_DSA_PREFIX: &str = "slh-dsa-sha2-128f:";

/// SLH-DSA-SHA2-128f's `n`: the length of its seeds, and of the randomness a
/// hedged signature takes.
const SLH_DSA_N: usize = 16;

/// An application key's algorithm.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Algorithm {
    /// Ed25519 (RFC 8032).
    Ed25519,
    /// SLH-DSA-SHA2-128f (FIPS 205): post-quantum.
    SlhDsaSha2_128f,
}

impl fmt::Display for Algorithm {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Algorithm::Ed25519 => "Ed25519",
            Algorithm::SlhDsaSha2_128f => "SLH-DSA-SHA2-128f",
        })
    }
}

/// An application key that does not parse.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyError(String);

impl fmt::Display for KeyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for KeyError {}

/// An application's public key.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum ApplicationKey {
    /// An Ed25519 key.
    Ed25519(ezcap::PublicKey),
    /// An SLH-DSA-SHA2-128f key: `PK.seed ‖ PK.root`.
    SlhDsaSha2_128f([u8; 32]),
}

impl ApplicationKey {
    /// Its algorithm.
    pub fn algorithm(&self) -> Algorithm {
        match self {
            ApplicationKey::Ed25519(_) => Algorithm::Ed25519,
            ApplicationKey::SlhDsaSha2_128f(_) => Algorithm::SlhDsaSha2_128f,
        }
    }

    /// The Ed25519 key this is, if it is one: the only kind an iroh
    /// endpoint's node key can be.
    pub fn as_ed25519(&self) -> Option<&ezcap::PublicKey> {
        match self {
            ApplicationKey::Ed25519(key) => Some(key),
            ApplicationKey::SlhDsaSha2_128f(_) => None,
        }
    }

    /// Its fingerprint, as both sides print it for a person to compare: the
    /// first eight bytes of a SHA-256, in four groups. An Ed25519 key's is
    /// of its 32 bytes, as it always was; any other key's is of its text's
    /// algorithm prefix and its bytes, so one algorithm's key never shares a
    /// fingerprint with another's of the same bytes.
    pub fn fingerprint(&self) -> String {
        match self {
            ApplicationKey::Ed25519(key) => crate::session::fingerprint(key),
            ApplicationKey::SlhDsaSha2_128f(bytes) => {
                let mut digest = Sha256::new();
                digest.update(SLH_DSA_PREFIX.as_bytes());
                digest.update(bytes);
                crate::session::grouped(&digest.finalize())
            }
        }
    }

    /// Whether `signature` is this key's over `domain ‖ parts…` (see
    /// [`ApplicationKeypair::sign_message`]).
    pub fn verify_message(&self, domain: &[u8], parts: &[&[u8]], signature: &[u8]) -> bool {
        match self {
            ApplicationKey::Ed25519(key) => key.verify_message(domain, parts, signature),
            ApplicationKey::SlhDsaSha2_128f(bytes) => {
                let Ok(key) = slh_dsa::VerifyingKey::<Sha2_128f>::try_from(&bytes[..]) else {
                    return false;
                };
                let Ok(signature) = slh_dsa::Signature::<Sha2_128f>::try_from(signature) else {
                    return false;
                };
                key.try_verify_with_context(&message(domain, parts), &[], &signature)
                    .is_ok()
            }
        }
    }
}

impl From<ezcap::PublicKey> for ApplicationKey {
    fn from(key: ezcap::PublicKey) -> Self {
        ApplicationKey::Ed25519(key)
    }
}

impl From<&ezcap::PublicKey> for ApplicationKey {
    fn from(key: &ezcap::PublicKey) -> Self {
        ApplicationKey::Ed25519(*key)
    }
}

impl From<&ApplicationKey> for ApplicationKey {
    fn from(key: &ApplicationKey) -> Self {
        *key
    }
}

impl fmt::Display for ApplicationKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ApplicationKey::Ed25519(key) => write!(f, "{key}"),
            ApplicationKey::SlhDsaSha2_128f(bytes) => {
                write!(f, "{SLH_DSA_PREFIX}{}", B64.encode(bytes))
            }
        }
    }
}

impl fmt::Debug for ApplicationKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "ApplicationKey({self})")
    }
}

impl FromStr for ApplicationKey {
    type Err = KeyError;
    fn from_str(s: &str) -> Result<Self, KeyError> {
        let s = s.trim();
        if let Some(rest) = s.strip_prefix(SLH_DSA_PREFIX) {
            let bytes = B64
                .decode(rest)
                .map_err(|e| KeyError(format!("an SLH-DSA-SHA2-128f key: {e}")))?;
            let bytes: [u8; 32] = bytes
                .try_into()
                .map_err(|_| KeyError("an SLH-DSA-SHA2-128f key is 32 bytes".into()))?;
            return Ok(ApplicationKey::SlhDsaSha2_128f(bytes));
        }
        if let Some((algorithm, _)) = s.split_once(':') {
            return Err(KeyError(format!(
                "`{algorithm}` is not an algorithm an application key may be: an Ed25519 key is \
                 written bare, an SLH-DSA one `{SLH_DSA_PREFIX}…`"
            )));
        }
        s.parse::<ezcap::PublicKey>()
            .map(ApplicationKey::Ed25519)
            .map_err(|e| KeyError(e.to_string()))
    }
}

impl serde::Serialize for ApplicationKey {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

impl<'de> serde::Deserialize<'de> for ApplicationKey {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        s.parse().map_err(serde::de::Error::custom)
    }
}

/// An application's key pair. `Debug` never prints the secret.
#[derive(Clone)]
pub enum ApplicationKeypair {
    /// An Ed25519 key pair.
    Ed25519(ezcap::Keypair),
    /// An SLH-DSA-SHA2-128f key pair (zeroed when dropped).
    SlhDsaSha2_128f(slh_dsa::SigningKey<Sha2_128f>),
}

impl ApplicationKeypair {
    /// A fresh random key of `algorithm`.
    pub fn generate(algorithm: Algorithm) -> anyhow::Result<Self> {
        match algorithm {
            Algorithm::Ed25519 => Ok(ApplicationKeypair::Ed25519(
                ezcap::Keypair::generate()
                    .map_err(|e| anyhow::anyhow!("{e}"))
                    .context("generate an Ed25519 key")?,
            )),
            Algorithm::SlhDsaSha2_128f => {
                // The key generator takes an infallible source, which panics
                // where the system has no randomness: asked first, so that is
                // an error here instead.
                let mut probe = [0u8; SLH_DSA_N];
                getrandom::fill(&mut probe)
                    .map_err(|e| anyhow::anyhow!("{e}"))
                    .context("draw from the system's randomness")?;
                Ok(ApplicationKeypair::SlhDsaSha2_128f(
                    slh_dsa::SigningKey::new(&mut getrandom::rand_core::UnwrapErr(
                        getrandom::SysRng,
                    )),
                ))
            }
        }
    }

    /// Its public half.
    pub fn public(&self) -> ApplicationKey {
        match self {
            ApplicationKeypair::Ed25519(key) => ApplicationKey::Ed25519(key.public()),
            ApplicationKeypair::SlhDsaSha2_128f(key) => {
                let verifying: &slh_dsa::VerifyingKey<Sha2_128f> = key.as_ref();
                let bytes: [u8; 32] = verifying
                    .to_vec()
                    .try_into()
                    .expect("an SLH-DSA-SHA2-128f public key is 32 bytes");
                ApplicationKey::SlhDsaSha2_128f(bytes)
            }
        }
    }

    /// The Ed25519 key pair this is, if it is one: what an iroh endpoint
    /// takes as its node key.
    pub fn as_ed25519(&self) -> Option<&ezcap::Keypair> {
        match self {
            ApplicationKeypair::Ed25519(key) => Some(key),
            ApplicationKeypair::SlhDsaSha2_128f(_) => None,
        }
    }

    /// Sign `domain ‖ parts…`. The domain keeps a signature made for one
    /// step of a protocol from being valid for another. An SLH-DSA
    /// signature takes some milliseconds: see [`sign_off_thread`].
    pub fn sign_message(&self, domain: &[u8], parts: &[&[u8]]) -> anyhow::Result<Vec<u8>> {
        match self {
            ApplicationKeypair::Ed25519(key) => Ok(key.sign_message(domain, parts).to_vec()),
            ApplicationKeypair::SlhDsaSha2_128f(key) => {
                let mut hedge = [0u8; SLH_DSA_N];
                getrandom::fill(&mut hedge)
                    .map_err(|e| anyhow::anyhow!("{e}"))
                    .context("draw a signature's randomness")?;
                let signature = key
                    .try_sign_with_context(&message(domain, parts), &[], Some(&hedge))
                    .map_err(|e| anyhow::anyhow!("{e}"))
                    .context("sign with the SLH-DSA key")?;
                Ok(signature.to_vec())
            }
        }
    }

    /// The secret, as text for a file only its owner reads: an Ed25519
    /// key's 32-byte seed as 64 hex digits; an SLH-DSA key's 64 bytes
    /// (`SK.seed ‖ SK.prf ‖ PK.seed ‖ PK.root`, FIPS 205) as 128, after its
    /// algorithm prefix.
    pub fn to_secret_text(&self) -> String {
        match self {
            ApplicationKeypair::Ed25519(key) => hex(&key.to_bytes()),
            ApplicationKeypair::SlhDsaSha2_128f(key) => {
                format!("{SLH_DSA_PREFIX}{}", hex(&key.to_vec()))
            }
        }
    }

    /// Read [`ApplicationKeypair::to_secret_text`]'s text. An SLH-DSA key's
    /// public half is derived again from its seeds and must be the one
    /// written, so a damaged file is refused here rather than signing what
    /// no daemon verifies.
    pub fn from_secret_text(text: &str) -> anyhow::Result<Self> {
        let text = text.trim();
        if let Some(rest) = text.strip_prefix(SLH_DSA_PREFIX) {
            let bytes = unhex(rest)
                .filter(|b| b.len() == 4 * SLH_DSA_N)
                .context("an SLH-DSA-SHA2-128f secret is 128 hex digits after its prefix")?;
            let (seeds, _) = bytes.split_at(3 * SLH_DSA_N);
            let (sk_seed, rest) = seeds.split_at(SLH_DSA_N);
            let (sk_prf, pk_seed) = rest.split_at(SLH_DSA_N);
            let key =
                slh_dsa::SigningKey::<Sha2_128f>::slh_keygen_internal(sk_seed, sk_prf, pk_seed);
            anyhow::ensure!(
                key.to_vec() == bytes,
                "the SLH-DSA key's public half is not the one its seeds make: the key is damaged"
            );
            return Ok(ApplicationKeypair::SlhDsaSha2_128f(key));
        }
        let seed: [u8; 32] = unhex(text)
            .and_then(|b| b.try_into().ok())
            .context("an Ed25519 secret is 64 hex digits")?;
        Ok(ApplicationKeypair::Ed25519(ezcap::Keypair::from_bytes(
            &seed,
        )))
    }
}

impl From<ezcap::Keypair> for ApplicationKeypair {
    fn from(key: ezcap::Keypair) -> Self {
        ApplicationKeypair::Ed25519(key)
    }
}

impl From<&ezcap::Keypair> for ApplicationKeypair {
    fn from(key: &ezcap::Keypair) -> Self {
        ApplicationKeypair::Ed25519(key.clone())
    }
}

impl From<&ApplicationKeypair> for ApplicationKeypair {
    fn from(key: &ApplicationKeypair) -> Self {
        key.clone()
    }
}

impl fmt::Debug for ApplicationKeypair {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "ApplicationKeypair({})", self.public())
    }
}

/// [`ApplicationKeypair::sign_message`] from async code: an SLH-DSA key signs
/// on the runtime's blocking pool (milliseconds of hashing would stall every
/// task on a worker thread), an Ed25519 key in place.
pub async fn sign_off_thread(
    key: &Arc<ApplicationKeypair>,
    domain: &'static [u8],
    parts: Vec<Vec<u8>>,
) -> anyhow::Result<Vec<u8>> {
    let sign = |key: &ApplicationKeypair, parts: &[Vec<u8>]| {
        let parts: Vec<&[u8]> = parts.iter().map(Vec::as_slice).collect();
        key.sign_message(domain, &parts)
    };
    match key.as_ref() {
        ApplicationKeypair::Ed25519(_) => sign(key, &parts),
        ApplicationKeypair::SlhDsaSha2_128f(_) => {
            let key = Arc::clone(key);
            tokio::task::spawn_blocking(move || sign(&key, &parts))
                .await
                .context("sign on the blocking pool")?
        }
    }
}

fn message(domain: &[u8], parts: &[&[u8]]) -> Vec<u8> {
    let mut message = domain.to_vec();
    for part in parts {
        message.extend_from_slice(part);
    }
    message
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.is_ascii() {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const DOMAIN: &[u8] = b"icanhaz-test-v1";

    fn both() -> [ApplicationKeypair; 2] {
        [
            ApplicationKeypair::generate(Algorithm::Ed25519).expect("a key"),
            ApplicationKeypair::generate(Algorithm::SlhDsaSha2_128f).expect("a key"),
        ]
    }

    #[test]
    fn each_algorithm_verifies_only_its_own_signature_over_its_own_message() {
        let [ed, slh] = both();
        for (key, other) in [(&ed, &slh), (&slh, &ed)] {
            let signature = key
                .sign_message(DOMAIN, &[b"name", b"nonce"])
                .expect("signed");
            let public = key.public();
            assert!(public.verify_message(DOMAIN, &[b"name", b"nonce"], &signature));
            // The same bytes split elsewhere are the same message.
            assert!(public.verify_message(DOMAIN, &[b"nam", b"enonce"], &signature));
            assert!(!public.verify_message(b"icanhaz-test-v2", &[b"name", b"nonce"], &signature));
            assert!(!public.verify_message(DOMAIN, &[b"name", b"nonc3"], &signature));
            assert!(!other
                .public()
                .verify_message(DOMAIN, &[b"name", b"nonce"], &signature));
            let mut flipped = signature.clone();
            *flipped.last_mut().expect("bytes") ^= 1;
            assert!(!public.verify_message(DOMAIN, &[b"name", b"nonce"], &flipped));
            assert!(!public.verify_message(DOMAIN, &[b"name", b"nonce"], &signature[1..]));
        }
        assert_eq!(slh.sign_message(DOMAIN, &[]).expect("signed").len(), 17_088);
    }

    #[test]
    fn a_key_reads_back_from_its_text_and_an_ed25519_key_is_written_as_before() {
        let [ed, slh] = both();
        let ed_public = ed.public();
        let bare = ed.as_ed25519().expect("Ed25519").public().to_string();
        assert_eq!(
            ed_public.to_string(),
            bare,
            "an Ed25519 key's text is unchanged"
        );
        assert_eq!(bare.parse::<ApplicationKey>(), Ok(ed_public));
        let text = slh.public().to_string();
        assert!(text.starts_with("slh-dsa-sha2-128f:"), "{text}");
        assert_eq!(text.parse::<ApplicationKey>(), Ok(slh.public()));
        let json = serde_json::to_string(&slh.public()).expect("encoded");
        assert_eq!(
            serde_json::from_str::<ApplicationKey>(&json).expect("decoded"),
            slh.public()
        );
        assert!("ml-dsa-65:AAAA".parse::<ApplicationKey>().is_err());
        assert!("slh-dsa-sha2-128f:AAAA".parse::<ApplicationKey>().is_err());
        // Two algorithms' keys of the same 32 bytes are two fingerprints.
        let bytes = *ed.as_ed25519().expect("Ed25519").public().as_bytes();
        assert_ne!(
            ApplicationKey::Ed25519(ezcap::PublicKey::from_bytes(bytes)).fingerprint(),
            ApplicationKey::SlhDsaSha2_128f(bytes).fingerprint()
        );
        assert_eq!(
            ed_public.fingerprint(),
            crate::session::fingerprint(&ed.as_ed25519().expect("Ed25519").public())
        );
    }

    #[test]
    fn a_secret_reads_back_from_its_text_and_a_damaged_one_is_refused() {
        let [ed, slh] = both();
        for key in [&ed, &slh] {
            let text = key.to_secret_text();
            let back = ApplicationKeypair::from_secret_text(&text).expect("read back");
            assert_eq!(back.public(), key.public());
        }
        assert_eq!(
            ed.to_secret_text().len(),
            64,
            "an Ed25519 secret is 64 hex digits, as it always was"
        );
        let mut damaged = slh.to_secret_text();
        let last = damaged.pop().expect("a digit");
        damaged.push(if last == '0' { '1' } else { '0' });
        let err = ApplicationKeypair::from_secret_text(&damaged).expect_err("refused");
        assert!(format!("{err:#}").contains("damaged"), "{err:#}");
        assert!(ApplicationKeypair::from_secret_text("not hex").is_err());
        assert!(format!("{slh:?}").contains("slh-dsa-sha2-128f:"));
        assert!(!format!("{slh:?}").contains(&slh.to_secret_text()[18..]));
    }

    #[tokio::test]
    async fn signing_off_the_runtime_makes_the_same_kind_of_signature() {
        let [ed, slh] = both();
        for key in [ed, slh] {
            let key = Arc::new(key);
            let signature = sign_off_thread(&key, DOMAIN, vec![b"a".to_vec(), b"b".to_vec()])
                .await
                .expect("signed");
            assert!(key.public().verify_message(DOMAIN, &[b"ab"], &signature));
        }
    }
}
