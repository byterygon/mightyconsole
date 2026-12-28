//! A client certificate as a person gives it (DOC-40 §6.1): PEM files, a PEM key under a
//! passphrase, or a PFX file. It is opened once, here, into the PEM certificate and key that are
//! kept; the passphrase is used and dropped. PFX files made by older programs use weak encryption
//! (RC2, triple DES): reading them is allowed, since the file is opened only this once.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use p12_keystore::{KeyStore, Pkcs12ImportPolicy, Pkcs12Limits};
use pkcs8::EncryptedPrivateKeyInfoRef;
use pkcs8::der::{Decode as _, Encode as _};
use pkcs8::pkcs5::EncryptionScheme;
use rustls::pki_types::pem::PemObject as _;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::sign::CertifiedKey;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use x509_parser::public_key::PublicKey;

/// What a file's own parameters may cost to open, in rounds of its key derivation: the most seen
/// in files of Windows, OpenSSL 3 and Java is under a quarter of a million.
const MAX_ROUNDS: u32 = 2_000_000;
const WRONG: &str = "the passphrase does not open this file";
const NOT_ITS: &str = "this key is not the certificate's";

/// The field at fault, and why.
pub type Bad = (&'static str, String);

fn bad<T>(field: &'static str, message: impl Into<String>) -> Result<T, Bad> {
    Err((field, message.into()))
}

/// The files as given: PEM texts or a PFX file, and what opens them.
#[derive(Clone, Default, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CertificateFiles {
    /// The certificate and its chain, PEM. Not with `pfx`.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub cert_pem: Option<String>,
    /// Its private key, PEM, in the clear or under `passphrase`. Never answered.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub key_pem: Option<String>,
    /// A PFX (PKCS #12) file, base64. Never answered.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub pfx: Option<String>,
    /// Never kept or answered.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub passphrase: Option<String>,
}

/// Whom a certificate names and until when: what a person sees of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CertificateInfo {
    pub subject: String,
    pub issuer: String,
    /// Unix ms.
    pub not_before: i64,
    /// Unix ms.
    pub not_after: i64,
    /// `RSA 2048`, `EC 256`.
    pub key: String,
    /// Certificates given with it, its own included.
    pub chain: u32,
}

/// A certificate with its chain and its key, both PEM, the key in the clear.
#[derive(Clone, PartialEq, Eq)]
pub struct ClientCertificate {
    pub cert_pem: String,
    pub key_pem: String,
}

impl std::fmt::Debug for ClientCertificate {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ClientCertificate")
    }
}

fn pem(label: &str, der: &[u8]) -> String {
    let mut out = format!("-----BEGIN {label}-----\n");
    for line in BASE64.encode(der).as_bytes().chunks(64) {
        out.push_str(std::str::from_utf8(line).expect("base64"));
        out.push('\n');
    }
    out + &format!("-----END {label}-----\n")
}

fn given(text: Option<&String>) -> Option<&str> {
    text.map(|t| t.trim()).filter(|t| !t.is_empty())
}

/// The certificates of `text`, at least one.
pub fn certificates(text: &str) -> Result<Vec<CertificateDer<'static>>, String> {
    let read: Result<Vec<_>, _> = CertificateDer::pem_slice_iter(text.as_bytes()).collect();
    match read {
        Ok(all) if all.is_empty() => Err("no PEM certificate found".into()),
        Ok(all) => Ok(all),
        Err(e) => Err(format!("not a PEM certificate: {e}")),
    }
}

/// What the first certificate of `text` says.
pub fn describe(text: &str) -> Result<CertificateInfo, String> {
    let all = certificates(text)?;
    let (_, cert) =
        x509_parser::parse_x509_certificate(&all[0]).map_err(|_| "not a certificate".to_owned())?;
    let bits = |name: &str, key: &PublicKey<'_>| format!("{name} {}", key.key_size());
    let spki = cert.public_key();
    let key = match spki.parsed() {
        Ok(key @ PublicKey::RSA(_)) => bits("RSA", &key),
        Ok(key @ PublicKey::EC(_)) => bits("EC", &key),
        _ if spki.algorithm.algorithm.to_id_string() == "1.3.101.112" => "Ed25519".to_owned(),
        _ => "another kind".to_owned(),
    };
    Ok(CertificateInfo {
        subject: cert.subject().to_string(),
        issuer: cert.issuer().to_string(),
        not_before: cert.validity().not_before.timestamp() * 1000,
        not_after: cert.validity().not_after.timestamp() * 1000,
        key,
        chain: u32::try_from(all.len()).unwrap_or(u32::MAX),
    })
}

/// The key of `text` in the clear.
fn open_key(text: &str, passphrase: &str) -> Result<String, Bad> {
    if text.contains("Proc-Type: 4,ENCRYPTED") {
        return bad(
            "keyPem",
            "this key is encrypted in OpenSSL's old way: write it again with `openssl pkcs8 -topk8`, or give a PFX file",
        );
    }
    let Some((_, body)) = text.split_once("ENCRYPTED PRIVATE KEY-----") else {
        return Ok(format!("{text}\n"));
    };
    let body = body.split("-----").next().unwrap_or_default();
    let body: String = body.split_whitespace().collect();
    let Ok(der) = BASE64.decode(body) else {
        return bad("keyPem", "not a PEM private key");
    };
    let Ok(sealed) = EncryptedPrivateKeyInfoRef::try_from(der.as_slice()) else {
        return bad(
            "keyPem",
            "this key's encryption is not known: give a PFX file",
        );
    };
    let rounds = match &sealed.encryption_algorithm {
        EncryptionScheme::Pbes2(p) => p.kdf.pbkdf2().map(|k| k.iteration_count),
        _ => None,
    };
    match rounds {
        Some(n) if n <= MAX_ROUNDS => {}
        Some(_) => return bad("keyPem", "opening this key would take too long"),
        None => {
            return bad(
                "keyPem",
                "this key's encryption is not read: give a PFX file",
            );
        }
    }
    if passphrase.is_empty() {
        return bad("passphrase", "this key needs its passphrase");
    }
    match sealed.decrypt(passphrase) {
        Ok(key) => Ok(pem("PRIVATE KEY", key.as_bytes())),
        Err(_) => bad("passphrase", WRONG),
    }
}

