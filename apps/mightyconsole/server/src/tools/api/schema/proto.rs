//! The schema of a gRPC API (DOC-41 §8.1): `.proto` files, a descriptor set or what reflection
//! answered, made one list of file descriptors in a fixed order, and its descriptor pool.
//!
//! All three come from outside, so each is bounded before `prost` and `prost-reflect` see it:
//! what is small on the wire or in text can be large in memory (two bytes make a message
//! descriptor), and the pool does work for each public import path and each field against each
//! reserved range. Everything here is CPU work for a blocking thread.
//!
//! No import is ever fetched or read from disk (§1, question 8): a name is looked for among the
//! files given and Google's well-known types, which are always the built-in ones.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::rc::Rc;

use prost::Message as _;
use prost_reflect::DescriptorPool;
use prost_types::{
    DescriptorProto, EnumDescriptorProto, FieldDescriptorProto, FileDescriptorProto,
    FileDescriptorSet, ServiceDescriptorProto, UninterpretedOption,
};
use protox::file::{File, FileResolver as _, GoogleFileResolver};

/// Files of a schema at most (§8.1).
pub const MAX_FILES: usize = 2_000;
/// The descriptor set at most, and the text of uploaded files together.
pub const MAX_BYTES: usize = 16 * 1024 * 1024;
/// Messages, fields, values, methods and the like of a schema at most.
const MAX_ELEMENTS: usize = 150_000;
/// Marks in `.proto` text at most, comments left out: the parser keeps about 1 kB for two of them,
/// or for one that is wrong.
const MAX_MARKS: usize = 1_000_000;
/// All full names together, with their file's: a long name counts once for everything declared
/// inside it.
const MAX_NAMES: usize = 96 * 1024 * 1024;
/// Parts of the name of an option (`(validate.rules).string.min_len` has three).
const MAX_PARTS: usize = 100;
/// A file's name.
const MAX_NAME: usize = 1024;
const MAX_PACKAGE: usize = 255;
/// Fields times reserved ranges.
const MAX_STEPS: usize = 1_000_000;
/// Numbers that are declared reserved and used, before the pool lists each.
const MAX_CLASHES: usize = 10_000;
/// Extensions times the ranges of a message: the pool may list a clash for each.
const MAX_EXTENDED: usize = 100_000;
/// Values moved while the pool sorts enumerations whose numbers do not ascend.
const MAX_MOVED: usize = 1_000_000_000;
/// Bytes of the names tried to find a type that is not written with its full name.
const MAX_TRIED: usize = 1024 * 1024 * 1024;
/// Names looked up along the imports.
const MAX_WALKED: usize = 5_000_000;
/// Bytes of `.proto` text that the parser copies for each range of an `extensions` statement.
const MAX_COPIED: usize = 4 * 1024 * 1024;
/// Missing imports listed.
const MAX_MISSING: usize = 200;
/// Google's own package: only the built-in files may declare it.
const GOOGLE: &str = "google.protobuf";

/// Why files make no schema. Its texts are as they came: [`shown`] makes them fit a message, once
/// what must not show in them is masked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    /// Files that others name and that were not given: the name, and who needs it.
    Missing(Vec<(String, String)>),
    Bad {
        file: Option<String>,
        line: Option<u32>,
        message: String,
    },
}

impl Refused {
    fn bad(file: &str, message: impl Into<String>) -> Refused {
        Refused::Bad {
            file: (!file.is_empty()).then(|| file.to_owned()),
            line: None,
            message: message.into(),
        }
    }
}

/// A text from outside for a message: one line, not too long.
pub fn shown(text: &str) -> String {
    let clean = text.chars().map(|c| if c.is_control() { ' ' } else { c });
    clean.take(300).collect()
}

/// A schema that holds together.
#[derive(Debug, Clone)]
pub struct Schema {
    pub pool: DescriptorPool,
    /// Its descriptor set: the same files give the same bytes.
    pub bytes: Vec<u8>,
}

