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
const MAX_ELEMENTS: usize = 500_000;
/// Marks (`.`, `,`, `;`, `{`, `[`) in `.proto` text at most: each makes something in memory.
const MAX_MARKS: usize = 2_000_000;
/// All full names together: a long name counts once for everything declared inside it.
const MAX_NAMES: usize = 64 * 1024 * 1024;
const MAX_PACKAGE: usize = 255;
/// Fields times reserved ranges, and paths through public imports.
const MAX_STEPS: usize = 1_000_000;
/// Missing imports listed.
const MAX_MISSING: usize = 200;
/// Google's own package: only the built-in files may declare it.
const GOOGLE: &str = "google.protobuf";

/// Why files make no schema.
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
            file: (!file.is_empty()).then(|| shown(file)),
            line: None,
            message: shown(&message.into()),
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
    let marks = files.iter().flat_map(|(_, text)| text.bytes());
    if marks.filter(|b| b".,;{[".contains(b)).count() > MAX_MARKS {
        return Err(Refused::bad("", "the files declare too much"));
    }
    let mut parsed: BTreeMap<String, FileDescriptorProto> = BTreeMap::new();
    for (path, text) in files {
        let path = join("", &path);
        let file = File::from_source(&path, &text).map_err(|e| in_source(&path, &text, &e))?;
        let mut file = file.file_descriptor_proto().clone();
        only_plain_options(&mut file);
        if parsed.insert(path.clone(), file).is_some() {
            return Err(Refused::bad(&path, "this path was given twice"));
        }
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
    assemble(parsed.into_values().collect())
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

fn not_a_set() -> Refused {
    Refused::bad("", "not a descriptor set")
}

fn too_many() -> Refused {
    Refused::bad("", format!("more than {MAX_FILES} files"))
}

fn too_much(file: &str) -> Refused {
    Refused::bad(file, "it declares too much")
}

/// Decodes file descriptors, all within one [`MAX_ELEMENTS`] and [`MAX_FILES`].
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
            kept.extend_from_slice(&from[..from.len() - at.0.len()]);
            let kind = match tag {
                4 => Kind::Message,
                5 => Kind::Enum,
                6 => Kind::Service,
                8 => Kind::Options,
                _ => Kind::Leaf,
            };
            self.elements += 1 + count(kind, value, 0, MAX_ELEMENTS).map_err(bad)?;
            if self.elements > MAX_ELEMENTS {
                return Err(too_much(""));
            }
        }
        let mut file = FileDescriptorProto::decode(&*kept).map_err(|_| bad(()))?;
        only_plain_options(&mut file);
        Ok(file)
    }
}

#[derive(Clone, Copy)]
enum Kind {
    Message,
    Enum,
    Service,
    /// A field, a value, a method: of what it holds only its options count.
    Leaf,
    Options,
}

/// The entries below `value` that `prost` would keep something for, up to a little over `max`.
fn count(kind: Kind, value: Option<&[u8]>, depth: usize, max: usize) -> Result<usize, ()> {
    let Some(value) = value else {
        return Ok(0);
    };
    if depth > 100 {
        return Err(());
    }
    let (mut n, mut at) = (0, Wire(value));
    while n <= max {
        let (tag, value) = match (at.next(), kind) {
            (Ok(Some(next)), _) => next,
            // Most likely a text, which was tried as options.
            (Ok(None), _) | (Err(()), Kind::Leaf | Kind::Options) => break,
            (Err(()), _) => return Err(()),
        };
        let below = match (kind, tag) {
            (Kind::Options, _) => {
                n += 1;
                continue;
            }
            (Kind::Leaf, _) => Kind::Options,
            (Kind::Message, 3) => Kind::Message,
            (Kind::Message, 4) => Kind::Enum,
            _ => Kind::Leaf,
        };
        n += usize::from(!matches!(kind, Kind::Leaf));
        n += count(below, value, depth + 1, max.saturating_sub(n))?;
    }
    Ok(n)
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
            // Groups: no descriptor has one.
            _ => return Err(()),
        };
        Ok(Some((key >> 3, value)))
    }
}