/// The PKCS #8 key `key` with the public key of `cert` in it, when it is an elliptic curve key that
/// leaves its own out: Java writes them so, and the TLS library refuses them. It checks that the
/// two fit.
fn with_public(key: &[u8], cert: &CertificateDer<'_>) -> Option<String> {
    let outer = pkcs8::PrivateKeyInfoRef::try_from(key).ok()?;
    let mut inner = sec1::EcPrivateKey::from_der(outer.private_key.as_bytes()).ok()?;
    if inner.public_key.is_some() {
        return None;
    }
    let (_, cert) = x509_parser::parse_x509_certificate(cert).ok()?;
    inner.public_key = Some(&cert.public_key().subject_public_key.data);
    let inner = inner.to_der().ok()?;
    let whole = pkcs8::PrivateKeyInfoRef::new(
        outer.algorithm,
        pkcs8::der::asn1::OctetStringRef::new(&inner).ok()?,
    );
    Some(pem("PRIVATE KEY", &whole.to_der().ok()?))
}

fn open_pfx(base64: &str, passphrase: &str) -> Result<ClientCertificate, Bad> {
    use p12_keystore::error::Error;
    let Ok(data) = BASE64.decode(base64) else {
        return bad("pfx", "not base64");
    };
    let limits = Pkcs12Limits::default()
        .max_kdf_cost(MAX_ROUNDS.into())
        .allow_scrypt(false);
    let read =
        KeyStore::from_pkcs12_with_limits(&data, passphrase, Pkcs12ImportPolicy::Strict, &limits);
    let store = match read {
        Ok(store) => store,
        Err(Error::MacError(_) | Error::UnpadError | Error::Pkcs5Error(_)) => {
            return bad("passphrase", WRONG);
        }
        Err(Error::InvalidParameters) => {
            return bad("pfx", "opening this file would take too long");
        }
        Err(e) => return bad("pfx", format!("not a PFX file this server reads: {e}")),
    };
    let mut chains = store.entries().filter_map(|(_, e)| match e {
        p12_keystore::KeyStoreEntry::PrivateKeyChain(chain) => Some(chain),
        _ => None,
    });
    let Some(chain) = chains.next() else {
        return bad("pfx", "this file holds no certificate with its private key");
    };
    if chains.next().is_some() {
        return bad(
            "pfx",
            "this file holds more than one private key: export one of them",
        );
    }
    let certs = chain.certs().iter().map(|c| pem("CERTIFICATE", c.as_der()));
    Ok(ClientCertificate {
        cert_pem: certs.collect(),
        key_pem: pem("PRIVATE KEY", chain.key().as_der()),
    })
}

impl CertificateFiles {
    /// Opens them: the certificate and its key, which fit each other.
    pub fn open(&self) -> Result<ClientCertificate, Bad> {
        // Taken as typed: a space at an end may be a part of it.
        let passphrase = self.passphrase.as_deref().unwrap_or_default();
        let mut out = match (
            given(self.pfx.as_ref()),
            given(self.cert_pem.as_ref()),
            given(self.key_pem.as_ref()),
        ) {
            (Some(pfx), None, None) => open_pfx(pfx, passphrase)?,
            (Some(_), _, _) => return bad("pfx", "a PFX file or PEM files, not both"),
            (None, Some(cert), Some(key)) => ClientCertificate {
                cert_pem: format!("{cert}\n"),
                key_pem: open_key(key, passphrase)?,
            },
            (None, None, _) => return bad("certPem", "the certificate is missing"),
            (None, _, None) => return bad("keyPem", "the certificate needs its private key"),
        };
        let chain = certificates(&out.cert_pem).map_err(|e| ("certPem", e))?;
        // Only the certificates: a file may hold its key too, or text about them.
        out.cert_pem = chain.iter().map(|c| pem("CERTIFICATE", c)).collect();
        let read = |pem: &str| PrivateKeyDer::from_pem_slice(pem.as_bytes());
        let Ok(mut key) = read(&out.key_pem) else {
            return bad("keyPem", "not a PEM private key");
        };
        let mut filled = false;
        if let Some(whole) = with_public(key.secret_der(), &chain[0])
            && let Ok(again) = read(&whole)
        {
            (out.key_pem, key, filled) = (whole, again, true);
        }
        match CertifiedKey::from_der(chain, key, &super::tls::provider()) {
            Ok(_) => Ok(out),
            Err(rustls::Error::InconsistentKeys(_)) => bad("keyPem", NOT_ITS),
            Err(_) if filled => bad("keyPem", NOT_ITS),
            Err(e) => bad("keyPem", format!("this server cannot use this key: {e}")),
        }
    }

    /// Opens what is given and says whom it names; a certificate may come without its key.
    pub fn read(&self) -> Result<CertificateInfo, Bad> {
        let cert = match (&self.cert_pem, given(self.key_pem.as_ref()), &self.pfx) {
            (Some(cert), None, None) => cert.clone(),
            _ => self.open()?.cert_pem,
        };
        describe(&cert).map_err(|e| ("certPem", e))
    }
}

#[cfg(test)]
mod tests;
