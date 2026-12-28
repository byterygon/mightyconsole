//! NTLM version 2 (MS-NLMP; DOC-40 §3.3): the messages of the handshake that signs in one
//! HTTP/1.1 connection ([`super::http`]). LM and NTLM version 1 are never sent, whatever the API
//! asks for. MD4 and HMAC-MD5 are what the protocol fixes and are used for nothing else.
//!
//! shortcut: no channel binding, so an API that requires Extended Protection refuses the sign-in;
//! add `MsvAvChannelBindings` when one does.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use hmac::{Hmac, KeyInit as _, Mac as _};
use md5::Md5;

const SIGNATURE: &[u8; 8] = b"NTLMSSP\0";
const UNICODE: u32 = 0x1;
const REQUEST_TARGET: u32 = 0x4;
const NTLM: u32 = 0x200;
const ALWAYS_SIGN: u32 = 0x8000;
const EXTENDED_SECURITY: u32 = 0x8_0000;
const TARGET_INFO: u32 = 0x80_0000;
const FLAGS: u32 = UNICODE | REQUEST_TARGET | NTLM | ALWAYS_SIGN | EXTENDED_SECURITY | TARGET_INFO;
/// Ids of the target information's fields.
const AV_END: u16 = 0;
const AV_FLAGS: u16 = 6;
const AV_TIMESTAMP: u16 = 7;
/// `MsvAvFlags`: the last message carries a check of all three.
const HAS_MIC: u32 = 2;
/// The last message up to its values, and where its check is.
const HEAD: usize = 88;
const MIC_AT: usize = 72;

/// Who signs in.
#[derive(Clone, PartialEq, Eq)]
pub struct Ntlm {
    user: String,
    domain: String,
    password: String,
    workstation: String,
}

impl std::fmt::Debug for Ntlm {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Ntlm")
    }
}

impl Ntlm {
    /// `username`: `user`, `DOMAIN\user` or `user@domain`; a `domain` of its own goes first.
    pub fn new(username: &str, password: &str, domain: Option<&str>, workstation: &str) -> Ntlm {
        let domain = domain.filter(|d| !d.is_empty());
        let (within, user) = match username.split_once('\\') {
            Some((within, user)) => (within, user),
            // `user@domain` goes whole, as Windows sends it.
            None => ("", username),
        };
        Ntlm {
            user: user.to_owned(),
            domain: domain.unwrap_or(within).to_owned(),
            password: password.to_owned(),
            workstation: workstation.to_owned(),
        }
    }

    /// The last message, which answers `challenge` (the API's, base64 decoded). `nonce` and `now`
    /// (100 ns since 1601) are the client's.
    fn answer(&self, challenge: &[u8], nonce: [u8; 8], now: u64) -> Result<Vec<u8>, String> {
        let Challenge {
            flags,
            server,
            info,
        } = Challenge::read(challenge).ok_or("the API's NTLM challenge cannot be read")?;
        if flags & UNICODE == 0 {
            return Err("the API's NTLM is older than version 2".into());
        }
        let key = self.key();
        let stamp = info.iter().find(|(id, _)| *id == AV_TIMESTAMP);
        let stamp = stamp.and_then(|(_, v)| <[u8; 8]>::try_from(v.as_slice()).ok());
        let mut fields = info;
        if stamp.is_some() {
            let flags = fields.iter().position(|(id, _)| *id == AV_FLAGS);
            let was = flags.map(|at| fields.remove(at).1).unwrap_or_default();
            let was = <[u8; 4]>::try_from(was.as_slice()).map_or(0, u32::from_le_bytes);
            fields.push((AV_FLAGS, (was | HAS_MIC).to_le_bytes().to_vec()));
        }
        let mut blob = vec![1, 1, 0, 0, 0, 0, 0, 0];
        blob.extend(stamp.unwrap_or(now.to_le_bytes()));
        blob.extend(nonce);
        blob.extend([0; 4]);
        for (id, value) in &fields {
            blob.extend(id.to_le_bytes());
            blob.extend(u16::try_from(value.len()).unwrap_or(0).to_le_bytes());
            blob.extend(value);
        }
        blob.extend([0; 8]); // The end of the fields, then four bytes that are always zero.
        let proof = hmac_md5(&key, &[&server, &blob]);
        let nt = [&proof[..], &blob].concat();
        // With the API's own time the older field stays empty (MS-NLMP 3.1.5.1.2).
        let lm = match stamp {
            Some(_) => vec![0; 24],
            None => [&hmac_md5(&key, &[&server, &nonce])[..], &nonce].concat(),
        };
        let values = [
            lm,
            nt,
            utf16(&self.domain),
            utf16(&self.user),
            utf16(&self.workstation),
            Vec::new(),
        ];
        let mut out = SIGNATURE.to_vec();
        out.extend(3u32.to_le_bytes());
        let mut at = HEAD;
        for value in &values {
            let len = u16::try_from(value.len()).map_err(|_| "the NTLM answer is too long")?;
            out.extend(len.to_le_bytes());
            out.extend(len.to_le_bytes());
            out.extend(u32::try_from(at).unwrap_or(0).to_le_bytes());
            at += value.len();
        }
        out.extend((FLAGS & flags).to_le_bytes());
        out.resize(HEAD, 0);
        values.iter().for_each(|v| out.extend(v));
        if stamp.is_some() {
            let session = hmac_md5(&key, &[&proof]);
            let mic = hmac_md5(&session, &[&hello(), challenge, &out]);
            out[MIC_AT..HEAD].copy_from_slice(&mic);
        }
        Ok(out)
    }