/// Compiles `.proto` files, each with its path. An import is looked for beside the importing
/// file, then below each of `import_paths` in order (`.` when none is given).
pub fn compile(files: Vec<(String, String)>, import_paths: &[String]) -> Result<Schema, Refused> {
    if files.len() > MAX_FILES {
        return Err(too_many());
    }
    if files.iter().map(|(_, text)| text.len()).sum::<usize>() > MAX_BYTES {
        return Err(Refused::bad("", "the files are over 16 MiB together"));
    }
    let (mut marks, mut copied) = (0, 0usize);
    for (_, text) in &files {
        let of_file = effort(text.as_bytes());
        marks += of_file.0;
        copied = copied.saturating_add(of_file.1);
    }
    if marks > MAX_MARKS || copied > MAX_COPIED {
        return Err(Refused::bad("", "the files declare too much"));
    }
    let mut reader = Reader::default();
    let mut parsed: BTreeMap<String, FileDescriptorProto> = BTreeMap::new();
    let mut texts: BTreeMap<String, String> = BTreeMap::new();
    for (path, text) in files {
        let path = join("", &path);
        let file = File::from_source(&path, &text).map_err(|e| in_source(&path, &text, &e))?;
        let mut file = file.file_descriptor_proto().clone();
        if !only_what_is_read(&mut file) {
            return Err(Refused::bad(
                &path,
                "the name of an option has too many parts",
            ));
        }
        // Within the same limits as one that came as bytes.
        let file = reader.file(&file.encode_to_vec())?;
        if parsed.insert(path.clone(), file).is_some() {
            return Err(Refused::bad(&path, "this path was given twice"));
        }
        texts.insert(path, text);
    }
    let here = [".".to_owned()];
    let roots = match import_paths {
        [] => &here[..],
        given => given,
    };
    // Google's own files, wherever they lie among the files given.
    let google = |path: &str| {
        let at = path.rfind("google/protobuf/")?;
        let known = &path[at..];
        ((at == 0 || path.as_bytes()[at - 1] == b'/') && built_in(known)).then(|| known.to_owned())
    };
    let imports = parsed.values().map(|f| f.dependency.len()).sum::<usize>();
    if imports * (roots.len() + 1) > MAX_STEPS {
        return Err(Refused::bad("", "the files import too much"));
    }
    let names: BTreeSet<String> = parsed.keys().cloned().collect();
    for (path, file) in &mut parsed {
        for import in &mut file.dependency {
            let folder = path.rsplit_once('/').map_or("", |(folder, _)| folder);
            let mut places = std::iter::once(folder)
                .chain(roots.iter().map(String::as_str))
                .map(|root| join(root, import));
            if let Some(found) = places.find(|p| names.contains(p)) {
                *import = google(&found).unwrap_or(found);
            }
        }
    }
    parsed.retain(|path, _| google(path).is_none());
    // The positions are read again for a file that is wrong only: with them the pool would look
    // through all of them for every option.
    build(parsed.into_values().collect(), |file, path| {
        let file = File::from_source(file, texts.get(file)?).ok()?;
        let positions = file.file_descriptor_proto().source_code_info.as_ref()?;
        let path = without_option(path);
        let mut all = positions.location.iter();
        let line = all.find(|l| l.path == path)?.span.first()?;
        u32::try_from(line + 1).ok()
    })
}

