//! The values made at send time (DOC-30 §3.17.3, DOC-40 §4.6): our own seven and every name of
//! Postman's list, spelled as there, so that an imported collection works. The word lists are
//! here: nothing is fetched. Two rules differ from Postman: an image's address is at
//! `example.com`, not at a picture service, and bank numbers, phone numbers and addresses are
//! made up and may not be valid.

use time::OffsetDateTime;

/// How a value is made.
enum Make {
    /// One of these.
    Word(&'static [&'static str]),
    /// Text with other values in it, `{$randomNoun}`, and `#` for a digit.
    Text(&'static str),
    By(fn() -> String),
}
use Make::{By, Text, Word};

fn random_u64() -> u64 {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).expect("OS randomness");
    u64::from_le_bytes(bytes)
}

/// From 0 to `n` - 1.
fn below(n: usize) -> usize {
    usize::try_from(random_u64() % n.max(1) as u64).unwrap_or(0)
}

fn between(from: usize, to: usize) -> usize {
    from + below(to - from + 1)
}

fn pick<'a>(words: &[&'a str]) -> &'a str {
    words[below(words.len())]
}

fn letters(n: usize, from: &[u8]) -> String {
    (0..n)
        .map(|_| char::from(from[below(from.len())]))
        .collect()
}

/// `n` values of `name`, `by` between them.
fn several(name: &str, n: usize, by: &str) -> String {
    let all: Vec<String> = (0..n).filter_map(|_| make(name)).collect();
    all.join(by)
}

const LOWER: &[u8] = b"abcdefghijklmnopqrstuvwxyz";
const UPPER: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS: &[u8] = b"0123456789";
const HEX: &[u8] = b"0123456789abcdef";
const ALNUM: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

fn uuid() -> String {
    // Version 4 and its variant (RFC 9562).
    format!(
        "{}-{}-4{}-{}{}-{}",
        letters(8, HEX),
        letters(4, HEX),
        letters(3, HEX),
        letters(1, b"89ab"),
        letters(3, HEX),
        letters(12, HEX)
    )
}

/// A time as JavaScript writes one, which is what Postman gives.
fn date(seconds_from_now: i64) -> String {
    let at = OffsetDateTime::now_utc() + time::Duration::seconds(seconds_from_now);
    let (day, month) = (at.weekday().to_string(), at.month().to_string());
    format!(
        "{} {} {:02} {} {:02}:{:02}:{:02} GMT+0000 (Coordinated Universal Time)",
        &day[..3],
        &month[..3],
        at.day(),
        at.year(),
        at.hour(),
        at.minute(),
        at.second()
    )
}

/// Up to `days` in seconds, never 0.
fn seconds(days: usize) -> i64 {
    i64::try_from(between(1, days * 86_400)).unwrap_or(1)
}

fn degrees(most: usize) -> String {
    let n = between(0, 2 * most * 10_000);
    let n = i64::try_from(n).unwrap_or(0) - i64::try_from(most * 10_000).unwrap_or(0);
    let sign = if n < 0 { "-" } else { "" };
    format!("{sign}{}.{:04}", n.abs() / 10_000, n.abs() % 10_000)
}

fn sentence() -> String {
    let words = several("$randomLoremWord", between(4, 10), " ");
    let (first, rest) = words.split_at(1);
    format!("{}{rest}.", first.to_uppercase())
}

fn sentences(from: usize, to: usize) -> String {
    let all: Vec<String> = (0..between(from, to)).map(|_| sentence()).collect();
    all.join(" ")
}