    /// `NTOWFv2`.
    fn key(&self) -> [u8; 16] {
        let who = utf16(&format!("{}{}", self.user.to_uppercase(), self.domain));
        hmac_md5(&md4(&utf16(&self.password)), &[&who])
    }

    /// The `Authorization` that answers the API's `WWW-Authenticate` values; `None`
    /// when they hold no NTLM challenge.
    pub fn authorization<'a>(
        &self,
        challenges: impl IntoIterator<Item = &'a str>,
    ) -> Result<Option<String>, String> {
        let mut nonce = [0; 8];
        getrandom::fill(&mut nonce).map_err(|_| "no random numbers")?;
        let since_1970 = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        let now = u64::try_from(since_1970.as_nanos() / 100).unwrap_or(0) + 116_444_736_000_000_000;
        for one in challenges.into_iter().flat_map(|v| v.split(',')) {
            let (scheme, rest) = one.trim().split_once(' ').unwrap_or_default();
            if scheme.eq_ignore_ascii_case("ntlm") {
                let bytes = BASE64.decode(rest.trim());
                let bytes = bytes.map_err(|_| "the API's NTLM challenge is not base64")?;
                let answer = self.answer(&bytes, nonce, now)?;
                return Ok(Some(format!("NTLM {}", BASE64.encode(answer))));
            }
        }
        Ok(None)
    }
}

/// The first message.
fn hello() -> Vec<u8> {
    let mut out = SIGNATURE.to_vec();
    out.extend(1u32.to_le_bytes());
    out.extend(FLAGS.to_le_bytes());
    out.resize(32, 0);
    out
}

/// The `Authorization` that opens the handshake.
pub fn negotiate() -> String {
    format!("NTLM {}", BASE64.encode(hello()))
}

/// What the API's message says.
struct Challenge {
    flags: u32,
    server: [u8; 8],
    /// The target information, without its end.
    info: Vec<(u16, Vec<u8>)>,
}

impl Challenge {
    fn read(bytes: &[u8]) -> Option<Challenge> {
        let u16_at =
            |b: &[u8], at: usize| Some(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?));
        let u32_at = |at: usize| Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?));
        if bytes.get(..8)? != SIGNATURE || u32_at(8)? != 2 {
            return None;
        }
        let mut info = Vec::new();
        // Left out by servers of old, which version 2 does not need.
        if let (Some(len), Some(at)) = (u16_at(bytes, 40), u32_at(44))
            && len > 0
        {
            let at = usize::try_from(at).ok()?;
            let mut rest = bytes.get(at..at.checked_add(usize::from(len))?)?;
            loop {
                let (id, len) = (u16_at(rest, 0)?, usize::from(u16_at(rest, 2)?));
                if id == AV_END {
                    break;
                }
                info.push((id, rest.get(4..4 + len)?.to_vec()));
                rest = &rest[4 + len..];
            }
        }
        Some(Challenge {
            flags: u32_at(20)?,
            server: bytes.get(24..32)?.try_into().ok()?,
            info,
        })
    }
}