/// What the parser will do for a text: its marks (all but words, numbers, spaces and comments), and
/// the bytes it copies because it gives each range of an `extensions` statement its own copy of
/// the options that follow. Those are counted to the end of the file, which is more.
fn effort(text: &[u8]) -> (usize, usize) {
    let find = |from: usize, what: &[u8]| {
        let rest = text.get(from..).unwrap_or_default();
        let at = rest.windows(what.len()).position(|w| w == what);
        at.map_or(text.len(), |at| from + at + what.len())
    };
    // The string being read, and the ranges of the statement being read.
    let (mut quote, mut ranges) = (None, None);
    // Off after an escape that the parser may read otherwise: what looks like a comment then
    // counts.
    let mut comments = true;
    let (mut at, mut marks, mut copied) = (0, 0, 0usize);
    while let Some(&b) = text.get(at) {
        at += 1;
        let next = text.get(at);
        if let Some(end) = quote {
            if b == end || b == b'\n' {
                quote = None;
            } else if b == b'\\' {
                marks += 1;
                match next {
                    Some(b'\n') | None => {}
                    Some(c) => {
                        comments &= b"abfnrtv\\'\"?01234567".contains(c);
                        at += 1;
                    }
                }
            }
            continue;
        }
        match b {
            b'/' if comments && next == Some(&b'/') => {
                at = find(at, b"\n");
                continue;
            }
            b'/' if comments && next == Some(&b'*') => {
                at = find(at + 1, b"*/");
                continue;
            }
            b'_' | b'a'..=b'z' | b'A'..=b'Z' => {
                let word = text[at..].iter();
                let more = word.take_while(|c| **c == b'_' || c.is_ascii_alphanumeric());
                let from = at - 1;
                at += more.count();
                if text[from..at] == *b"extensions" {
                    ranges = Some(0usize);
                }
                continue;
            }
            b'0'..=b'9' | b' ' | b'\t' | b'\r' | b'\n' => continue,
            b'"' | b'\'' => quote = Some(b),
            b',' => ranges = ranges.map(|n| n + 1),
            b'[' => {
                let more = ranges.take().unwrap_or(0);
                copied = copied.saturating_add(more.saturating_mul(text.len() - at));
            }
            b';' | b'{' | b'}' => ranges = None,
            _ => {}
        }
        marks += 1;
    }
    (marks, copied)
}

/// Reads a descriptor set (`protoc --include_imports --descriptor_set_out`).
pub fn from_set(bytes: &[u8]) -> Result<Schema, Refused> {
    if bytes.len() > MAX_BYTES {
        return Err(Refused::bad("", "the descriptor set is over 16 MiB"));
    }
    let mut reader = Reader::default();
    let mut files = Vec::new();
    let mut at = Wire(bytes);
    while let Some((tag, value)) = at.next().map_err(|()| not_a_set())? {
        if let (1, Some(file)) = (tag, value) {
            files.push(reader.file(file)?);
        }
    }
    match files.is_empty() {
        true => Err(not_a_set()),
        false => assemble(files),
    }
}

/// The pool of [`Schema::bytes`] as they were kept. Without the limits: they held when it was
/// made, and the kept form counts more, with every type's full name and JSON names.
pub fn kept(bytes: &[u8]) -> Result<DescriptorPool, String> {
    let mut files = Vec::new();
    let mut at = Wire(bytes);
    while let Some((tag, value)) = at.next().map_err(|()| "it is cut")? {
        if let (1, Some(file)) = (tag, value) {
            files.push(FileDescriptorProto::decode(file).map_err(|e| e.to_string())?);
        }
    }
    let mut pool = DescriptorPool::new();
    pool.add_file_descriptor_protos(files)
        .map_err(|e| e.to_string())?;
    Ok(pool)
}

fn not_a_set() -> Refused {
    Refused::bad("", "not a descriptor set")
}

fn too_many() -> Refused {
    Refused::bad("", format!("more than {MAX_FILES} files"))
}

fn too_much(file: &str) -> Refused {
    Refused::bad(file, "it declares too much")
}

/// Decodes file descriptors, all within one `MAX_ELEMENTS` and [`MAX_FILES`].
#[derive(Default)]
pub struct Reader {
    elements: usize,
    files: usize,
}