const FIRST: &[&str] = &[
    "Alex", "Amara", "Chloe", "Diego", "Elena", "Farid", "Grace", "Hana", "Ivan", "Jonas", "Kim",
    "Linh", "Marta", "Noah", "Olivia", "Priya", "Quinn", "Rosa", "Sam", "Tariq", "Uma", "Victor",
    "Wendy", "Yusuf",
];
const LAST: &[&str] = &[
    "Anders", "Brown", "Costa", "Dubois", "Evans", "Fischer", "Garcia", "Hughes", "Ito", "Jensen",
    "Khan", "Larsen", "Morgan", "Nguyen", "Okafor", "Patel", "Rossi", "Silva", "Taylor", "Tran",
    "Walker", "Young",
];
const CITIES: &[&str] = &[
    "Accra",
    "Bergen",
    "Cusco",
    "Da Nang",
    "Edinburgh",
    "Fukuoka",
    "Ghent",
    "Hobart",
    "Izmir",
    "Kyoto",
    "Lyon",
    "Malaga",
    "Nairobi",
    "Oslo",
    "Porto",
    "Quito",
    "Riga",
    "Split",
    "Tampere",
    "Utrecht",
];
const WORDS: &[&str] = &[
    "apple", "bridge", "cloud", "delta", "ember", "forest", "garden", "harbor", "island", "jungle",
    "kernel", "ladder", "meadow", "needle", "ocean", "pepper", "quartz", "river", "signal",
    "timber", "valley", "window",
];
const NOUNS: &[&str] = &[
    "alarm",
    "array",
    "bandwidth",
    "bus",
    "capacitor",
    "card",
    "driver",
    "feed",
    "firewall",
    "hard drive",
    "interface",
    "matrix",
    "microchip",
    "monitor",
    "panel",
    "pixel",
    "port",
    "program",
    "protocol",
    "sensor",
    "system",
    "transmitter",
];
const VERBS: &[&str] = &[
    "back up",
    "bypass",
    "calculate",
    "compress",
    "connect",
    "copy",
    "generate",
    "hack",
    "index",
    "input",
    "navigate",
    "override",
    "parse",
    "program",
    "quantify",
    "reboot",
    "synthesize",
    "transmit",
];
const ING: &[&str] = &[
    "backing up",
    "bypassing",
    "calculating",
    "compressing",
    "connecting",
    "copying",
    "generating",
    "indexing",
    "navigating",
    "overriding",
    "parsing",
    "programming",
    "quantifying",
    "rebooting",
    "synthesizing",
    "transmitting",
];
const ADJECTIVES: &[&str] = &[
    "auxiliary",
    "back-end",
    "bluetooth",
    "cross-platform",
    "digital",
    "haptic",
    "mobile",
    "multi-byte",
    "neural",
    "online",
    "open-source",
    "optical",
    "primary",
    "redundant",
    "solid state",
    "virtual",
    "wireless",
];
const LOREM: &[&str] = &[
    "ad",
    "aliquam",
    "amet",
    "aut",
    "consequatur",
    "dolor",
    "dolorem",
    "ea",
    "enim",
    "esse",
    "et",
    "excepturi",
    "fuga",
    "in",
    "ipsum",
    "laborum",
    "lorem",
    "magni",
    "nihil",
    "omnis",
    "quia",
    "quo",
    "ratione",
    "sed",
    "sint",
    "sit",
    "tempora",
    "ut",
    "velit",
    "vero",
    "voluptas",
];
const SUFFIXES: &[&str] = &["Group", "Inc", "LLC", "and Sons"];
const BS_VERBS: &[&str] = &[
    "aggregate",
    "deliver",
    "deploy",
    "drive",
    "enable",
    "engage",
    "extend",
    "harness",
    "integrate",
    "leverage",
    "monetize",
    "optimize",
    "scale",
    "streamline",
    "synergize",
    "transform",
];
const BS_ADJECTIVES: &[&str] = &[
    "24/7",
    "B2B",
    "best-of-breed",
    "clicks-and-mortar",
    "cross-media",
    "customized",
    "end-to-end",
    "frictionless",
    "global",
    "holistic",
    "mission-critical",
    "one-to-one",
    "real-time",
    "scalable",
    "turn-key",
    "viral",
];
const BS_NOUNS: &[&str] = &[
    "action-items",
    "channels",
    "communities",
    "convergence",
    "deliverables",
    "e-markets",
    "experiences",
    "infrastructures",
    "initiatives",
    "networks",
    "paradigms",
    "platforms",
    "portals",
    "schemas",
    "solutions",
    "synergies",
    "systems",
    "users",
];
const CATCH_ADJECTIVES: &[&str] = &[
    "Adaptive",
    "Automated",
    "Balanced",
    "Centralized",
    "Compatible",
    "Configurable",
    "Devolved",
    "Enhanced",
    "Ergonomic",
    "Integrated",
    "Managed",
    "Modular",
    "Persistent",
    "Reactive",
    "Robust",
    "Seamless",
    "Streamlined",
    "Upgradable",
    "Versatile",
];
const CATCH_DESCRIPTORS: &[&str] = &[
    "24 hour",
    "asynchronous",
    "bandwidth-monitored",
    "client-driven",
    "context-sensitive",
    "dynamic",
    "eco-centric",
    "fault-tolerant",
    "global",
    "high-level",
    "human-resource",
    "intangible",
    "logistical",
    "multi-state",
    "next generation",
    "object-oriented",
    "optimal",
    "radical",
    "scalable",
    "stable",
    "tangible",
    "zero defect",
];
const CATCH_NOUNS: &[&str] = &[
    "ability",
    "adapter",
    "algorithm",
    "alliance",
    "analyzer",
    "application",
    "architecture",
    "array",
    "capability",
    "challenge",
    "circuit",
    "collaboration",
    "conglomeration",
    "core",
    "database",
    "emulation",
    "encoding",
    "extranet",
    "firmware",
    "framework",
    "hub",
    "interface",
    "knowledge base",
    "middleware",
    "model",
    "throughput",
    "toolset",
    "workforce",
];
const JOB_AREAS: &[&str] = &[
    "Accounts",
    "Applications",
    "Brand",
    "Communications",
    "Configuration",
    "Data",
    "Directives",
    "Factors",
    "Infrastructure",
    "Integration",
    "Marketing",
    "Metrics",
    "Mobility",
    "Operations",
    "Optimization",
    "Quality",
    "Research",
    "Response",
    "Security",
    "Solutions",
    "Tactics",
    "Usability",
    "Web",
];
const JOB_DESCRIPTORS: &[&str] = &[
    "Central",
    "Chief",
    "Corporate",
    "Customer",
    "District",
    "Dynamic",
    "Forward",
    "Future",
    "Global",
    "Human",
    "Internal",
    "International",
    "Investor",
    "Lead",
    "Legacy",
    "National",
    "Principal",
    "Product",
    "Regional",
    "Senior",
];
const JOB_TYPES: &[&str] = &[
    "Administrator",
    "Agent",
    "Analyst",
    "Architect",
    "Assistant",
    "Associate",
    "Consultant",
    "Coordinator",
    "Designer",
    "Developer",
    "Director",
    "Engineer",
    "Executive",
    "Facilitator",
    "Liaison",
    "Manager",
    "Officer",
    "Planner",
    "Producer",
    "Representative",
    "Specialist",
    "Strategist",
    "Supervisor",
    "Technician",
];
const COLORS: &[&str] = &[
    "azure",
    "black",
    "blue",
    "cyan",
    "fuchsia",
    "gold",
    "green",
    "grey",
    "indigo",
    "ivory",
    "lavender",
    "lime",
    "magenta",
    "maroon",
    "olive",
    "orange",
    "orchid",
    "pink",
    "plum",
    "purple",
    "red",
    "salmon",
    "silver",
    "tan",
    "teal",
    "turquoise",
    "violet",
    "white",
    "yellow",
];
const PRODUCTS: &[&str] = &[
    "Bacon", "Ball", "Bike", "Car", "Chair", "Cheese", "Chicken", "Chips", "Computer", "Fish",
    "Gloves", "Hat", "Keyboard", "Mouse", "Pants", "Pizza", "Salad", "Sausages", "Shirt", "Shoes",
    "Soap", "Table", "Towels", "Tuna",
];
const PRODUCT_ADJECTIVES: &[&str] = &[
    "Awesome",
    "Ergonomic",
    "Fantastic",
    "Generic",
    "Gorgeous",
    "Handcrafted",
    "Handmade",
    "Incredible",
    "Intelligent",
    "Licensed",
    "Practical",
    "Refined",
    "Rustic",
    "Sleek",
    "Small",
    "Tasty",
    "Unbranded",
];
const MATERIALS: &[&str] = &[
    "Concrete", "Cotton", "Fresh", "Frozen", "Granite", "Metal", "Plastic", "Rubber", "Soft",
    "Steel", "Wooden",
];
const DEPARTMENTS: &[&str] = &[
    "Automotive",
    "Baby",
    "Beauty",
    "Books",
    "Clothing",
    "Computers",
    "Electronics",
    "Games",
    "Garden",
    "Grocery",
    "Health",
    "Home",
    "Industrial",
    "Jewelery",
    "Kids",
    "Movies",
    "Music",
    "Outdoors",
    "Shoes",
    "Sports",
    "Tools",
    "Toys",
];
const DOMAIN_SUFFIXES: &[&str] = &["biz", "com", "info", "name", "net", "org"];
const EXTENSIONS: &[&str] = &[
    "avi", "bin", "bmp", "css", "csv", "doc", "docx", "gif", "gz", "html", "ics", "jar", "jpg",
    "js", "json", "mp3", "mp4", "odt", "pdf", "png", "ppt", "rtf", "svg", "tar", "tiff", "txt",
    "wav", "xls", "xml", "zip",
];
const COMMON_EXTENSIONS: &[&str] = &[
    "gif", "html", "jpeg", "m2a", "m3a", "mp2", "mp3", "mp4", "mpeg", "mpg", "pdf", "png", "wav",
];

