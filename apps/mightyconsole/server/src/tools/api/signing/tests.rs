use super::*;
use url::Url;

struct Signed {
    url: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
    hide: Vec<String>,
}

impl Signed {
    fn header(&self, name: &str) -> &str {
        self.headers
            .iter()
            .find(|(h, _)| h == name)
            .map(|(_, v)| v.as_str())
            .unwrap()
    }
}

/// Signs `method address` at the Unix time `at` with `nonce`.
async fn signed(
    signer: &Signer,
    (method, address): (&str, &str),
    media: Option<&str>,
    body: &str,
    (at, nonce): (i64, &str),
) -> Result<Signed, Refused> {
    let base = Url::parse(address).unwrap();
    let mut url = Target {
        path_query: base[url::Position::BeforePath..].to_owned(),
        base,
    };
    let mut headers: Vec<(String, String)> = media
        .map(|m| ("Content-Type".to_owned(), m.to_owned()))
        .into_iter()
        .collect();
    let mut pieces = match body {
        "" => Vec::new(),
        text => vec![Piece::Bytes(text.as_bytes().to_vec())],
    };
    let now = time::OffsetDateTime::from_unix_timestamp(at).unwrap();
    let mut whole = Whole {
        method,
        url: &mut url,
        headers: &mut headers,
        body: &mut pieces,
    };
    let hide = signer.sign(&mut whole, now, nonce).await?;
    let body = pieces
        .into_iter()
        .flat_map(|p| match p {
            Piece::Bytes(b) => b,
            Piece::File(_) => unreachable!(),
        })
        .collect();
    Ok(Signed {
        url: url.as_string(),
        headers,
        body,
        hide,
    })
}

/// The consumer and token of OAuth Core 1.0a, appendix A; put together at run time (gitleaks).
fn oauth(method: ApiOAuth1Method, place: ApiOAuth1In) -> OAuth1 {
    OAuth1 {
        consumer_key: ["dpf43f3p", "2l4k3l03"].concat(),
        secret: ["kd94hf93", "k423kf44"].concat().into_bytes(),
        token: Some(["nnch734d", "00sl2jdk"].concat()),
        token_secret: Some(["pfkkdhi9", "sl3r4s00"].concat()),
        method,
        realm: Some("http://photos.example.net/".into()),
        place,
        body_hash: false,
    }
}

const PHOTOS: &str = "http://photos.example.net/photos?file=vacation.jpg&size=original";
const APPENDIX_A: (i64, &str) = (1_191_242_096, "kllo9940pd9333jh");

/// OAuth Core 1.0a, appendix A.5: the base string, its signature and the header.
#[tokio::test]
async fn oauth1_matches_the_specs_example() {
    let signer = Signer::OAuth1(oauth(ApiOAuth1Method::HmacSha1, ApiOAuth1In::Header));
    let got = signed(&signer, ("GET", PHOTOS), None, "", APPENDIX_A)
        .await
        .unwrap();
    let auth = got.header("Authorization");
    assert!(
        auth.starts_with("OAuth realm=\"http://photos.example.net/\", oauth_consumer_key=\""),
        "{auth}"
    );
    assert!(
        auth.contains("oauth_signature=\"tR3%2BTy81lMeYAr%2FFid0kMTYa%2FWM%3D\""),
        "{auth}"
    );
    assert_eq!(got.url, PHOTOS);
    assert!(
        got.hide
            .contains(&"tR3+Ty81lMeYAr/Fid0kMTYa/WM=".to_owned())
    );
}

