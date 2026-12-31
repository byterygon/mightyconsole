//! Messages as JSON (DOC-41 §8.2), in protobuf's JSON mapping.
//!
//! What a person writes is read by `prost-reflect`. What an API sends is written here straight from
//! its bytes: `prost-reflect` would start a new depth in each `google.protobuf.Any`, so that a small
//! message ends the process with a full stack, and it drops the fields its schema does not know.

use std::collections::BTreeMap;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use prost::Message as _;
use prost_reflect::{DeserializeOptions, DynamicMessage, FieldDescriptor, Kind, MessageDescriptor};

/// How deep messages may lie in each other, those of an `Any` too.
const MAX_DEPTH: usize = 100;
/// The JSON of one message at most: names and Base64 make it longer than its bytes.
const MAX_JSON: usize = 16 * 1024 * 1024;
/// The key of what the schema does not know.
const UNKNOWN: &str = "[unknown fields]";

/// A message as JSON.
#[derive(Debug)]
pub struct Shown {
    pub json: String,
    /// It has fields or types the schema does not know: they are under `UNKNOWN`, or a type's
    /// bytes as Base64.
    pub unknown: bool,
}

/// The bytes of the message `json` for `of`; the error says where it does not fit.
pub fn written(of: &MessageDescriptor, json: &str) -> Result<Vec<u8>, String> {
    let json = match json.trim().is_empty() {
        true => "{}",
        false => json,
    };
    let mut from = serde_json::Deserializer::from_str(json);
    let options = DeserializeOptions::new().deny_unknown_fields(true);
    let message = DynamicMessage::deserialize_with_options(of.clone(), &mut from, &options)
        .and_then(|message| from.end().map(|()| message))
        .map_err(|e| e.to_string())?;
    Ok(message.encode_to_vec())
}

/// The JSON of `bytes`, a message `of`; the error says why it cannot be shown.
pub fn shown(of: &MessageDescriptor, bytes: &[u8]) -> Result<Shown, String> {
    shown_within(of, bytes, &mut { MAX_JSON })
}

/// [`shown`], for several messages that share `left` bytes of JSON.
pub fn shown_within(
    of: &MessageDescriptor,
    bytes: &[u8],
    left: &mut usize,
) -> Result<Shown, String> {
    let most = *left;
    let mut json = Json {
        out: String::new(),
        left: most,
        unknown: false,
    };
    let done = json.message(of, &[bytes], 0);
    *left = json.left;
    match done {
        Ok(()) => Ok(Shown {
            json: json.out,
            unknown: json.unknown,
        }),
        Err(Stop::Bad(why)) => Err(why.to_owned()),
        Err(Stop::TooLarge) => Err(format!("its JSON is over {} MiB", most >> 20)),
    }
}

enum Stop {
    Bad(&'static str),
    TooLarge,
}

type Done = Result<(), Stop>;

const CUT: Stop = Stop::Bad("its bytes end too early");

/// A value as it is on the wire.
#[derive(Clone, Copy)]
enum Raw<'a> {
    Varint(u64),
    Eight(u64),
    Four(u32),
    Bytes(&'a [u8]),
    Group(&'a [u8]),
}

struct Wire<'a>(&'a [u8]);

impl<'a> Wire<'a> {
    fn varint(&mut self) -> Result<u64, Stop> {
        let mut out = 0u64;
        for shift in 0..10 {
            let (&byte, rest) = self.0.split_first().ok_or(CUT)?;
            self.0 = rest;
            out |= u64::from(byte & 0x7f) << (shift * 7);
            if byte < 0x80 {
                return Ok(out);
            }
        }
        Err(Stop::Bad("a number of it is too long"))
    }

    fn take<const N: usize>(&mut self) -> Result<[u8; N], Stop> {
        let (head, rest) = self.0.split_first_chunk().ok_or(CUT)?;
        self.0 = rest;
        Ok(*head)
    }

    /// The number and the wire type of the next field.
    fn tag(&mut self) -> Result<(u32, u8), Stop> {
        let tag = u32::try_from(self.varint()?).map_err(|_| Stop::Bad("a field has no number"))?;
        match tag >> 3 {
            0 => Err(Stop::Bad("a field has no number")),
            number => Ok((number, (tag & 7) as u8)),
        }
    }