/// Every name, ours first.
static ALL: &[(&str, Make)] = &[
    ("$uuid", By(uuid)),
    (
        "$timestamp",
        By(|| (security_types::unix_now_ms() / 1000).to_string()),
    ),
    (
        "$isoTimestamp",
        By(|| {
            let now = OffsetDateTime::now_utc();
            now.format(&time::format_description::well_known::Rfc3339)
                .unwrap_or_default()
        }),
    ),
    ("$randomInt", By(|| below(1001).to_string())),
    ("$randomString", By(|| letters(12, LOWER))),
    (
        "$randomEmail",
        By(|| format!("{}@example.com", letters(10, LOWER))),
    ),
    ("$randomName", Text("{$randomFirstName} {$randomLastName}")),
    // Common
    ("$guid", By(uuid)),
    ("$randomUUID", By(uuid)),
    // Text, numbers and colors
    ("$randomAlphaNumeric", By(|| letters(1, ALNUM))),
    ("$randomBoolean", Word(&["true", "false"])),
    ("$randomColor", Word(COLORS)),
    ("$randomHexColor", By(|| format!("#{}", letters(6, HEX)))),
    (
        "$randomAbbreviation",
        Word(&[
            "ADP", "AGP", "AI", "API", "COM", "CSS", "EXE", "FTP", "GB", "HDD", "HTTP", "IB",
            "JSON", "PCI", "PNG", "RAM", "RSS", "SAS", "SCSI", "SDD", "SMS", "SMTP", "SQL", "SSL",
            "TCP", "THX", "USB", "XML", "XSS",
        ]),
    ),
    // Internet and IP addresses
    (
        "$randomIP",
        By(|| {
            let parts: Vec<String> = (0..4).map(|_| below(256).to_string()).collect();
            parts.join(".")
        }),
    ),
    (
        "$randomIPV6",
        By(|| {
            let parts: Vec<String> = (0..8).map(|_| letters(4, HEX)).collect();
            parts.join(":")
        }),
    ),
    (
        "$randomMACAddress",
        By(|| {
            let parts: Vec<String> = (0..6).map(|_| letters(2, HEX)).collect();
            parts.join(":")
        }),
    ),
    ("$randomPassword", By(|| letters(15, ALNUM))),
    (
        "$randomLocale",
        Word(&[
            "ar", "cs", "da", "de", "en", "es", "fi", "fr", "he", "hu", "it", "ja", "ko", "nl",
            "no", "pl", "pt", "ro", "ru", "sv", "th", "tr", "uk", "vi", "zh",
        ]),
    ),
    (
        "$randomUserAgent",
        Word(&[
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
            "Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0",
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        ]),
    ),
    ("$randomProtocol", Word(&["http", "https"])),
    (
        "$randomSemver",
        By(|| format!("{}.{}.{}", below(10), below(10), below(10))),
    ),
    // Names
    ("$randomFirstName", Word(FIRST)),
    ("$randomLastName", Word(LAST)),
    (
        "$randomFullName",
        Text("{$randomFirstName} {$randomLastName}"),
    ),
    (
        "$randomNamePrefix",
        Word(&["Dr.", "Miss", "Mr.", "Mrs.", "Ms."]),
    ),
    (
        "$randomNameSuffix",
        Word(&[
            "DDS", "DVM", "I", "II", "III", "IV", "Jr.", "MD", "PhD", "Sr.", "V",
        ]),
    ),
    // Profession
    ("$randomJobArea", Word(JOB_AREAS)),
    ("$randomJobDescriptor", Word(JOB_DESCRIPTORS)),
    (
        "$randomJobTitle",
        Text("{$randomJobDescriptor} {$randomJobArea} {$randomJobType}"),
    ),
    ("$randomJobType", Word(JOB_TYPES)),
    // Phone, address and location
    ("$randomPhoneNumber", Text("###-###-####")),
    ("$randomPhoneNumberExt", Text("##-###-###-####")),
    ("$randomCity", Word(CITIES)),
    (
        "$randomStreetName",
        Text("{$randomLastName} {$randomStreetKind}"),
    ),
    (
        "$randomStreetAddress",
        Text("{$randomInt} {$randomStreetName}"),
    ),
    (
        "$randomCountry",
        Word(&[
            "Brazil", "Canada", "Chile", "Denmark", "Egypt", "Finland", "France", "Ghana",
            "Iceland", "India", "Italy", "Japan", "Kenya", "Mexico", "Morocco", "Nepal", "Norway",
            "Peru", "Portugal", "Thailand", "Tunisia", "Uruguay", "Vietnam",
        ]),
    ),
    (
        "$randomCountryCode",
        Word(&[
            "BR", "CA", "CL", "DK", "EG", "FI", "FR", "GH", "IN", "IS", "IT", "JP", "KE", "MA",
            "MX", "NO", "NP", "PE", "PT", "TH", "TN", "UY", "VN",
        ]),
    ),
    ("$randomLatitude", By(|| degrees(90))),
    ("$randomLongitude", By(|| degrees(180))),
    // Images
    (
        "$randomAvatarImage",
        Text("https://example.com/images/avatar-###.jpg"),
    ),
    (
        "$randomImageUrl",
        Text("https://example.com/images/image-###.jpg"),
    ),
    (
        "$randomAbstractImage",
        Text("https://example.com/images/abstract-###.jpg"),
    ),
    (
        "$randomAnimalsImage",
        Text("https://example.com/images/animals-###.jpg"),
    ),
    (
        "$randomBusinessImage",
        Text("https://example.com/images/business-###.jpg"),
    ),
    (
        "$randomCatsImage",
        Text("https://example.com/images/cats-###.jpg"),
    ),
    (
        "$randomCityImage",
        Text("https://example.com/images/city-###.jpg"),
    ),
    (
        "$randomFoodImage",
        Text("https://example.com/images/food-###.jpg"),
    ),
    (
        "$randomNightlifeImage",
        Text("https://example.com/images/nightlife-###.jpg"),
    ),
    (
        "$randomFashionImage",
        Text("https://example.com/images/fashion-###.jpg"),
    ),
    (
        "$randomPeopleImage",
        Text("https://example.com/images/people-###.jpg"),
    ),
    (
        "$randomNatureImage",
        Text("https://example.com/images/nature-###.jpg"),
    ),
    (
        "$randomSportsImage",
        Text("https://example.com/images/sports-###.jpg"),
    ),
    (
        "$randomTransportImage",
        Text("https://example.com/images/transport-###.jpg"),
    ),
    (
        "$randomImageDataUri",
        By(|| {
            format!(
                "data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22640%22%20height%3D%22480%22%3E%3Crect%20width%3D%22100%25%22%20height%3D%22100%25%22%20fill%3D%22%23{}%22%2F%3E%3C%2Fsvg%3E",
                letters(6, HEX)
            )
        }),
    ),
    // Finance
    ("$randomBankAccount", Text("########")),
    (
        "$randomBankAccountName",
        Word(&[
            "Auto Loan Account",
            "Checking Account",
            "Credit Card Account",
            "Home Loan Account",
            "Investment Account",
            "Money Market Account",
            "Personal Loan Account",
            "Savings Account",
        ]),
    ),
    ("$randomCreditCardMask", Text("####")),
    (
        "$randomBankAccountBic",
        By(|| format!("{}{}", letters(6, UPPER), letters(2, UPPER))),
    ),
    (
        "$randomBankAccountIban",
        By(|| {
            let country = pick(&["DE", "FR", "GB", "IT", "NL", "NO", "PT"]);
            format!("{country}{}", letters(between(13, 29), DIGITS))
        }),
    ),
    (
        "$randomTransactionType",
        Word(&["deposit", "invoice", "payment", "withdrawal"]),
    ),
    (
        "$randomCurrencyCode",
        Word(&[
            "AUD", "BRL", "CAD", "CHF", "CLP", "DKK", "EUR", "GBP", "INR", "JPY", "KES", "MXN",
            "NOK", "THB", "USD", "VND",
        ]),
    ),
    (
        "$randomCurrencyName",
        Word(&[
            "Australian Dollar",
            "Baht",
            "Brazilian Real",
            "Canadian Dollar",
            "Danish Krone",
            "Dong",
            "Euro",
            "Indian Rupee",
            "Mexican Peso",
            "Norwegian Krone",
            "Pound Sterling",
            "Swiss Franc",
            "US Dollar",
            "Yen",
        ]),
    ),
    (
        "$randomCurrencySymbol",
        Word(&["$", "£", "¥", "฿", "₫", "€", "₹"]),
    ),
    (
        "$randomBitcoin",
        By(|| {
            let base58 = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
            format!("1{}", letters(between(25, 33), base58))
        }),
    ),
    // Business
    (
        "$randomCompanyName",
        Text("{$randomLastName} {$randomCompanySuffix}"),
    ),
    ("$randomCompanySuffix", Word(SUFFIXES)),
    (
        "$randomBs",
        Text("{$randomBsBuzz} {$randomBsAdjective} {$randomBsNoun}"),
    ),
    ("$randomBsAdjective", Word(BS_ADJECTIVES)),
    ("$randomBsBuzz", Word(BS_VERBS)),
    ("$randomBsNoun", Word(BS_NOUNS)),
    // Catchphrases
    (
        "$randomCatchPhrase",
        Text(
            "{$randomCatchPhraseAdjective} {$randomCatchPhraseDescriptor} {$randomCatchPhraseNoun}",
        ),
    ),
    ("$randomCatchPhraseAdjective", Word(CATCH_ADJECTIVES)),
    ("$randomCatchPhraseDescriptor", Word(CATCH_DESCRIPTORS)),
    ("$randomCatchPhraseNoun", Word(CATCH_NOUNS)),
    // Databases
    (
        "$randomDatabaseColumn",
        Word(&[
            "avatar",
            "category",
            "comment",
            "createdAt",
            "email",
            "group",
            "id",
            "name",
            "password",
            "phone",
            "status",
            "title",
            "token",
            "updatedAt",
        ]),
    ),
    (
        "$randomDatabaseType",
        Word(&[
            "bigint",
            "binary",
            "bit",
            "blob",
            "boolean",
            "date",
            "datetime",
            "decimal",
            "double",
            "enum",
            "float",
            "geometry",
            "int",
            "mediumint",
            "point",
            "real",
            "serial",
            "set",
            "smallint",
            "text",
            "time",
            "timestamp",
            "tinyint",
            "varchar",
        ]),
    ),
    (
        "$randomDatabaseCollation",
        Word(&[
            "ascii_bin",
            "ascii_general_ci",
            "cp1250_bin",
            "cp1250_general_ci",
            "utf8_bin",
            "utf8_general_ci",
            "utf8_unicode_ci",
        ]),
    ),
    (
        "$randomDatabaseEngine",
        Word(&["ARCHIVE", "BLACKHOLE", "CSV", "InnoDB", "MEMORY", "MyISAM"]),
    ),
    // Dates
    ("$randomDateFuture", By(|| date(seconds(365)))),
    ("$randomDatePast", By(|| date(-seconds(365)))),
    ("$randomDateRecent", By(|| date(-seconds(1)))),
    (
        "$randomWeekday",
        Word(&[
            "Monday",
            "Tuesday",
            "Wednesday",
            "Thursday",
            "Friday",
            "Saturday",
            "Sunday",
        ]),
    ),
    (
        "$randomMonth",
        Word(&[
            "January",
            "February",
            "March",
            "April",
            "May",
            "June",
            "July",
            "August",
            "September",
            "October",
            "November",
            "December",
        ]),
    ),
    // Domains, emails and usernames
    (
        "$randomDomainName",
        Text("{$randomDomainWord}.{$randomDomainSuffix}"),
    ),
    ("$randomDomainSuffix", Word(DOMAIN_SUFFIXES)),
    ("$randomDomainWord", Word(WORDS)),
    (
        "$randomExampleEmail",
        By(|| format!("{}@example.com", letters(10, LOWER))),
    ),
    (
        "$randomUserName",
        Text("{$randomFirstName}_{$randomLastName}##"),
    ),
    (
        "$randomUrl",
        Text("{$randomProtocol}://{$randomDomainName}"),
    ),
    // Files and directories
    (
        "$randomFileName",
        Text("{$randomWord}_{$randomWord}.{$randomFileExt}"),
    ),
    (
        "$randomFileType",
        Word(&[
            "application",
            "audio",
            "font",
            "image",
            "message",
            "model",
            "text",
            "video",
        ]),
    ),
    ("$randomFileExt", Word(EXTENSIONS)),
    (
        "$randomCommonFileName",
        Text("{$randomWord}_{$randomWord}.{$randomCommonFileExt}"),
    ),
    (
        "$randomCommonFileType",
        Word(&["application", "audio", "image", "text", "video"]),
    ),
    ("$randomCommonFileExt", Word(COMMON_EXTENSIONS)),
    (
        "$randomFilePath",
        Text("{$randomDirectoryPath}/{$randomFileName}"),
    ),
    (
        "$randomDirectoryPath",
        Word(&[
            "/bin",
            "/etc/defaults",
            "/home/user",
            "/lib",
            "/opt/bin",
            "/usr/local/src",
            "/usr/share",
            "/var/log",
            "/var/spool",
        ]),
    ),
    (
        "$randomMimeType",
        Word(&[
            "application/json",
            "application/pdf",
            "application/xml",
            "application/zip",
            "audio/mpeg",
            "audio/ogg",
            "image/gif",
            "image/jpeg",
            "image/png",
            "text/css",
            "text/csv",
            "text/html",
            "text/plain",
            "video/mp4",
        ]),
    ),
    // Stores
    (
        "$randomPrice",
        By(|| {
            let cents = below(100_001);
            format!("{}.{:02}", cents / 100, cents % 100)
        }),
    ),
    ("$randomProduct", Word(PRODUCTS)),
    ("$randomProductAdjective", Word(PRODUCT_ADJECTIVES)),
    ("$randomProductMaterial", Word(MATERIALS)),
    (
        "$randomProductName",
        Text("{$randomProductAdjective} {$randomProductMaterial} {$randomProduct}"),
    ),
    ("$randomDepartment", Word(DEPARTMENTS)),
    // Grammar
    ("$randomNoun", Word(NOUNS)),
    ("$randomVerb", Word(VERBS)),
    ("$randomIngverb", Word(ING)),
    ("$randomAdjective", Word(ADJECTIVES)),
    ("$randomWord", Word(WORDS)),
    (
        "$randomWords",
        By(|| several("$randomWord", between(2, 5), " ")),
    ),
    (
        "$randomPhrase",
        Text(
            "We need to {$randomVerb} the {$randomAdjective} {$randomAbbreviation} {$randomNoun}!",
        ),
    ),
    // Lorem ipsum
    ("$randomLoremWord", Word(LOREM)),
    (
        "$randomLoremWords",
        By(|| several("$randomLoremWord", 3, " ")),
    ),
    ("$randomLoremSentence", By(sentence)),
    ("$randomLoremSentences", By(|| sentences(2, 6))),
    ("$randomLoremParagraph", By(|| sentences(3, 6))),
    (
        "$randomLoremParagraphs",
        By(|| several("$randomLoremParagraph", 3, "\n \r")),
    ),
    ("$randomLoremText", By(|| sentences(1, 8))),
    (
        "$randomLoremSlug",
        By(|| several("$randomLoremWord", 3, "-")),
    ),
    (
        "$randomLoremLines",
        By(|| {
            let lines: Vec<String> = (0..between(1, 5)).map(|_| sentence()).collect();
            lines.join("\n")
        }),
    ),
];

