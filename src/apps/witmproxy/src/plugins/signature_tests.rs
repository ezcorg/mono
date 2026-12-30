// SPDX-License-Identifier: AGPL-3.0-only
//! A plugin's signature in either algorithm wasmsign2 makes keys in:
//! Ed25519, and SLH-DSA-SHA2-128s, which a quantum computer does not break.

use super::verify_signature;
use wasmsign2::{KeyPair, Module, SignatureAlgorithm};

const ALGORITHMS: [SignatureAlgorithm; 2] = [
    SignatureAlgorithm::Ed25519,
    SignatureAlgorithm::SlhDsaSha2_128s,
];

/// A module with one custom section ("x", holding "hello"): something to
/// sign, and a byte to change after.
fn module() -> Vec<u8> {
    let mut bytes = b"\0asm\x01\0\0\0".to_vec();
    bytes.extend_from_slice(&[0, 7, 1, b'x', b'h', b'e', b'l', b'l', b'o']);
    bytes
}

fn signed_by(keys: &KeyPair) -> Vec<u8> {
    let module = Module::deserialize(&mut module().as_slice()).expect("a module");
    let mut bytes = Vec::new();
    keys.sk
        .sign(module, None)
        .expect("it signs")
        .serialize(&mut bytes)
        .expect("it serializes");
    bytes
}

#[test]
fn either_algorithm_verifies_and_only_under_its_own_key() {
    for alg in ALGORITHMS {
        let keys = KeyPair::generate(alg);
        let component = signed_by(&keys);
        verify_signature(&component, &keys.pk.to_bytes(), "test")
            .unwrap_or_else(|e| panic!("{alg}: {e:#}"));

        for other in ALGORITHMS {
            let stranger = KeyPair::generate(other).pk.to_bytes();
            assert!(
                verify_signature(&component, &stranger, "test").is_err(),
                "a {alg} signature verified under another {other} key"
            );
        }

        let mut changed = component.clone();
        *changed.last_mut().expect("bytes") ^= 1;
        assert!(
            verify_signature(&changed, &keys.pk.to_bytes(), "test").is_err(),
            "a {alg} signature verified a changed component"
        );
    }
}

/// The algorithm is the key's first byte, and the key is the plugin's
/// identity (its fingerprint is over these bytes): a plugin keyed with one
/// cannot pass for itself keyed with the other.
#[test]
fn a_key_names_its_algorithm() {
    let ed25519 = KeyPair::generate(SignatureAlgorithm::Ed25519).pk.to_bytes();
    let slh_dsa = KeyPair::generate(SignatureAlgorithm::SlhDsaSha2_128s)
        .pk
        .to_bytes();
    assert_eq!((ed25519[0], slh_dsa[0]), (0x01, 0x02));
}