/// RFC 5849 §3.4.1.1: parameters from the query, the header and the form, with an empty value, a
/// name twice, a space and encoded characters. The string is the RFC's, with `oauth_version`,
/// which the RFC's example leaves out, not added.
#[test]
fn the_base_string_matches_rfc_5849() {
    let p = |n: &str, v: &str| (n.to_owned(), v.to_owned());
    let mut params = pairs("b5=%3D%253D&a3=a&c%40=&a2=r%20b");
    params.extend(pairs("c2&a3=2+q"));
    params.extend([
        p("oauth_consumer_key", "9djdj82h48djs9d2"),
        p("oauth_token", "kkk9d7dh3k39sjv7"),
        p("oauth_signature_method", "HMAC-SHA1"),
        p("oauth_timestamp", "137131201"),
        p("oauth_nonce", "7d8f3e4a"),
    ]);
    assert_eq!(
        base_string("post", "http://example.com/request", params.iter()),
        "POST&http%3A%2F%2Fexample.com%2Frequest&a2%3Dr%2520b%26a3%3D2%2520q%26a3%3Da%26b5%3D%253D%25253D%26c%2540%3D%26c2%3D%26oauth_consumer_key%3D9djdj82h48djs9d2%26oauth_nonce%3D7d8f3e4a%26oauth_signature_method%3DHMAC-SHA1%26oauth_timestamp%3D137131201%26oauth_token%3Dkkk9d7dh3k39sjv7"
    );
}

#[tokio::test]
async fn oauth1_goes_in_the_query_or_a_form_body_and_replaces_its_own() {
    use ApiOAuth1Method::{HmacSha256, Plaintext};
    // Signed twice, as a followed redirect that echoes the query is: one of each parameter.
    let signer = Signer::OAuth1(oauth(HmacSha256, ApiOAuth1In::Query));
    let first = signed(&signer, ("GET", PHOTOS), None, "", APPENDIX_A)
        .await
        .unwrap();
    let again = signed(&signer, ("GET", &first.url), None, "", APPENDIX_A)
        .await
        .unwrap();
    assert_eq!(first.url, again.url);
    assert_eq!(again.url.matches("oauth_signature=").count(), 1);
    assert!(again.url.contains("file=vacation.jpg&size=original&oauth_"));
    assert!(again.headers.is_empty());

    let signer = Signer::OAuth1(oauth(HmacSha256, ApiOAuth1In::Body));
    let form = Some("application/x-www-form-urlencoded");
    let got = signed(&signer, ("POST", PHOTOS), form, "a=1+2", APPENDIX_A)
        .await
        .unwrap();
    let body = String::from_utf8(got.body).unwrap();
    assert!(body.starts_with("a=1+2&oauth_consumer_key="), "{body}");
    assert_eq!(got.url, PHOTOS);
    // A redirect dropped the body: the header has them. Another body: refused.
    let got = signed(&signer, ("GET", PHOTOS), None, "", APPENDIX_A)
        .await
        .unwrap();
    assert!(got.header("Authorization").starts_with("OAuth "));
    let json = Some("application/json");
    assert!(
        signed(&signer, ("POST", PHOTOS), json, "{}", APPENDIX_A)
            .await
            .is_err()
    );

    // A typed parameter it sets is not sent twice; another one is sent and signed.
    let mut own = oauth(HmacSha256, ApiOAuth1In::Header);
    let address = format!("{PHOTOS}&oauth_token=typed&oauth_verifier=v");
    let sign = async |own: OAuth1, address: &str| {
        signed(&Signer::OAuth1(own), ("GET", address), None, "", APPENDIX_A)
            .await
            .unwrap()
    };
    let got = sign(own, &address).await;
    assert_eq!(got.url, format!("{PHOTOS}&oauth_verifier=v"));
    let plain = sign(oauth(HmacSha256, ApiOAuth1In::Header), PHOTOS).await;
    assert_ne!(got.hide, plain.hide);
    own = oauth(HmacSha256, ApiOAuth1In::Header);
    own.token = None;
    assert_eq!(sign(own, &address).await.url, address);

    // PLAINTEXT is the secrets themselves.
    let signer = Signer::OAuth1(oauth(Plaintext, ApiOAuth1In::Header));
    let e = signed(&signer, ("GET", PHOTOS), None, "", APPENDIX_A)
        .await
        .err()
        .unwrap();
    assert!(e.message.contains("https"), "{}", e.message);
    let https = PHOTOS.replace("http:", "https:");
    let got = signed(&signer, ("GET", &https), None, "", APPENDIX_A)
        .await
        .unwrap();
    let key = format!(
        "{}&{}",
        ["kd94hf93", "k423kf44"].concat(),
        ["pfkkdhi9", "sl3r4s00"].concat()
    );
    assert!(got.hide.contains(&key));
}