    fn value(&mut self, number: u32, wire: u8) -> Result<Raw<'a>, Stop> {
        Ok(match wire {
            0 => Raw::Varint(self.varint()?),
            1 => Raw::Eight(u64::from_le_bytes(self.take()?)),
            2 => {
                let length = usize::try_from(self.varint()?).map_err(|_| CUT)?;
                let (bytes, rest) = self.0.split_at_checked(length).ok_or(CUT)?;
                self.0 = rest;
                Raw::Bytes(bytes)
            }
            3 => Raw::Group(self.group(number)?),
            5 => Raw::Four(u32::from_le_bytes(self.take()?)),
            _ => return Err(Stop::Bad("a field has a type that does not exist")),
        })
    }

    /// The bytes up to the end of the group `number`, whatever groups lie in it.
    fn group(&mut self, number: u32) -> Result<&'a [u8], Stop> {
        let all = self.0;
        let mut open = vec![number];
        loop {
            let before = self.0.len();
            let (number, wire) = self.tag()?;
            match wire {
                3 => open.push(number),
                4 if open.pop() != Some(number) => {
                    return Err(Stop::Bad("a group ends that did not start"));
                }
                4 if open.is_empty() => return Ok(&all[..all.len() - before]),
                4 => {}
                _ => {
                    self.value(number, wire)?;
                }
            }
        }
    }

    fn next(&mut self) -> Result<Option<(u32, Raw<'a>)>, Stop> {
        if self.0.is_empty() {
            return Ok(None);
        }
        let (number, wire) = self.tag()?;
        Ok(Some((number, self.value(number, wire)?)))
    }

    /// One value of a packed list of `kind`.
    fn packed(&mut self, kind: &Kind) -> Result<Raw<'a>, Stop> {
        Ok(match zero(kind) {
            Raw::Eight(_) => Raw::Eight(u64::from_le_bytes(self.take()?)),
            Raw::Four(_) => Raw::Four(u32::from_le_bytes(self.take()?)),
            _ => Raw::Varint(self.varint()?),
        })
    }
}

/// The value of `kind` that is not sent, in the wire type it has.
fn zero(kind: &Kind) -> Raw<'static> {
    match kind {
        Kind::Double | Kind::Fixed64 | Kind::Sfixed64 => Raw::Eight(0),
        Kind::Float | Kind::Fixed32 | Kind::Sfixed32 => Raw::Four(0),
        Kind::String | Kind::Bytes | Kind::Message(_) => Raw::Bytes(&[]),
        _ => Raw::Varint(0),
    }
}

/// Whether `field` may come as `raw`; one that may not is unknown.
fn fits(field: &FieldDescriptor, raw: &Raw<'_>) -> bool {
    match (zero(&field.kind()), raw) {
        (Raw::Bytes(_), Raw::Group(_)) => field.is_group(),
        (Raw::Bytes(_), Raw::Bytes(_)) => !field.is_group(),
        (Raw::Varint(_), Raw::Varint(_))
        | (Raw::Eight(_), Raw::Eight(_))
        | (Raw::Four(_), Raw::Four(_)) => true,
        (_, Raw::Bytes(_)) => field.is_list(),
        _ => false,
    }
}