impl Reader {
    /// One `FileDescriptorProto`, without its comments and positions, which nothing here shows.
    pub fn file(&mut self, bytes: &[u8]) -> Result<FileDescriptorProto, Refused> {
        self.files += 1;
        if self.files > MAX_FILES {
            return Err(too_many());
        }
        let bad = |()| Refused::bad("", "a file descriptor that cannot be read");
        let mut kept = Vec::with_capacity(bytes.len());
        let mut imports = 0;
        let mut at = Wire(bytes);
        loop {
            let from = at.0;
            let Some((tag, value)) = at.next().map_err(bad)? else {
                break;
            };
            // `source_code_info`: comments and positions.
            if tag == 9 {
                continue;
            }
            // Each is repeated for every service and import of the file.
            imports += usize::from(tag == 3);
            if (tag == 1 && value.is_some_and(|name| name.len() > MAX_NAME)) || imports > MAX_FILES
            {
                return Err(Refused::bad(
                    "",
                    "a file with too long a name or too many imports",
                ));
            }
            kept.extend_from_slice(&from[..from.len() - at.0.len()]);
            let kind = Kind::File.below(tag);
            self.elements += 1 + count(kind, value, 0, MAX_ELEMENTS).map_err(bad)?;
            if self.elements > MAX_ELEMENTS {
                return Err(too_much(""));
            }
        }
        let mut file = FileDescriptorProto::decode(&*kept).map_err(|_| bad(()))?;
        only_what_is_read(&mut file);
        Ok(file)
    }
}

/// What the descriptors are made of.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    File,
    Message,
    Field,
    Oneof,
    /// An `extensions` statement.
    Range,
    Enum,
    Value,
    Service,
    Method,
    Options,
    /// An option as the text has it.
    Uninterpreted,
    /// Nothing below it counts.
    Leaf,
}

impl Kind {
    /// What the field `tag` of it holds.
    fn below(self, tag: u64) -> Kind {
        match (self, tag) {
            (Kind::File, 4) | (Kind::Message, 3) => Kind::Message,
            (Kind::File, 5) | (Kind::Message, 4) => Kind::Enum,
            (Kind::File, 6) => Kind::Service,
            (Kind::File, 7) | (Kind::Message, 2 | 6) => Kind::Field,
            (Kind::Message, 5) => Kind::Range,
            (Kind::Message, 8) => Kind::Oneof,
            (Kind::Enum, 2) => Kind::Value,
            (Kind::Service, 2) => Kind::Method,
            (Kind::File | Kind::Field, 8)
            | (Kind::Message, 7)
            | (Kind::Method, 4)
            | (Kind::Range | Kind::Enum | Kind::Value | Kind::Service, 3)
            | (Kind::Oneof, 2) => Kind::Options,
            (Kind::Options, 999) => Kind::Uninterpreted,
            _ => Kind::Leaf,
        }
    }

    /// Whether each entry in it is one more thing to keep. An option that is no text is not: it
    /// has its place in the options, or `prost` skips it.
    fn holds(self, tag: u64) -> bool {
        match self {
            Kind::File | Kind::Message | Kind::Enum | Kind::Service => true,
            // The parts of its name.
            Kind::Uninterpreted => tag == 2,
            _ => false,
        }
    }
}

/// The entries below `value` that `prost` would keep something for, up to a little over `max`.
fn count(kind: Kind, value: Option<&[u8]>, depth: usize, max: usize) -> Result<usize, ()> {
    let (Some(value), true) = (value, kind != Kind::Leaf) else {
        return Ok(0);
    };
    if depth > 100 {
        return Err(());
    }
    let (mut n, mut at) = (0, Wire(value));
    while n <= max {
        let Some((tag, value)) = at.next()? else {
            break;
        };
        n += usize::from(kind.holds(tag));
        let below = count(kind.below(tag), value, depth + 1, max.saturating_sub(n))?;
        // An option counts as the parts of its name, and one without a name as one.
        n += match kind.below(tag) {
            Kind::Uninterpreted => below.max(1),
            _ => below,
        };
    }
    Ok(n)
}