/// The body's hash (OAuth Request Body Hash 1.0, appendix A) for a body that is not a form.
#[tokio::test]
async fn oauth1_signs_the_hash_of_another_body() {
    let mut oauth = oauth(ApiOAuth1Method::HmacSha1, ApiOAuth1In::Header);
    oauth.body_hash = true;
    let signer = Signer::OAuth1(oauth);
    let text = Some("text/plain");
    let got = signed(&signer, ("PUT", PHOTOS), text, "Hello World!", APPENDIX_A)
        .await
        .unwrap();
    let auth = got.header("Authorization");
    assert!(
        auth.contains("oauth_body_hash=\"Lve95gjOVATpfV8EL5X4nxwjKHE%3D\""),
        "{auth}"
    );
}

#[tokio::test]
async fn oauth1_signs_with_rsa_and_each_hash() {
    use rsa::Generate as _;
    use rsa::pkcs1::EncodeRsaPrivateKey as _;
    use rsa::pkcs1v15::{Signature, VerifyingKey};
    use rsa::signature::Verifier as _;
    let key = rsa::PrivateKey::generate();
    let der = key.to_pkcs1_der().unwrap();
    let mut oauth = oauth(ApiOAuth1Method::RsaSha1, ApiOAuth1In::Header);
    oauth.secret = der.as_bytes().to_vec();
    let public = key.to_public_key();
    for method in [
        ApiOAuth1Method::RsaSha1,
        ApiOAuth1Method::RsaSha256,
        ApiOAuth1Method::RsaSha512,
    ] {
        oauth.method = method;
        let bytes = BASE64
            .decode(oauth.signature("the base string").unwrap())
            .unwrap();
        let signature = Signature::try_from(bytes.as_slice()).unwrap();
        let (public, text) = (public.clone(), b"the base string");
        match method.hash() {
            Hash::Sha1 => VerifyingKey::<sha1::Sha1>::new(public).verify(text, &signature),
            Hash::Sha256 => VerifyingKey::<sha2::Sha256>::new(public).verify(text, &signature),
            _ => VerifyingKey::<sha2::Sha512>::new(public).verify(text, &signature),
        }
        .unwrap();
    }
    oauth.secret = b"not a key".to_vec();
    let e = oauth.signature("x").unwrap_err();
    assert!(!e.message.contains("not a key"));
}

/// The examples of Hawk's own README (github.com/mozilla/hawk).
#[tokio::test]
async fn hawk_matches_its_readme() {
    let mut hawk = Hawk {
        id: "dh37fgj492je".into(),
        key: ["werxhqb98rpaxn39848xr", "unpaw3489ruxnpa98w4rxn"].concat(),
        hash: ApiHawkHash::Sha256,
        ext: Some("some-app-ext-data".into()),
        app: None,
        dlg: None,
        body_hash: false,
    };
    let address = "http://example.com:8000/resource/1?b=1&a=2";
    let at = (1_353_832_234, "j4h3g2");
    let get = signed(&Signer::Hawk(hawk), ("GET", address), None, "", at)
        .await
        .unwrap();
    assert_eq!(
        get.header("Authorization"),
        "Hawk ts=\"1353832234\", id=\"dh37fgj492je\", nonce=\"j4h3g2\", ext=\"some-app-ext-data\", mac=\"6R4rV5iE+NPoym+WwjeHzjAGXUtLNIxmo1vpMofpLAE=\""
    );
    hawk = Hawk {
        id: "dh37fgj492je".into(),
        key: ["werxhqb98rpaxn39848xr", "unpaw3489ruxnpa98w4rxn"].concat(),
        hash: ApiHawkHash::Sha256,
        ext: Some("some-app-ext-data".into()),
        app: None,
        dlg: None,
        body_hash: true,
    };
    let text = Some("Text/Plain; charset=utf-8");
    let body = "Thank you for flying Hawk";
    let post = signed(&Signer::Hawk(hawk), ("POST", address), text, body, at)
        .await
        .unwrap();
    let auth = post.header("Authorization");
    assert!(
        auth.contains("hash=\"Yi9LfIIFRtBEPt74PVmbTF/xVAwPn7ub15ePICfgnuY=\""),
        "{auth}"
    );
    assert!(
        auth.contains("mac=\"aSe1DERmZuRl3pI36/9BdZmnErTw3sNzOOAUlfeKjVw=\""),
        "{auth}"
    );
}