/// Parts of other values, no names of their own.
static PARTS: &[(&str, Make)] = &[(
    "$randomStreetKind",
    Word(&[
        "Avenue", "Court", "Drive", "Lane", "Road", "Square", "Street", "Way",
    ]),
)];

pub fn is_known(name: &str) -> bool {
    name.starts_with('$') && ALL.iter().any(|(n, _)| *n == name)
}

/// A new value of `name`; none when it is no dynamic value.
pub fn make(name: &str) -> Option<String> {
    is_known(name).then(|| made(name)).flatten()
}

fn made(name: &str) -> Option<String> {
    let (_, how) = ALL.iter().chain(PARTS).find(|(n, _)| *n == name)?;
    Some(match how {
        Word(words) => pick(words).to_owned(),
        By(f) => f(),
        Text(text) => {
            let mut out = String::new();
            let mut rest = *text;
            while let Some(at) = rest.find(['{', '#']) {
                out.push_str(&rest[..at]);
                rest = &rest[at..];
                rest = match rest.strip_prefix('{').and_then(|r| r.split_once('}')) {
                    Some((inner, after)) => {
                        out.push_str(&made(inner).unwrap_or_default());
                        after
                    }
                    None => {
                        out.push_str(&letters(1, DIGITS));
                        &rest[1..]
                    }
                };
            }
            out + rest
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// https://learning.postman.com/docs/tests-and-scripts/write-scripts/variables-list/, read on
    /// 2026-12-28; the same 118 names as postman-collection's dynamic-variables.js.
    const POSTMAN: &str = "guid timestamp isoTimestamp randomUUID randomAlphaNumeric randomBoolean \
        randomInt randomColor randomHexColor randomAbbreviation randomIP randomIPV6 \
        randomMACAddress randomPassword randomLocale randomUserAgent randomProtocol randomSemver \
        randomFirstName randomLastName randomFullName randomNamePrefix randomNameSuffix \
        randomJobArea randomJobDescriptor randomJobTitle randomJobType randomPhoneNumber \
        randomPhoneNumberExt randomCity randomStreetName randomStreetAddress randomCountry \
        randomCountryCode randomLatitude randomLongitude randomAvatarImage randomImageUrl \
        randomAbstractImage randomAnimalsImage randomBusinessImage randomCatsImage \
        randomCityImage randomFoodImage randomNightlifeImage randomFashionImage \
        randomPeopleImage randomNatureImage randomSportsImage randomTransportImage \
        randomImageDataUri randomBankAccount randomBankAccountName randomCreditCardMask \
        randomBankAccountBic randomBankAccountIban randomTransactionType randomCurrencyCode \
        randomCurrencyName randomCurrencySymbol randomBitcoin randomCompanyName \
        randomCompanySuffix randomBs randomBsAdjective randomBsBuzz randomBsNoun \
        randomCatchPhrase randomCatchPhraseAdjective randomCatchPhraseDescriptor \
        randomCatchPhraseNoun randomDatabaseColumn randomDatabaseType randomDatabaseCollation \
        randomDatabaseEngine randomDateFuture randomDatePast randomDateRecent randomWeekday \
        randomMonth randomDomainName randomDomainSuffix randomDomainWord randomEmail \
        randomExampleEmail randomUserName randomUrl randomFileName randomFileType randomFileExt \
        randomCommonFileName randomCommonFileType randomCommonFileExt randomFilePath \
        randomDirectoryPath randomMimeType randomPrice randomProduct randomProductAdjective \
        randomProductMaterial randomProductName randomDepartment randomNoun randomVerb \
        randomIngverb randomAdjective randomWord randomWords randomPhrase randomLoremWord \
        randomLoremWords randomLoremSentence randomLoremSentences randomLoremParagraph \
        randomLoremParagraphs randomLoremText randomLoremSlug randomLoremLines";

    #[test]
    fn every_name_of_postmans_makes_a_whole_value() {
        let names: Vec<String> = POSTMAN
            .split_whitespace()
            .map(|n| format!("${n}"))
            .collect();
        assert_eq!(names.len(), 118);
        for name in &names {
            for _ in 0..20 {
                let value = make(name).unwrap_or_else(|| panic!("{name}"));
                let left = value.is_empty() || value.contains(['{', '}', '$', '#']);
                let own = ["$randomHexColor", "$randomCurrencySymbol"].contains(&name.as_str());
                assert!(!value.is_empty() && (own || !left), "{name}: {value}");
                if name.ends_with("Image") || name == "$randomImageUrl" {
                    assert!(value.starts_with("https://example.com/"), "{value}");
                }
            }
        }
        // And our own, once each.
        let mut all: Vec<&str> = ALL.iter().map(|(n, _)| *n).collect();
        all.sort_unstable();
        all.dedup();
        assert_eq!(all.len(), ALL.len());
        assert_eq!(all.len(), 118 + 3, "$uuid, $randomString, $randomName");
        assert_eq!(make("$randomStreetKind"), None);
        assert_eq!(make("$nope"), None);
    }

    #[test]
    fn a_uuid_is_version_4() {
        let made = uuid();
        assert_eq!((made.len(), made.as_bytes()[14]), (36, b'4'), "{made}");
        assert!(b"89ab".contains(&made.as_bytes()[19]), "{made}");
    }
}
