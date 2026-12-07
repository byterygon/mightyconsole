//! SASL PLAIN and SCRAM (RFC 5802, RFC 7677) as Kafka speaks them: the messages only, the
//! connection sends them in `SaslAuthenticate` frames.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256, Sha512};

/// More than any broker configures (Kafka's maximum is 16,384): a server cannot make this one
/// spend minutes on the key derivation.
const MAX_ITERATIONS: u32 = 1_000_000;
/// RFC 7677 and Kafka's own minimum: a server cannot ask for a cheap-to-crack proof.
const MIN_ITERATIONS: u32 = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hash {
    Sha256,
    Sha512,
}

/// PLAIN's one message.
pub fn plain(user: &str, password: &str) -> Vec<u8> {
    format!("\0{user}\0{password}").into_bytes()
}

/// A SCRAM exchange after `client-first`.
pub struct Scram {
    hash: Hash,
    nonce: String,
    first_bare: String,
}

impl Scram {
    /// The exchange and its `client-first` message.
    pub fn start(hash: Hash, user: &str, nonce: String) -> (Scram, Vec<u8>) {
        let user = user.replace('=', "=3D").replace(',', "=2C");
        let first_bare = format!("n={user},r={nonce}");
        let message = format!("n,,{first_bare}").into_bytes();
        let scram = Scram {
            hash,
            nonce,
            first_bare,
        };
        (scram, message)
    }

    /// `client-final` for the server's first message, and the signature the server must answer.
    pub fn prove(self, password: &str, server_first: &[u8]) -> Result<(Vec<u8>, Vec<u8>), String> {
        let server_first =
            std::str::from_utf8(server_first).map_err(|_| "SCRAM: not text".to_owned())?;
        let attribute = |name: &str| {
            server_first
                .split(',')
                .find_map(|part| part.strip_prefix(name))
                .ok_or_else(|| format!("SCRAM: the server sent no {name}"))
        };
        let nonce = attribute("r=")?;
        if !nonce.starts_with(&self.nonce) || nonce.len() == self.nonce.len() {
            return Err("SCRAM: the server changed our nonce".into());
        }
        let salt = B64
            .decode(attribute("s=")?)
            .map_err(|_| "SCRAM: the salt is not base64".to_owned())?;
        let iterations: u32 = attribute("i=")?
            .parse()
            .ok()
            .filter(|i| (MIN_ITERATIONS..=MAX_ITERATIONS).contains(i))
            .ok_or_else(|| "SCRAM: an iteration count out of range".to_owned())?;

        let salted = match self.hash {
            Hash::Sha256 => {
                pbkdf2::pbkdf2_hmac_array::<Sha256, 32>(password.as_bytes(), &salt, iterations)
                    .to_vec()
            }
            Hash::Sha512 => {
                pbkdf2::pbkdf2_hmac_array::<Sha512, 64>(password.as_bytes(), &salt, iterations)
                    .to_vec()
            }
        };
        let client_key = self.mac(&salted, b"Client Key");
        let stored_key = match self.hash {
            Hash::Sha256 => Sha256::digest(&client_key).to_vec(),
            Hash::Sha512 => Sha512::digest(&client_key).to_vec(),
        };
        let without_proof = format!("c=biws,r={nonce}");
        let auth = format!("{},{server_first},{without_proof}", self.first_bare);
        let signature = self.mac(&stored_key, auth.as_bytes());
        let proof: Vec<u8> = client_key
            .iter()
            .zip(&signature)
            .map(|(k, s)| k ^ s)
            .collect();
        let server_key = self.mac(&salted, b"Server Key");
        let expected = self.mac(&server_key, auth.as_bytes());
        let message = format!("{without_proof},p={}", B64.encode(proof)).into_bytes();
        Ok((message, expected))
    }

    fn mac(&self, key: &[u8], data: &[u8]) -> Vec<u8> {
        fn run<M: Mac + KeyInit>(key: &[u8], data: &[u8]) -> Vec<u8> {
            let mut mac = <M as KeyInit>::new_from_slice(key).expect("HMAC takes any key length");
            mac.update(data);
            mac.finalize().into_bytes().to_vec()
        }
        match self.hash {
            Hash::Sha256 => run::<Hmac<Sha256>>(key, data),
            Hash::Sha512 => run::<Hmac<Sha512>>(key, data),
        }
    }
}

/// Whether the server's last message proves it holds the password's verifier.
pub fn server_proved(server_final: &[u8], expected: &[u8]) -> bool {
    std::str::from_utf8(server_final)
        .ok()
        .and_then(|text| text.split(',').find_map(|part| part.strip_prefix("v=")))
        .and_then(|v| B64.decode(v).ok())
        .is_some_and(|v| v == expected)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The example exchange of RFC 7677 §3.
    #[test]
    fn scram_sha_256_follows_the_rfc() {
        let (scram, first) = Scram::start(Hash::Sha256, "user", "rOprNGfwEbeRWgbNEkqO".into());
        assert_eq!(first, b"n,,n=user,r=rOprNGfwEbeRWgbNEkqO");
        let server_first = b"r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096";
        let (last, expected) = scram.prove("pencil", server_first).unwrap();
        assert_eq!(
            String::from_utf8(last).unwrap(),
            "c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ="
        );
        assert!(server_proved(
            b"v=6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=",
            &expected
        ));
        assert!(!server_proved(b"e=invalid-proof", &expected));
    }

    #[test]
    fn a_server_cannot_weaken_or_stall_the_proof() {
        let start = || Scram::start(Hash::Sha512, "a,b=c", "abc".into());
        assert_eq!(start().1, b"n,,n=a=2Cb=3Dc,r=abc");
        for bad in [
            "r=abc,s=AAAA,i=4096",        // no server nonce added
            "r=zzz1,s=AAAA,i=4096",       // not our nonce
            "r=abc1,s=AAAA,i=1",          // too cheap
            "r=abc1,s=AAAA,i=2000000000", // stalls
            "r=abc1,i=4096",              // no salt
        ] {
            assert!(start().0.prove("p", bad.as_bytes()).is_err(), "{bad}");
        }
    }
}
