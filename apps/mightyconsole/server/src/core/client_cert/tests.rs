//! `testdata`: throwaway keys and certificates under the passphrase `pfx-test`. OpenSSL 3.6 made
//! `openssl3*.pfx` (`pkcs12 -export`, with `-legacy` for RC2 and `-legacy -descert` for triple
//! DES), `slow.pfx` (`-iter 5000000`) and `key-*.der` (`pkcs8 -topk8`, with `-v1 PBE-SHA1-3DES`);
//! Java 26's keytool made `java*.p12`, the older kind with `-Dkeystore.pkcs12.legacy`.

use super::*;

const PASS: &str = "pfx-test";

fn data(name: &str) -> Vec<u8> {
    std::fs::read(format!(
        "{}/src/core/client_cert/testdata/{name}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

fn pfx(name: &str, passphrase: &str) -> CertificateFiles {
    CertificateFiles {
        pfx: Some(BASE64.encode(data(name))),
        passphrase: Some(passphrase.into()),
        ..CertificateFiles::default()
    }
}

fn files(cert: Option<String>, key: Option<String>, passphrase: &str) -> CertificateFiles {
    CertificateFiles {
        cert_pem: cert,
        key_pem: key,
        pfx: None,
        passphrase: Some(passphrase.into()),
    }
}

#[test]
fn pfx_files_of_openssl_and_java_open_and_name_their_certificate() {
    for (name, passphrase, key, chain) in [
        ("openssl3.pfx", PASS, "RSA 2048", 2),
        ("openssl3-3des.pfx", PASS, "RSA 2048", 2),
        ("openssl3-rc2.pfx", PASS, "RSA 2048", 1),
        ("openssl3-empty.pfx", "", "RSA 2048", 1),
        ("java.p12", PASS, "EC 256", 1),
        ("java-legacy.p12", PASS, "RSA 3072", 1),
    ] {
        let info = pfx(name, passphrase)
            .read()
            .unwrap_or_else(|e| panic!("{name}: {e:?}"));
        assert_eq!(
            (info.subject.as_str(), info.key.as_str(), info.chain),
            ("CN=client", key, chain),
            "{name}"
        );
        assert!(info.not_after > info.not_before);
        assert_eq!(
            pfx(name, "nope").read().unwrap_err(),
            ("passphrase", WRONG.into()),
            "{name}"
        );
        let whole = data(name);
        for end in [1, whole.len() / 2, whole.len() - 1] {
            let cut = CertificateFiles {
                pfx: Some(BASE64.encode(&whole[..end])),
                ..pfx(name, passphrase)
            };
            assert!(cut.open().is_err(), "{name} cut at {end}");
        }
    }
    let (field, why) = pfx("slow.pfx", PASS).open().unwrap_err();
    assert_eq!((field, why.contains("too long")), ("pfx", true), "{why}");
}

#[test]
fn a_pem_key_opens_with_its_passphrase_and_must_be_the_certificates() {
    let cert = String::from_utf8(data("client.pem")).unwrap();
    let sealed = pem("ENCRYPTED PRIVATE KEY", &data("key-aes.der"));
    let with = |key: &str, passphrase: &str| {
        files(Some(cert.clone()), Some(key.into()), passphrase).open()
    };
    let opened = with(&sealed, PASS).unwrap();
    assert!(!opened.key_pem.contains("ENCRYPTED"));
    // In the clear, as before.
    assert_eq!(with(&opened.key_pem, "").unwrap(), opened);
    assert_eq!(with(&sealed, "").unwrap_err().0, "passphrase");
    assert_eq!(
        with(&sealed, "nope").unwrap_err(),
        ("passphrase", WRONG.into())
    );
    let old = pem("ENCRYPTED PRIVATE KEY", &data("key-3des.der"));
    assert!(with(&old, PASS).unwrap_err().1.contains("PFX"));
    assert!(
        with("Proc-Type: 4,ENCRYPTED", PASS)
            .unwrap_err()
            .1
            .contains("openssl pkcs8")
    );
    let other = pfx("java.p12", PASS).open().unwrap().key_pem;
    assert_eq!(
        with(&other, "").unwrap_err(),
        ("keyPem", "this key is not the certificate's".into())
    );

    assert_eq!(
        files(Some(cert.clone()), None, "").read().unwrap().subject,
        "CN=client"
    );
    assert_eq!(
        files(Some(cert.clone()), None, "").open().unwrap_err().0,
        "keyPem"
    );
    assert_eq!(
        files(None, Some(opened.key_pem.clone()), "")
            .open()
            .unwrap_err()
            .0,
        "certPem"
    );
    let both = CertificateFiles {
        cert_pem: Some(cert),
        ..pfx("java.p12", PASS)
    };
    assert_eq!(both.open().unwrap_err().0, "pfx");
    assert_eq!(format!("{opened:?}"), "ClientCertificate");
}