fn utf16(text: &str) -> Vec<u8> {
    text.encode_utf16().flat_map(u16::to_le_bytes).collect()
}

fn hmac_md5(key: &[u8], parts: &[&[u8]]) -> [u8; 16] {
    let mut mac = Hmac::<Md5>::new_from_slice(key).expect("a key of any length");
    parts.iter().for_each(|p| mac.update(p));
    mac.finalize().into_bytes().into()
}

/// MD4 (RFC 1320), for the password's hash only.
fn md4(data: &[u8]) -> [u8; 16] {
    let mut whole = data.to_vec();
    whole.push(0x80);
    whole.resize((whole.len() + 8).div_ceil(64) * 64 - 8, 0);
    whole.extend((data.len() as u64 * 8).to_le_bytes());
    let mut state = [0x6745_2301u32, 0xefcd_ab89, 0x98ba_dcfe, 0x1032_5476];
    type Mix = fn(u32, u32, u32) -> u32;
    const ROUNDS: [(Mix, u32, [usize; 16], [u32; 4]); 3] = [
        (
            |x, y, z| (x & y) | (!x & z),
            0,
            [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
            [3, 7, 11, 19],
        ),
        (
            |x, y, z| (x & y) | (x & z) | (y & z),
            0x5a82_7999,
            [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15],
            [3, 5, 9, 13],
        ),
        (
            |x, y, z| x ^ y ^ z,
            0x6ed9_eba1,
            [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15],
            [3, 9, 11, 15],
        ),
    ];
    for block in whole.as_chunks::<64>().0 {
        let word =
            |n: usize| u32::from_le_bytes(block[n * 4..n * 4 + 4].try_into().expect("four bytes"));
        let [mut a, mut b, mut c, mut d] = state;
        for (mix, add, order, turns) in ROUNDS {
            for (n, at) in order.into_iter().enumerate() {
                let sum = a
                    .wrapping_add(mix(b, c, d))
                    .wrapping_add(word(at))
                    .wrapping_add(add);
                (a, b, c, d) = (d, sum.rotate_left(turns[n % 4]), b, c);
            }
        }
        for (s, v) in state.iter_mut().zip([a, b, c, d]) {
            *s = s.wrapping_add(v);
        }
    }
    let mut out = [0; 16];
    for (to, s) in out.as_chunks_mut::<4>().0.iter_mut().zip(state) {
        to.copy_from_slice(&s.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    /// The API's message with `info`.
    fn challenge(flags: u32, info: &[(u16, Vec<u8>)]) -> Vec<u8> {
        let mut fields = Vec::new();
        for (id, value) in info {
            fields.extend(id.to_le_bytes());
            fields.extend((value.len() as u16).to_le_bytes());
            fields.extend(value);
        }
        fields.extend([0; 4]);
        let mut out = SIGNATURE.to_vec();
        out.extend(2u32.to_le_bytes());
        out.extend([0; 8]);
        out.extend(flags.to_le_bytes());
        out.extend([0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef]);
        out.extend([0; 8]);
        out.extend((fields.len() as u16).to_le_bytes());
        out.extend((fields.len() as u16).to_le_bytes());
        out.extend(48u32.to_le_bytes());
        out.extend(fields);
        out
    }

    /// The value at the field `n` of the last message.
    fn value(message: &[u8], n: usize) -> &[u8] {
        let at = 12 + n * 8;
        let len = u16::from_le_bytes([message[at], message[at + 1]]) as usize;
        let from = u32::from_le_bytes(message[at + 4..at + 8].try_into().unwrap()) as usize;
        &message[from..from + len]
    }

    #[test]
    fn md4_gives_the_digests_of_rfc_1320() {
        for (text, want) in [
            ("", "31d6cfe0d16ae931b73c59d7e0c089c0"),
            ("a", "bde52cb31de33e46245e05fbdbd6fb24"),
            ("abc", "a448017aaf21d8525fc10ae87aa6729d"),
            ("message digest", "d9130a8164549fe818874806e1c7014b"),
            (
                "12345678901234567890123456789012345678901234567890123456789012345678901234567890",
                "e33b4ddc9c38f2199c3e7b164fcc0536",
            ),
        ] {
            assert_eq!(hex(&md4(text.as_bytes())), want, "{text}");
        }
    }

    /// The example of MS-NLMP 4.2.4.
    #[test]
    fn the_answer_is_the_one_of_the_protocols_document() {
        let who = Ntlm::new("User", "Password", Some("Domain"), "COMPUTER");
        assert_eq!(hex(&who.key()), "0c868a403bfd7a93a3001ef22ef02e3f");
        let info = [(2, utf16("Domain")), (1, utf16("Server"))];
        let message = who.answer(&challenge(FLAGS, &info), [0xaa; 8], 0).unwrap();
        assert_eq!(
            hex(value(&message, 0)),
            "86c35097ac9cec102554764a57cccc19aaaaaaaaaaaaaaaa"
        );
        assert_eq!(
            hex(&value(&message, 1)[..16]),
            "68cd0ab851e51c96aabc927bebef6a1c"
        );
        assert_eq!(value(&message, 2), utf16("Domain"));
        assert_eq!(value(&message, 3), utf16("User"));
        assert_eq!(value(&message, 4), utf16("COMPUTER"));
        assert_eq!(message[MIC_AT..HEAD], [0; 16], "no time, no check");
    }

    #[test]
    fn the_apis_time_is_used_and_the_messages_are_checked() {
        let who = Ntlm::new("DOM\\me", "pw", None, "");
        let time = 133_000_000_000_000_000u64.to_le_bytes().to_vec();
        let given = challenge(FLAGS, &[(2, utf16("DOM")), (AV_TIMESTAMP, time.clone())]);
        let message = who.answer(&given, [1; 8], 7).unwrap();
        assert_eq!(value(&message, 0), [0; 24]);
        let nt = value(&message, 1);
        assert_eq!(nt[24..32], time[..]);
        assert!(nt.windows(8).any(|w| w == [6, 0, 4, 0, 2, 0, 0, 0]));
        let mut blank = message.clone();
        blank[MIC_AT..HEAD].fill(0);
        let session = hmac_md5(&who.key(), &[&nt[..16]]);
        assert_eq!(
            message[MIC_AT..HEAD],
            hmac_md5(&session, &[&hello(), &given, &blank])
        );
    }

    #[test]
    fn both_ways_to_write_a_domain_are_read() {
        let of = |name: &str, domain: Option<&str>| {
            let who = Ntlm::new(name, "p", domain, "");
            (who.domain, who.user)
        };
        let pair = |a: &str, b: &str| (a.to_owned(), b.to_owned());
        assert_eq!(of("DOM\\me", None), pair("DOM", "me"));
        assert_eq!(of("DOM\\me", Some("X")), pair("X", "me"));
        assert_eq!(of("me@dom.example", None), pair("", "me@dom.example"));
        assert_eq!(of("me", Some("X")), pair("X", "me"));
    }

    #[test]
    fn a_bad_challenge_and_another_method_are_refused() {
        let who = Ntlm::new("me", "p", None, "");
        let good = challenge(FLAGS, &[(2, utf16("D"))]);
        assert!(who.answer(&good, [0; 8], 0).is_ok());
        for cut in [0, 7, 20, 31, 50, good.len() - 1] {
            assert!(who.answer(&good[..cut], [0; 8], 0).is_err(), "{cut}");
        }
        let old = challenge(FLAGS & !UNICODE, &[]);
        let e = who.answer(&old, [0; 8], 0).unwrap_err();
        assert!(e.contains("version 2"), "{e}");
        let other = ["NTLM", "Negotiate, Basic realm=\"x\""];
        assert_eq!(who.authorization(other), Ok(None));
        assert!(who.authorization(["NTLM !!"]).is_err());
        assert!(!format!("{:?}", Ntlm::new("me", "hunter2", None, "")).contains("hunter2"));
        let value = format!("NTLM {}", BASE64.encode(&good));
        let answer = who.authorization(["Negotiate", &value]).unwrap().unwrap();
        assert!(answer.starts_with("NTLM TlRMTVNTUAAD"), "{answer}");
    }
}