/// `path` to an option as the path to what the option belongs to: options left out before it moved
/// its place.
fn without_option(path: &[i32]) -> &[i32] {
    let mut kind = Kind::File;
    for (n, step) in path.chunks(2).enumerate() {
        kind = kind.below(u64::try_from(step[0]).unwrap_or(0));
        if kind == Kind::Options {
            return &path[..n * 2];
        }
    }
    path
}

/// A field's number, and its bytes when it has a length.
type Piece<'a> = (u64, Option<&'a [u8]>);

/// The fields of a message on the wire: each one's number, and its bytes when it has a length.
struct Wire<'a>(&'a [u8]);

impl<'a> Wire<'a> {
    fn varint(&mut self) -> Result<u64, ()> {
        prost::encoding::decode_varint(&mut self.0).map_err(|_| ())
    }

    fn skip(&mut self, n: u64) -> Result<&'a [u8], ()> {
        let n = usize::try_from(n).map_err(|_| ())?;
        let (head, rest) = self.0.split_at_checked(n).ok_or(())?;
        self.0 = rest;
        Ok(head)
    }

    fn next(&mut self) -> Result<Option<Piece<'a>>, ()> {
        if self.0.is_empty() {
            return Ok(None);
        }
        let key = self.varint()?;
        let value = match key & 7 {
            0 => self.varint().map(|_| None)?,
            1 => self.skip(8).map(|_| None)?,
            2 => {
                let n = self.varint()?;
                Some(self.skip(n)?)
            }
            5 => self.skip(4).map(|_| None)?,
            // The start or the end of a group: no descriptor has one, and `prost` skips it. What
            // lies in it counts as if it lay here.
            3 | 4 => None,
            _ => return Err(()),
        };
        Ok(Some((key >> 3, value)))
    }
}

/// Keeps the options that are a name and a value (`deprecated = true`): the others belong to
/// extensions, which nothing here reads, and their values can nest without an end. Default values
/// go too: the pool looks for one of an enumeration among all its values. False when the name of
/// an option has more than [`MAX_PARTS`].
fn only_what_is_read(file: &mut FileDescriptorProto) -> bool {
    fn plain(fit: &mut bool, options: Option<&mut Vec<UninterpretedOption>>) {
        if let Some(options) = options {
            *fit &= options.iter().all(|o| o.name.len() <= MAX_PARTS);
            options.retain(|o| {
                o.aggregate_value.is_none() && matches!(&*o.name, [part] if !part.is_extension)
            });
        }
    }
    macro_rules! plain {
        ($fit:expr, $of:expr) => {
            plain(
                $fit,
                $of.options.as_mut().map(|o| &mut o.uninterpreted_option),
            )
        };
    }
    fn enumeration(fit: &mut bool, e: &mut EnumDescriptorProto) {
        plain!(fit, e);
        e.value.iter_mut().for_each(|v| plain!(fit, v));
    }
    fn fields(fit: &mut bool, all: &mut [FieldDescriptorProto]) {
        for f in all {
            plain!(fit, f);
            f.default_value = None;
        }
    }
    fn message(fit: &mut bool, m: &mut DescriptorProto) {
        plain!(fit, m);
        fields(fit, &mut m.field);
        fields(fit, &mut m.extension);
        m.oneof_decl.iter_mut().for_each(|o| plain!(fit, o));
        m.extension_range.iter_mut().for_each(|r| plain!(fit, r));
        m.enum_type.iter_mut().for_each(|e| enumeration(fit, e));
        m.nested_type.iter_mut().for_each(|m| message(fit, m));
    }
    let mut fit = true;
    plain!(&mut fit, file);
    fields(&mut fit, &mut file.extension);
    let enums = file.enum_type.iter_mut();
    enums.for_each(|e| enumeration(&mut fit, e));
    let messages = file.message_type.iter_mut();
    messages.for_each(|m| message(&mut fit, m));
    for service in &mut file.service {
        plain!(&mut fit, service);
        let methods = service.method.iter_mut();
        methods.for_each(|m| plain!(&mut fit, m));
    }
    fit
}