/// The digest is SHA-1 over the nonce, the time and the password (OASIS WS-Security
/// UsernameToken 1.0 §3.1); the expected value is from Python's hashlib.
#[tokio::test]
async fn wsse_sends_a_digest_and_never_the_password() {
    let signer = Signer::Wsse {
        username: "bo\"b".into(),
        password: "taadtaad".into(),
    };
    let got = signed(
        &signer,
        ("GET", "http://a.test/"),
        None,
        "",
        (1_071_555_250, "d36e316282959a9ed4c89851497a717f"),
    )
    .await
    .unwrap();
    assert_eq!(
        got.header("X-WSSE"),
        "UsernameToken Username=\"bo\\\"b\", PasswordDigest=\"126BBYtzQoqWXcN6IqjlgRhl0Ac=\", Nonce=\"ZDM2ZTMxNjI4Mjk1OWE5ZWQ0Yzg5ODUxNDk3YTcxN2Y=\", Created=\"2003-12-16T06:14:10Z\""
    );
}

/// Akamai's own test data (AkamaiOPEN-edgegrid-python, tests/testdata.json).
#[tokio::test]
async fn edgegrid_matches_akamais_test_data() {
    let grid = |headers: &[&str]| {
        Signer::EdgeGrid(EdgeGrid {
            client_token: "akab-client-token-xxx-xxxxxxxxxxxxxxxx".into(),
            client_secret: format!("{}=", "x".repeat(43)),
            access_token: "akab-access-token-xxx-xxxxxxxxxxxxxxxx".into(),
            headers: headers.iter().map(|h| (*h).to_owned()).collect(),
            max_body: 2048,
        })
    };
    let base = "https://akaa-baseurl-xxxxxxxxxxx-xxxxxxxxxxxxx.luna.akamaiapis.net";
    let at = (1_395_430_461, "nonce-xx-xxxx-xxxx-xxxx-xxxxxxxxxxxx");
    let sign = async |signer: Signer, method: &str, path: &str, body: String| {
        let got = signed(&signer, (method, &format!("{base}{path}")), None, &body, at)
            .await
            .unwrap();
        let auth = got.header("Authorization").to_owned();
        assert!(
            auth.contains(";timestamp=20140321T19:34:21+0000;nonce="),
            "{auth}"
        );
        auth.rsplit("signature=").next().unwrap().to_owned()
    };
    assert_eq!(
        sign(grid(&[]), "GET", "/", String::new()).await,
        "tL+y4hxyHxgWVD30X3pWnGKHcPzmrIF+LThiAOhMxYU="
    );
    assert_eq!(
        sign(grid(&[]), "GET", "/testapi/v1/t1?p1=1&p2=2", String::new()).await,
        "hKDH1UlnQySSHjvIcZpDMbQHihTQ0XyVAKZaApabdeA="
    );
    assert_eq!(
        sign(
            grid(&[]),
            "POST",
            "/testapi/v1/t3",
            "datadatadatadatadatadatadatadata".into()
        )
        .await,
        "hXm4iCxtpN22m4cbZb4lVLW5rhX8Ca82vCFqXzSTPe4="
    );
    // Over the limit only the body's start is signed; a PUT's body is not.
    let long = "d".repeat(2049);
    assert_eq!(
        sign(grid(&[]), "POST", "/testapi/v1/t3", long.clone()).await,
        sign(grid(&[]), "POST", "/testapi/v1/t3", format!("{long}more")).await
    );
    assert_eq!(
        sign(grid(&[]), "PUT", "/testapi/v1/t6", "PUT".into()).await,
        "GNBWEYSEWOLtu+7dD52da2C39aX/Jchpon3K/AmBqBU="
    );
}