/// The fields of a message that came, by number, and the others in their order.
struct Fields<'a> {
    known: BTreeMap<u32, (FieldDescriptor, Vec<Raw<'a>>)>,
    unknown: Vec<(u32, Raw<'a>)>,
}

impl<'a> Fields<'a> {
    /// Reads `parts`, which together are one message: a message that comes twice is merged.
    fn read(of: &MessageDescriptor, parts: &[&'a [u8]]) -> Result<Fields<'a>, Stop> {
        let mut out = Fields {
            known: BTreeMap::new(),
            unknown: Vec::new(),
        };
        // Of a oneof the last one counts.
        let mut chosen: BTreeMap<u32, u32> = BTreeMap::new();
        for part in parts {
            let mut wire = Wire(part);
            while let Some((number, raw)) = wire.next()? {
                let Some(field) = of.get_field(number).filter(|f| fits(f, &raw)) else {
                    out.unknown.push((number, raw));
                    continue;
                };
                // A oneof by its first field: its name may be long, and comes with every value.
                let oneof = field.containing_oneof();
                if let Some(first) = oneof.and_then(|o| o.fields().next())
                    && let Some(before) = chosen.insert(first.number(), number)
                    && before != number
                {
                    out.known.remove(&before);
                }
                let entry = out.known.entry(number);
                entry.or_insert_with(|| (field, Vec::new())).1.push(raw);
            }
        }
        Ok(out)
    }

    /// The last value of the number `number`, as an integer.
    fn integer(&self, number: u32) -> i64 {
        match self.known.get(&number).and_then(|(_, all)| all.last()) {
            Some(Raw::Varint(v)) => v.cast_signed(),
            _ => 0,
        }
    }
}

/// `.5`, `.123456`: three, six or nine digits, none for zero.
fn fraction(nanos: i64) -> String {
    let text = format!("{:09}", nanos.abs());
    match text.trim_end_matches('0').len() {
        0 => String::new(),
        n => format!(".{}", &text[..n.div_ceil(3) * 3]),
    }
}

struct Json {
    out: String,
    /// What may still be written. What an `Any` takes back counts too: it was work.
    left: usize,
    unknown: bool,
}

impl Json {
    fn put(&mut self, text: &str) -> Done {
        let Some(left) = self.left.checked_sub(text.len()) else {
            self.left = 0;
            return Err(Stop::TooLarge);
        };
        self.left = left;
        self.out.push_str(text);
        Ok(())
    }

    fn quoted(&mut self, text: &str) -> Done {
        self.put(&serde_json::Value::from(text).to_string())
    }

    /// The key `name`, with what separates it from the one before.
    fn key(&mut self, name: &str, first: &mut bool) -> Done {
        if !std::mem::take(first) {
            self.put(",")?;
        }
        self.quoted(name)?;
        self.put(":")
    }

    fn message(&mut self, of: &MessageDescriptor, parts: &[&[u8]], depth: usize) -> Done {
        if depth > MAX_DEPTH {
            return Err(Stop::Bad("its messages lie more than 100 deep"));
        }
        let fields = Fields::read(of, parts)?;
        if self.well_known(of, &fields, depth)? {
            return Ok(());
        }
        self.put("{")?;
        self.fields(fields, depth, true)?;
        self.put("}")
    }

    fn fields(&mut self, fields: Fields<'_>, depth: usize, mut first: bool) -> Done {
        for (field, all) in fields.known.values() {
            self.key(field.json_name(), &mut first)?;
            self.field(field, all, depth)?;
        }
        if fields.unknown.is_empty() {
            return Ok(());
        }
        self.unknown = true;
        self.key(UNKNOWN, &mut first)?;
        self.put("[")?;
        for (n, (number, raw)) in fields.unknown.iter().enumerate() {
            let (kind, value) = match raw {
                Raw::Varint(v) => ("varint", v.to_string()),
                Raw::Eight(v) => ("fixed64", v.to_string()),
                Raw::Four(v) => ("fixed32", v.to_string()),
                Raw::Bytes(b) => ("bytes", BASE64.encode(b)),
                Raw::Group(b) => ("group", BASE64.encode(b)),
            };
            let comma = if n == 0 { "" } else { "," };
            self.put(&format!(
                r#"{comma}{{"number":{number},"{kind}":"{value}"}}"#
            ))?;
        }
        self.put("]")
    }

    fn field(&mut self, field: &FieldDescriptor, all: &[Raw<'_>], depth: usize) -> Done {
        let kind = field.kind();
        if field.is_map()
            && let Kind::Message(entry) = &kind
        {
            return self.map(entry, all, depth);
        }
        if !field.is_list() {
            return self.one(&kind, all, depth);
        }
        self.put("[")?;
        let mut first = true;
        let mut comma = |json: &mut Json| match std::mem::take(&mut first) {
            true => Ok(()),
            false => json.put(","),
        };
        for raw in all {
            match (zero(&kind), raw) {
                (Raw::Varint(_) | Raw::Eight(_) | Raw::Four(_), Raw::Bytes(packed)) => {
                    let mut packed = Wire(packed);
                    while !packed.0.is_empty() {
                        comma(self)?;
                        let raw = packed.packed(&kind)?;
                        self.one(&kind, &[raw], depth)?;
                    }
                }
                _ => {
                    comma(self)?;
                    self.one(&kind, std::slice::from_ref(raw), depth)?;
                }
            }
        }
        self.put("]")
    }

    fn map(&mut self, entry: &MessageDescriptor, all: &[Raw<'_>], depth: usize) -> Done {
        let (key, value) = (entry.map_entry_key_field(), entry.map_entry_value_field());
        // Of entries with one key the last one counts.
        let mut entries: BTreeMap<String, Vec<Raw<'_>>> = BTreeMap::new();
        for raw in all {
            let Raw::Bytes(bytes) = raw else { continue };
            let mut fields = Fields::read(entry, &[bytes])?.known;
            let mut of = |number| fields.remove(&number).map(|(_, all)| all);
            let name = of(key.number()).and_then(|all| all.last().copied());
            let name = scalar(&key.kind(), &name.unwrap_or(zero(&key.kind())));
            // Escaped, without its own quotes; a number may have none.
            let quoted = name.strip_prefix('"').and_then(|n| n.strip_suffix('"'));
            let name = quoted.unwrap_or(&name).to_owned();
            entries.insert(name, of(value.number()).unwrap_or_default());
        }
        self.put("{")?;
        let mut first = true;
        for (name, all) in entries {
            if !std::mem::take(&mut first) {
                self.put(",")?;
            }
            self.put(&format!("\"{name}\":"))?;
            self.one(&value.kind(), &all, depth)?;
        }
        self.put("}")
    }

    /// A single value: the last one that came, a message of all of them.
    fn one(&mut self, kind: &Kind, all: &[Raw<'_>], depth: usize) -> Done {
        if let Kind::Message(of) = kind {
            let parts: Vec<&[u8]> = all
                .iter()
                .filter_map(|raw| match raw {
                    Raw::Bytes(b) | Raw::Group(b) => Some(*b),
                    _ => None,
                })
                .collect();
            return self.message(of, &parts, depth + 1);
        }
        let last = all.last().copied().unwrap_or(zero(kind));
        self.put(&scalar(kind, &last))
    }

    /// Writes one of Google's types that JSON has a form of its own for; `false` for any other,
    /// and for a value that form cannot hold.
    fn well_known(
        &mut self,
        of: &MessageDescriptor,
        fields: &Fields<'_>,
        depth: usize,
    ) -> Result<bool, Stop> {
        let Some(name) = of.full_name().strip_prefix("google.protobuf.") else {
            return Ok(false);
        };
        let (seconds, nanos) = (fields.integer(1), fields.integer(2));
        match name {
            "DoubleValue" | "FloatValue" | "Int64Value" | "UInt64Value" | "Int32Value"
            | "UInt32Value" | "BoolValue" | "StringValue" | "BytesValue" | "ListValue"
            | "Struct" => {
                let Some(field) = of.get_field(1) else {
                    return Ok(false);
                };
                let all = fields.known.get(&1).map_or(&[][..], |(_, all)| all);
                self.field(&field, all, depth)?;
            }
            "Value" => match fields.known.values().next() {
                Some((field, all)) => self.field(field, all, depth)?,
                None => self.put("null")?,
            },
            "Timestamp" => {
                let at = time::OffsetDateTime::from_unix_timestamp(seconds);
                let at = at.ok().filter(|at| (1..=9999).contains(&at.year()));
                let Some(at) = at.filter(|_| (0..1_000_000_000).contains(&nanos)) else {
                    return Ok(false);
                };
                self.put(&format!(
                    "\"{:04}-{:02}-{:02}T{:02}:{:02}:{:02}{}Z\"",
                    at.year(),
                    u8::from(at.month()),
                    at.day(),
                    at.hour(),
                    at.minute(),
                    at.second(),
                    fraction(nanos)
                ))?;
            }
            "Duration" => {
                let most = 315_576_000_000;
                let whole = (-most..=most).contains(&seconds)
                    && (-999_999_999..=999_999_999).contains(&nanos)
                    && seconds.signum() * nanos.signum() >= 0;
                if !whole {
                    return Ok(false);
                }
                let sign = if seconds < 0 || nanos < 0 { "-" } else { "" };
                self.put(&format!("\"{sign}{}{}s\"", seconds.abs(), fraction(nanos)))?;
            }
            "FieldMask" => {
                let paths = fields.known.get(&1).map_or(&[][..], |(_, all)| all);
                let Some(paths) = paths.iter().map(camel).collect::<Option<Vec<_>>>() else {
                    return Ok(false);
                };
                self.quoted(&paths.join(","))?;
            }
            "Any" => self.any(of, fields, depth)?,
            _ => return Ok(false),
        }
        self.unknown |= !fields.unknown.is_empty();
        Ok(true)
    }

    fn any(&mut self, of: &MessageDescriptor, fields: &Fields<'_>, depth: usize) -> Done {
        let bytes = |number| match fields.known.get(&number).and_then(|(_, all)| all.last()) {
            Some(Raw::Bytes(b)) => *b,
            _ => &[],
        };
        let url = String::from_utf8_lossy(bytes(1)).into_owned();
        let value = bytes(2);
        self.put("{")?;
        let mut first = true;
        if !url.is_empty() {
            self.key("@type", &mut first)?;
            self.quoted(&url)?;
        }
        let before = (self.out.len(), self.unknown);
        let name = url.rsplit('/').next().unwrap_or_default();
        if let Some(inner) = of.parent_pool().get_message_by_name(name) {
            match self.inside(&inner, value, depth + 1) {
                Ok(()) => return self.put("}"),
                Err(Stop::TooLarge) => return Err(Stop::TooLarge),
                // Its bytes are not what its name says.
                Err(Stop::Bad(_)) => self.out.truncate(before.0),
            }
        }
        if !value.is_empty() {
            self.unknown = true;
            self.key("[unknown type]", &mut first)?;
            self.put(&format!("\"{}\"", BASE64.encode(value)))?;
        }
        self.put("}")
    }

    /// The content of an `Any` after its `@type`.
    fn inside(&mut self, of: &MessageDescriptor, value: &[u8], depth: usize) -> Done {
        if depth > MAX_DEPTH {
            return Err(Stop::Bad("too deep"));
        }
        let at = self.out.len();
        self.put(",\"value\":")?;
        let fields = Fields::read(of, &[value])?;
        if self.well_known(of, &fields, depth)? {
            return Ok(());
        }
        self.out.truncate(at);
        self.fields(fields, depth, false)
    }
}

/// A path of a field mask as JSON writes it; `None` for one that has no such form.
fn camel(raw: &Raw<'_>) -> Option<String> {
    let Raw::Bytes(bytes) = raw else { return None };
    let mut out = String::new();
    let mut upper = false;
    for &b in *bytes {
        match b {
            b'_' if !upper => upper = true,
            b'a'..=b'z' if upper => {
                out.push(b.to_ascii_uppercase().into());
                upper = false;
            }
            b'a'..=b'z' | b'0'..=b'9' | b'.' if !upper => out.push(b.into()),
            _ => return None,
        }
    }
    (!upper).then_some(out)
}

/// A value that is not a message, as JSON.
fn scalar(kind: &Kind, raw: &Raw<'_>) -> String {
    let zigzag = |v: u64| (v >> 1).cast_signed() ^ -((v & 1).cast_signed());
    let float = |text: Option<String>, v: f64| {
        text.filter(|_| v.is_finite()).unwrap_or_else(|| {
            let name = if v.is_nan() {
                "NaN"
            } else if v > 0.0 {
                "Infinity"
            } else {
                "-Infinity"
            };
            format!("\"{name}\"")
        })
    };
    match (kind, *raw) {
        (Kind::Double, Raw::Eight(v)) => {
            let v = f64::from_bits(v);
            float(serde_json::to_string(&v).ok(), v)
        }
        (Kind::Float, Raw::Four(v)) => {
            let v = f32::from_bits(v);
            float(serde_json::to_string(&v).ok(), v.into())
        }
        (Kind::Fixed64, Raw::Eight(v)) => format!("\"{v}\""),
        (Kind::Sfixed64, Raw::Eight(v)) => format!("\"{}\"", v.cast_signed()),
        (Kind::Fixed32, Raw::Four(v)) => v.to_string(),
        (Kind::Sfixed32, Raw::Four(v)) => v.cast_signed().to_string(),
        (Kind::Bool, Raw::Varint(v)) => (v != 0).to_string(),
        // The low 32 bits, as every implementation reads them.
        (Kind::Int32, Raw::Varint(v)) => (v as i32).to_string(),
        (Kind::Uint32, Raw::Varint(v)) => (v as u32).to_string(),
        (Kind::Sint32, Raw::Varint(v)) => (zigzag(u64::from(v as u32)) as i32).to_string(),
        (Kind::Int64, Raw::Varint(v)) => format!("\"{}\"", v.cast_signed()),
        (Kind::Uint64, Raw::Varint(v)) => format!("\"{v}\""),
        (Kind::Sint64, Raw::Varint(v)) => format!("\"{}\"", zigzag(v)),
        (Kind::Enum(of), Raw::Varint(v)) => match of.get_value(v as i32) {
            Some(_) if of.full_name() == "google.protobuf.NullValue" => "null".to_owned(),
            Some(value) => format!("\"{}\"", value.name()),
            None => (v as i32).to_string(),
        },
        (Kind::Bytes, Raw::Bytes(b)) => format!("\"{}\"", BASE64.encode(b)),
        (_, Raw::Bytes(b)) => serde_json::Value::from(String::from_utf8_lossy(b)).to_string(),
        _ => "null".to_owned(),
    }
}

#[cfg(test)]
mod tests;