/// `path` below `root`, without `.` and `..`; `..` never leaves the files given.
fn join(root: &str, path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in root.split(['/', '\\']).chain(path.split(['/', '\\'])) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    parts.join("/")
}

fn built_in(name: &str) -> bool {
    GoogleFileResolver::new().open_file(name).is_ok()
}

/// The schema of `files`, whose imports are names among them or built in.
pub fn assemble(files: Vec<FileDescriptorProto>) -> Result<Schema, Refused> {
    build(files, |_, _| None)
}

/// [`assemble`]; `line` finds the line of what lies at a path in a file.
fn build(
    files: Vec<FileDescriptorProto>,
    line: impl Fn(&str, &[i32]) -> Option<u32>,
) -> Result<Schema, Refused> {
    let mut wait: BTreeMap<String, FileDescriptorProto> = BTreeMap::new();
    for file in files {
        let name = file.name().to_owned();
        if built_in(&name) {
            continue;
        }
        if file.package() == GOOGLE {
            let why = "it declares google.protobuf, whose types are built in";
            return Err(Refused::bad(&name, why));
        }
        // A set or a server may repeat a file.
        if wait.get(&name).is_some_and(|had| *had != file) {
            return Err(Refused::bad(&name, "two files have this name"));
        }
        wait.insert(name, file);
    }
    let google = GoogleFileResolver::new();
    let mut missing = BTreeSet::new();
    let mut names: Vec<(String, Rc<str>)> = Vec::new();
    for (by, file) in &wait {
        let by: Rc<str> = by.as_str().into();
        names.extend(file.dependency.iter().map(|d| (d.clone(), Rc::clone(&by))));
    }
    while let Some((name, by)) = names.pop() {
        if wait.contains_key(&name) {
            continue;
        }
        let Ok(file) = google.open_file(&name) else {
            missing.insert((shown(&name), shown(&by)));
            if missing.len() > MAX_MISSING {
                missing.pop_last();
            }
            continue;
        };
        let file = file.file_descriptor_proto().clone();
        let by: Rc<str> = name.as_str().into();
        names.extend(file.dependency.iter().map(|d| (d.clone(), Rc::clone(&by))));
        wait.insert(name, file);
    }
    if !missing.is_empty() {
        return Err(Refused::Missing(missing.into_iter().collect()));
    }
    if wait.len() > MAX_FILES {
        return Err(too_many());
    }
    weigh(wait.values())?;
    let files = in_order(wait)?;
    let mut pool = DescriptorPool::new();
    pool.add_file_descriptor_protos(files)
        .map_err(|e| Refused::Bad {
            line: e
                .file()
                .zip(e.path())
                .and_then(|(file, path)| line(file, path)),
            file: e.file().map(str::to_owned),
            message: e.to_string(),
        })?;
    // As the pool has them, with every type's full name: the same schema gives the same bytes,
    // from files, from a set and from reflection.
    let mut bytes = Vec::new();
    for file in pool.files() {
        let file = file.file_descriptor_proto().clone();
        if bytes.len() + file.encoded_len() > MAX_BYTES {
            return Err(Refused::bad("", "the schema is over 16 MiB"));
        }
        let one = FileDescriptorSet { file: vec![file] };
        bytes.extend(one.encode_to_vec());
    }
    Ok(Schema { pool, bytes })
}

/// A full name: its length and its dots.
#[derive(Clone, Copy, Default)]
struct Scope {
    len: usize,
    dots: usize,
}

impl Scope {
    fn with(self, name: &str) -> Scope {
        let dots = name.bytes().filter(|b| *b == b'.').count();
        Scope {
            len: self.len + 1 + name.len(),
            dots: self.dots + 1 + dots,
        }
    }
}