/// Keeps the options that are a name and a value (`deprecated = true`): the others belong to
/// extensions, which nothing here reads, and their values can nest without an end.
fn only_plain_options(file: &mut FileDescriptorProto) {
    fn plain(options: Option<&mut Vec<UninterpretedOption>>) {
        if let Some(options) = options {
            options.retain(|o| {
                o.aggregate_value.is_none() && matches!(&*o.name, [part] if !part.is_extension)
            });
        }
    }
    macro_rules! plain {
        ($of:expr) => {
            plain($of.options.as_mut().map(|o| &mut o.uninterpreted_option))
        };
    }
    fn enumeration(e: &mut EnumDescriptorProto) {
        plain!(e);
        e.value.iter_mut().for_each(|v| plain!(v));
    }
    fn fields(all: &mut [FieldDescriptorProto]) {
        all.iter_mut().for_each(|f| plain!(f));
    }
    fn message(m: &mut DescriptorProto) {
        plain!(m);
        fields(&mut m.field);
        fields(&mut m.extension);
        m.oneof_decl.iter_mut().for_each(|o| plain!(o));
        m.extension_range.iter_mut().for_each(|r| plain!(r));
        m.enum_type.iter_mut().for_each(enumeration);
        m.nested_type.iter_mut().for_each(message);
    }
    plain!(file);
    fields(&mut file.extension);
    file.enum_type.iter_mut().for_each(enumeration);
    file.message_type.iter_mut().for_each(message);
    for service in &mut file.service {
        plain!(service);
        service.method.iter_mut().for_each(|m| plain!(m));
    }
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
    let mut missing = Vec::new();
    let mut names: Vec<(String, String)> = Vec::new();
    for (by, file) in &wait {
        names.extend(file.dependency.iter().map(|d| (d.clone(), by.clone())));
    }
    while let Some((name, by)) = names.pop() {
        if wait.contains_key(&name) {
            continue;
        }
        let Ok(file) = google.open_file(&name) else {
            missing.push((shown(&name), shown(&by)));
            continue;
        };
        let file = file.file_descriptor_proto().clone();
        names.extend(file.dependency.iter().map(|d| (d.clone(), name.clone())));
        wait.insert(name, file);
    }
    if !missing.is_empty() {
        missing.sort();
        missing.dedup();
        missing.truncate(MAX_MISSING);
        return Err(Refused::Missing(missing));
    }
    if wait.len() > MAX_FILES {
        return Err(too_many());
    }
    weigh(wait.values())?;
    let files = in_order(wait)?;
    let mut pool = DescriptorPool::new();
    pool.add_file_descriptor_protos(files)
        .map_err(|e| Refused::Bad {
            file: e.file().map(shown),
            line: e.line().and_then(|n| u32::try_from(n + 1).ok()),
            message: shown(&e.to_string()),
        })?;
    // As the pool has them, with every type's full name: the same schema gives the same bytes,
    // from files, from a set and from reflection.
    let mut bytes = Vec::new();
    for file in pool.files() {
        let mut file = file.file_descriptor_proto().clone();
        file.source_code_info = None;
        if bytes.len() + file.encoded_len() > MAX_BYTES {
            return Err(Refused::bad("", "the schema is over 16 MiB"));
        }
        let one = FileDescriptorSet { file: vec![file] };
        bytes.extend(one.encode_to_vec());
    }
    Ok(Schema { pool, bytes })
}

/// Refuses what would make the pool take more memory or time than its size says.
fn weigh<'a>(files: impl Iterator<Item = &'a FileDescriptorProto>) -> Result<(), Refused> {
    #[derive(Default)]
    struct Weight {
        elements: usize,
        names: usize,
        steps: usize,
        extensions: usize,
        ranges: usize,
    }
    impl Weight {
        fn name(&mut self, scope: usize, name: &str) -> usize {
            self.elements += 1;
            self.names += scope + 1 + name.len();
            scope + 1 + name.len()
        }
        fn fields(&mut self, scope: usize, fields: &[FieldDescriptorProto]) {
            for f in fields {
                self.name(scope, f.name());
                self.names += f.json_name().len() + f.type_name().len();
            }
        }
        fn enumeration(&mut self, scope: usize, e: &EnumDescriptorProto) {
            self.name(scope, e.name());
            e.value.iter().for_each(|v| {
                self.name(scope, v.name());
            });
            self.steps += e.value.len() * e.reserved_range.len();
        }
        fn message(&mut self, scope: usize, m: &DescriptorProto) {
            let scope = self.name(scope, m.name());
            self.fields(scope, &m.field);
            self.fields(scope, &m.extension);
            let ranges = m.reserved_range.len() + m.extension_range.len();
            self.steps += m.field.len() * ranges;
            self.extensions += m.extension.len();
            self.ranges = self.ranges.max(ranges);
            m.oneof_decl.iter().for_each(|o| {
                self.name(scope, o.name());
            });
            m.enum_type.iter().for_each(|e| self.enumeration(scope, e));
            m.nested_type.iter().for_each(|m| self.message(scope, m));
        }
        fn service(&mut self, scope: usize, s: &ServiceDescriptorProto) {
            let scope = self.name(scope, s.name());
            s.method.iter().for_each(|m| {
                self.name(scope, m.name());
            });
        }
    }
    let mut w = Weight::default();
    for file in files {
        let scope = file.package().len();
        let imports = file.dependency.len().max(file.public_dependency.len());
        if scope > MAX_PACKAGE || imports > MAX_FILES {
            return Err(too_much(file.name()));
        }
        w.fields(scope, &file.extension);
        w.extensions += file.extension.len();
        file.enum_type.iter().for_each(|e| w.enumeration(scope, e));
        file.message_type.iter().for_each(|m| w.message(scope, m));
        file.service.iter().for_each(|s| w.service(scope, s));
        let steps = w.steps.max(w.extensions.saturating_mul(w.ranges));
        if w.elements > MAX_ELEMENTS || w.names > MAX_NAMES || steps > MAX_STEPS {
            return Err(too_much(file.name()));
        }
    }
    Ok(())
}

/// The files with every import before its importer, else by name. Refuses imports in a circle and
/// more than [`MAX_STEPS`] paths through public imports, each of which the pool walks.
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
        for import in &file.dependency {
            walked = walked.saturating_add(of(import));
        }
        let public = file.public_dependency.iter();
        let own = public
            .filter_map(|n| file.dependency.get(usize::try_from(*n).ok()?))
            .fold(1usize, |sum, import| sum.saturating_add(of(import)));
        if walked > MAX_STEPS || own > MAX_STEPS {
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
        file: Some(shown(path)),
        line,
        message: shown(&format!("{e}{help}")),
    }
}

#[cfg(test)]
mod tests;
