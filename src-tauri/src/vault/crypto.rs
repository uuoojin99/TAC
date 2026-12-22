//! Key derivation (Argon2id) and authenticated encryption (XChaCha20-Poly1305).

use argon2::{Algorithm, Argon2, Params, Version};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub const KEY_LEN: usize = 32;
pub const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 24;

pub type Key = Zeroizing<[u8; KEY_LEN]>;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum CryptoError {
    /// Wrong key or password, or the data was changed.
    #[error("decryption failed")]
    Decrypt,
    #[error("bad parameters: {0}")]
    Params(String),
    #[error("no randomness: {0}")]
    Random(String),
    #[error("bad encoding")]
    Encoding,
}

/// Argon2id cost settings, stored next to the salt so they can be raised later.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct KdfParams {
    /// Memory in KiB.
    pub m: u32,
    pub t: u32,
    pub p: u32,
}

impl KdfParams {
    /// 64 MiB, 3 passes: a few hundred milliseconds on a desktop PC.
    pub const DEFAULT: Self = Self {
        m: 64 * 1024,
        t: 3,
        p: 1,
    };
    /// Cheap settings for unit tests only.
    #[cfg(test)]
    pub const TEST: Self = Self { m: 64, t: 1, p: 1 };

    /// Rejects values a tampered file could use to exhaust memory or time.
    pub fn check(&self) -> Result<(), CryptoError> {
        let ok = (8..=256 * 1024).contains(&self.m)
            && (1..=16).contains(&self.t)
            && (1..=8).contains(&self.p);
        if ok {
            Ok(())
        } else {
            Err(CryptoError::Params("kdf".into()))
        }
    }
}

pub fn random<const N: usize>() -> Result<[u8; N], CryptoError> {
    let mut out = [0u8; N];
    getrandom::fill(&mut out).map_err(|e| CryptoError::Random(e.to_string()))?;
    Ok(out)
}

pub fn random_key() -> Result<Key, CryptoError> {
    Ok(Zeroizing::new(random::<KEY_LEN>()?))
}

pub fn derive_key(password: &str, salt: &[u8], params: KdfParams) -> Result<Key, CryptoError> {
    params.check()?;
    let p = Params::new(params.m, params.t, params.p, Some(KEY_LEN))
        .map_err(|e| CryptoError::Params(e.to_string()))?;
    let mut out = Zeroizing::new([0u8; KEY_LEN]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, p)
        .hash_password_into(password.as_bytes(), salt, out.as_mut())
        .map_err(|e| CryptoError::Params(e.to_string()))?;
    Ok(out)
}

/// A nonce and ciphertext, base64 in files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sealed {
    pub nonce: String,
    pub ct: String,
}

/// Encrypts with a fresh random nonce. `aad` binds the ciphertext to its purpose.
pub fn seal(key: &[u8; KEY_LEN], plaintext: &[u8], aad: &[u8]) -> Result<Sealed, CryptoError> {
    let nonce = random::<NONCE_LEN>()?;
    let cipher = XChaCha20Poly1305::new(&(*key).into());
    let ct = cipher
        .encrypt(
            &XNonce::from(nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| CryptoError::Decrypt)?;
    Ok(Sealed {
        nonce: B64.encode(nonce),
        ct: B64.encode(ct),
    })
}

pub fn open(
    key: &[u8; KEY_LEN],
    sealed: &Sealed,
    aad: &[u8],
) -> Result<Zeroizing<Vec<u8>>, CryptoError> {
    let nonce: [u8; NONCE_LEN] = B64
        .decode(&sealed.nonce)
        .map_err(|_| CryptoError::Encoding)?
        .try_into()
        .map_err(|_| CryptoError::Encoding)?;
    let ct = B64.decode(&sealed.ct).map_err(|_| CryptoError::Encoding)?;
    let cipher = XChaCha20Poly1305::new(&(*key).into());
    cipher
        .decrypt(&XNonce::from(nonce), Payload { msg: &ct, aad })
        .map(Zeroizing::new)
        .map_err(|_| CryptoError::Decrypt)
}

pub fn encode(bytes: &[u8]) -> String {
    B64.encode(bytes)
}

pub fn decode(text: &str) -> Result<Vec<u8>, CryptoError> {
    B64.decode(text).map_err(|_| CryptoError::Encoding)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seal_and_open_round_trip() {
        let key = random_key().unwrap();
        let sealed = seal(&key, b"secret", b"purpose").unwrap();
        assert_eq!(
            open(&key, &sealed, b"purpose").unwrap().as_slice(),
            b"secret"
        );
        // Wrong purpose, wrong key and changed data all fail.
        assert_eq!(
            open(&key, &sealed, b"other").unwrap_err(),
            CryptoError::Decrypt
        );
        let other = random_key().unwrap();
        assert_eq!(
            open(&other, &sealed, b"purpose").unwrap_err(),
            CryptoError::Decrypt
        );
        let mut ct = decode(&sealed.ct).unwrap();
        ct[0] ^= 1;
        let tampered = Sealed {
            nonce: sealed.nonce.clone(),
            ct: encode(&ct),
        };
        assert_eq!(
            open(&key, &tampered, b"purpose").unwrap_err(),
            CryptoError::Decrypt
        );
    }

    #[test]
    fn derivation_depends_on_password_and_salt() {
        let salt = [1u8; SALT_LEN];
        let a = derive_key("correct horse", &salt, KdfParams::TEST).unwrap();
        let b = derive_key("correct horse", &salt, KdfParams::TEST).unwrap();
        let c = derive_key("correct horsf", &salt, KdfParams::TEST).unwrap();
        let d = derive_key("correct horse", &[2u8; SALT_LEN], KdfParams::TEST).unwrap();
        assert_eq!(*a, *b);
        assert_ne!(*a, *c);
        assert_ne!(*a, *d);
    }

    #[test]
    fn rejects_hostile_parameters() {
        let huge = KdfParams {
            m: u32::MAX,
            t: 3,
            p: 1,
        };
        assert!(derive_key("x", &[0; SALT_LEN], huge).is_err());
        assert!(KdfParams::DEFAULT.check().is_ok());
    }
}