/// What the pool will keep and do for the files so far.
#[derive(Default)]
struct Weight {
    /// The length of the name of the file being read, which every error repeats.
    file: usize,
    elements: usize,
    names: usize,
    tried: usize,
    steps: usize,
    clashes: usize,
    moved: usize,
    extensions: usize,
    ranges: usize,
}

impl Weight {
    fn name(&mut self, scope: Scope, name: &str) -> Scope {
        let full = scope.with(name);
        self.elements += 1;
        self.names += self.file + full.len;
        full
    }

    /// `name` stands for a type at `scope`: without a leading dot the pool tries it below each
    /// part of the scope, and keeps the name it finds.
    fn refers(&mut self, scope: Scope, name: &str) {
        self.names += scope.len + name.len();
        if !name.starts_with('.') && !name.is_empty() {
            let each = (scope.dots + 2).saturating_mul(scope.len + name.len());
            self.tried = self.tried.saturating_add(each);
        }
    }

    fn fields(&mut self, scope: Scope, fields: &[FieldDescriptorProto]) {
        for f in fields {
            let at = self.name(scope, f.name());
            self.names += f.json_name().len();
            self.refers(at, f.type_name());
            self.refers(at, f.extendee());
        }
    }

    /// `numbers` against `ranges`, each with its first and its last number.
    fn reserved(
        &mut self,
        numbers: impl ExactSizeIterator<Item = i32>,
        ranges: &[impl Fn(i32) -> bool],
    ) {
        self.steps = self.steps.saturating_add(numbers.len() * ranges.len());
        if self.steps <= MAX_STEPS {
            for n in numbers {
                self.clashes += ranges.iter().filter(|has| has(n)).count();
            }
        }
    }

    fn enumeration(&mut self, scope: Scope, e: &EnumDescriptorProto) {
        self.name(scope, e.name());
        for v in &e.value {
            self.name(scope, v.name());
        }
        let ranges: Vec<_> = e
            .reserved_range
            .iter()
            .map(|r| move |n| r.start() <= n && n <= r.end())
            .collect();
        self.reserved(e.value.iter().map(|v| v.number()), &ranges);
        if !e.value.is_sorted_by(|a, b| a.number() < b.number()) {
            let moved = e.value.len().saturating_mul(e.value.len());
            self.moved = self.moved.saturating_add(moved);
        }
    }

    fn message(&mut self, scope: Scope, m: &DescriptorProto) {
        let scope = self.name(scope, m.name());
        self.fields(scope, &m.field);
        self.fields(scope, &m.extension);
        let ranges: Vec<_> = m
            .reserved_range
            .iter()
            .map(|r| move |n| r.start() <= n && n < r.end())
            .collect();
        self.reserved(m.field.iter().map(|f| f.number()), &ranges);
        self.steps = self
            .steps
            .saturating_add(m.field.len() * m.extension_range.len());
        self.extensions += m.extension.len();
        self.ranges = self.ranges.max(ranges.len() + m.extension_range.len());
        for o in &m.oneof_decl {
            self.name(scope, o.name());
        }
        m.enum_type.iter().for_each(|e| self.enumeration(scope, e));
        m.nested_type.iter().for_each(|m| self.message(scope, m));
    }

    fn service(&mut self, scope: Scope, s: &ServiceDescriptorProto) {
        let scope = self.name(scope, s.name());
        for m in &s.method {
            let at = self.name(scope, m.name());
            self.refers(at, m.input_type());
            self.refers(at, m.output_type());
        }
    }

    fn too_much(&self) -> bool {
        self.elements > MAX_ELEMENTS
            || self.names > MAX_NAMES
            || self.tried > MAX_TRIED
            || self.steps > MAX_STEPS
            || self.clashes > MAX_CLASHES
            || self.moved > MAX_MOVED
            || self.extensions.saturating_mul(self.ranges) > MAX_EXTENDED
    }
}