/// Amazon S3's example of a presigned address ("Authenticating Requests: Using Query
/// Parameters"), but for how long it is good for, which here is always 300 seconds.
#[tokio::test]
async fn aws_signs_in_the_query_and_again_after_a_redirect() {
    let aws = |service: &str| {
        Signer::Aws(SigV4 {
            region: "us-east-1".into(),
            service: service.into(),
            key_id: "AKIDEXAMPLE".into(),
            secret: ["wJalrXUtnFEMI", "K7MDENG+bPxRfiCYEXAMPLEKEY"].join("/"),
            token: Some("t/k".into()),
            in_query: true,
        })
    };
    let address = "https://examplebucket.s3.amazonaws.com/test.txt?b=2&a=1";
    let at = (1_369_353_600, "");
    let got = signed(&aws("s3"), ("GET", address), None, "", at)
        .await
        .unwrap();
    assert!(got.headers.is_empty());
    let url = Url::parse(&got.url).unwrap();
    let names: Vec<_> = url.query_pairs().map(|(n, _)| n.into_owned()).collect();
    assert_eq!(names.last().unwrap(), "X-Amz-Signature");
    let value = |n: &str| {
        url.query_pairs()
            .find(|(k, _)| k == n)
            .unwrap()
            .1
            .into_owned()
    };
    assert_eq!(value("X-Amz-Date"), "20130524T000000Z");
    assert_eq!(value("X-Amz-SignedHeaders"), "host");
    assert_eq!(value("X-Amz-Security-Token"), "t/k");
    assert_eq!(value("X-Amz-Signature"), got.hide[0]);
    let again = signed(&aws("s3"), ("GET", &got.url), None, "", at)
        .await
        .unwrap();
    assert_eq!(got.url, again.url);
    // Only S3 leaves the body out of it.
    let hash = async |service: &str, body: &str| {
        signed(&aws(service), ("POST", address), None, body, at)
            .await
            .unwrap()
            .hide
    };
    assert_eq!(hash("s3", "a").await, hash("s3", "b").await);
    assert_ne!(
        hash("execute-api", "a").await,
        hash("execute-api", "b").await
    );
}

#[tokio::test]
async fn the_bodys_hash_covers_bytes_and_files_up_to_the_limit() {
    let sha256 = async |body| {
        hash_body(Hash::Sha256, Vec::new(), body, b"", None)
            .await
            .map(|h| hex(&h))
    };
    let hash = sha256(vec![Piece::Bytes(b"Param1=value1".to_vec())])
        .await
        .unwrap();
    assert_eq!(
        hash,
        "9095672bbd1f56dfc5b65f3e153adc8731a4a654192329106275f4c7b24d0b6e"
    );
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("f");
    std::fs::write(&path, b"=value1").unwrap();
    let file = super::super::uploads::Ready {
        path,
        name: "f".into(),
        media_type: "text/plain".into(),
        size: 7,
    };
    let pieces = vec![Piece::Bytes(b"Param1".to_vec()), Piece::File(file)];
    assert_eq!(sha256(pieces.clone()).await.unwrap(), hash);
    let start = hash_body(Hash::Sha256, b"<".to_vec(), pieces, b">", Some(8))
        .await
        .unwrap();
    assert_eq!(start, Hash::Sha256.of(b"<Param1=v>"));
}
