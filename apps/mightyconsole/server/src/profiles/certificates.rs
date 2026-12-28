//! Client certificates given as files with an API's save (DOC-40 §6.1). A PFX file or a passphrase
//! comes among the `secrets` of the call, as `tls.pfx` and `tls.passphrase` beside
//! `tls.clientKeyPem`, or the same under `tls.hosts.<host>`. They are opened here, before the
//! record is checked, into the certificate of the record and the key secret; neither is kept.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Value, json};

use super::{ProfileError, invalid};
use crate::core::client_cert::CertificateFiles;

const KEY: &str = "clientKeyPem";
const HOSTS: &str = "tls.hosts.";

/// The TLS settings at `base` (`tls` or `tls.hosts.<host>`).
fn settings<'a>(fields: &'a mut Value, base: &str) -> Option<&'a mut Value> {
    match base.strip_prefix(HOSTS) {
        Some(host) => {
            let all = fields.get_mut("tls")?.get_mut("hosts")?.as_array_mut()?;
            all.iter_mut().find(|e| e["host"] == *host)
        }
        None => {
            let tls = fields.as_object_mut()?.entry("tls").or_insert(Value::Null);
            if tls.is_null() {
                *tls = json!({});
            }
            Some(tls)
        }
    }
    .filter(|e| e.is_object())
}

/// Opens the certificate files among `secrets`: their certificates go to `fields`, their keys
/// stay as secrets, in the clear until they are sealed.
pub(super) fn open(
    fields: &mut Value,
    secrets: &mut BTreeMap<String, String>,
) -> Result<(), ProfileError> {
    let bases: BTreeSet<String> = secrets
        .keys()
        .filter_map(|field| field.rsplit_once('.'))
        .filter(|(base, part)| {
            (*base == "tls" || base.starts_with(HOSTS)) && [KEY, "pfx", "passphrase"].contains(part)
        })
        .map(|(base, _)| base.to_owned())
        .collect();
    for base in bases {
        let mut take = |part: &str| secrets.remove(&format!("{base}.{part}"));
        let pfx = take("pfx").filter(|t| !t.trim().is_empty());
        let passphrase = take("passphrase").filter(|t| !t.is_empty());
        let key_pem = take(KEY).filter(|t| !t.trim().is_empty());
        let key_field = format!("{base}.{KEY}");
        if pfx.is_none() && key_pem.is_none() {
            if passphrase.is_some() {
                return Err(invalid(
                    &format!("secrets.{base}.passphrase"),
                    "is not kept: give the key or the PFX file it opens too",
                ));
            }
            continue;
        }
        // The general entry's key in the clear is taken as it always was.
        if let Some(key) = &key_pem
            && base == "tls"
            && pfx.is_none()
            && passphrase.is_none()
            && !key.contains("ENCRYPTED")
        {
            secrets.insert(key_field, key.clone());
            continue;
        }
        let Some(tls) = settings(fields, &base) else {
            let why = "this API has no entry for this host";
            return Err(invalid(&format!("secrets.{key_field}"), why));
        };
        let files = CertificateFiles {
            // A PFX file brings its own certificate, in place of the one before.
            cert_pem: match pfx {
                Some(_) => None,
                None => tls["clientCertPem"].as_str().map(str::to_owned),
            },
            key_pem,
            pfx,
            passphrase,
        };
        let opened = files.open().map_err(|(at, why)| {
            let field = match at {
                "certPem" => format!("fields.{base}.clientCertPem"),
                "keyPem" => format!("secrets.{key_field}"),
                other => format!("secrets.{base}.{other}"),
            };
            invalid(&field, why)
        })?;
        tls["clientCertPem"] = json!(opened.cert_pem);
        secrets.insert(key_field, opened.key_pem);
    }
    Ok(())
}