/// Refuses what would make the pool take more memory or time than its size says.
fn weigh<'a>(files: impl Iterator<Item = &'a FileDescriptorProto>) -> Result<(), Refused> {
    let mut w = Weight::default();
    for file in files {
        let lists = [
            file.dependency.len(),
            file.public_dependency.len(),
            file.weak_dependency.len(),
        ];
        if file.package().len() > MAX_PACKAGE || lists.iter().any(|n| *n > MAX_FILES) {
            return Err(too_much(file.name()));
        }
        w.file = file.name().len();
        let scope = Scope::default().with(file.package());
        w.fields(scope, &file.extension);
        w.extensions += file.extension.len();
        file.enum_type.iter().for_each(|e| w.enumeration(scope, e));
        file.message_type.iter().for_each(|m| w.message(scope, m));
        file.service.iter().for_each(|s| w.service(scope, s));
        if w.too_much() {
            return Err(too_much(file.name()));
        }
    }
    Ok(())
}

/// The files with every import before its importer, else by name. Refuses imports in a circle and
/// more than [`MAX_WALKED`] names on the way: for each import of a file the pool looks up all the
/// imports of the imported one, and goes on through its public ones, by every path.
fn in_order(
    mut wait: BTreeMap<String, FileDescriptorProto>,
) -> Result<Vec<FileDescriptorProto>, Refused> {
    let mut left: HashMap<String, usize> = HashMap::new();
    let mut needed_by: HashMap<String, Vec<String>> = HashMap::new();
    let mut ready: BTreeSet<String> = BTreeSet::new();
    for (name, file) in &wait {
        let imports: BTreeSet<&String> = file.dependency.iter().collect();
        if imports.is_empty() {
            ready.insert(name.clone());
        }
        left.insert(name.clone(), imports.len());
        for import in imports {
            needed_by
                .entry(import.clone())
                .or_default()
                .push(name.clone());
        }
    }
    let mut paths: HashMap<String, usize> = HashMap::new();
    let mut walked = 0usize;
    let mut out = Vec::with_capacity(wait.len());
    while let Some(name) = ready.pop_first() {
        for by in needed_by.remove(&name).unwrap_or_default() {
            let left = left.get_mut(&by).expect("every file is counted");
            *left -= 1;
            if *left == 0 {
                ready.insert(by);
            }
        }
        let file = wait.remove(&name).expect("a file is ready once");
        let of = |import: &String| paths.get(import).copied().unwrap_or(1);
        let lists = file.dependency.len() * file.public_dependency.len();
        let looked_up = file.dependency.iter().map(|d| 1 + d.len() / 64);
        let looked_up = 1 + lists / 16 + looked_up.sum::<usize>();
        for import in &file.dependency {
            walked = walked.saturating_add(of(import));
        }
        let public = file.public_dependency.iter();
        let own = public
            .filter_map(|n| file.dependency.get(usize::try_from(*n).ok()?))
            .fold(looked_up, |sum, import| sum.saturating_add(of(import)));
        if walked > MAX_WALKED || own > MAX_WALKED {
            return Err(too_much(&name));
        }
        paths.insert(name, own);
        out.push(file);
    }
    match wait.keys().next() {
        Some(name) => Err(Refused::bad(name, "its imports go in a circle")),
        None => Ok(out),
    }
}

/// An error of the parser with its line.
fn in_source(path: &str, text: &str, e: &protox::Error) -> Refused {
    use miette::Diagnostic as _;
    let at = e.labels().and_then(|mut l| l.next()).map(|l| l.offset());
    let line = at.and_then(|at| text.as_bytes().get(..at)).map(|before| {
        let lines = before.iter().filter(|b| **b == b'\n').count();
        u32::try_from(lines + 1).unwrap_or(u32::MAX)
    });
    let help = e.help().map_or(String::new(), |help| format!(": {help}"));
    Refused::Bad {
        file: Some(path.to_owned()),
        line,
        message: format!("{e}{help}"),
    }
}

#[cfg(test)]
mod tests;
