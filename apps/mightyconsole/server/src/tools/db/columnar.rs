//! `db.export`'s binary formats (DOC-19 §4.3): Parquet (zstd, one file; DOC-33 Open question 53)
//! and the Arrow IPC file format, written batch by batch into memory that the caller drains.
//!
//! The driver's Arrow types are kept, with NULL: integers, floats, bool, text, bytea, date, time,
//! timestamp without and with zone, uuid. `numeric(p,s)` with `p` up to 38 becomes a decimal and
//! `json`/`jsonb` carry the JSON extension type. Every other type (numeric without a declared
//! precision, or above 38, interval, arrays, enums, ...) stays the text PostgreSQL sent.
//!
//! The columns' types are written before the first row, so a value they cannot hold (`NaN` in a
//! decimal, an infinite date or timestamp, the time `24:00:00`) stops the export and names the
//! column: nothing is changed or dropped in silence.

use std::sync::Arc;

use arrow_array::cast::AsArray;
use arrow_array::types::{Date32Type, Time64MicrosecondType, TimestampMicrosecondType};
use arrow_array::{ArrayRef, Decimal128Array, RecordBatch, RecordBatchOptions};
use arrow_ipc::writer::FileWriter;
use arrow_schema::{DataType, Field, Schema, SchemaRef, TimeUnit};
use db_driver_postgres::{TYPE_MODIFIER_METADATA, TYPE_OID_METADATA};
use parquet::arrow::ArrowWriter;
use parquet::basic::{Compression, ZstdLevel};
use parquet::file::properties::WriterProperties;

use super::export::EncodeError;

/// A Parquet row group is closed once its encoded rows reach this: what the writer holds.
const ROW_GROUP_BYTES: usize = 8 << 20;
const DAY_MICROS: i64 = 86_400_000_000;

enum Writer {
    Parquet(Box<ArrowWriter<Vec<u8>>>),
    Arrow(Box<FileWriter<Vec<u8>>>),
}

/// The open file: its writer and the schema written to it.
struct Open {
    writer: Writer,
    schema: SchemaRef,
}

/// Writes one Parquet or Arrow IPC file; each call returns the bytes it finished.
pub struct Columnar {
    parquet: bool,
    open: Option<Open>,
    rows: u64,
}

fn failed<E>(_: E) -> EncodeError {
    EncodeError::UnsupportedType
}

/// `(precision, scale)` of a `numeric` column whose declared type a decimal holds.
fn decimal_of(field: &Field) -> Option<(u8, i8)> {
    let meta = field.metadata();
    if meta.get(TYPE_OID_METADATA)? != "1700" {
        return None;
    }
    // PostgreSQL's numeric typmod: precision above 16 bits, an 11-bit signed scale, both +4.
    let typmod = meta.get(TYPE_MODIFIER_METADATA)?.parse::<i32>().ok()? - 4;
    let precision = (typmod >> 16) & 0xffff;
    let scale = ((typmod & 0x7ff) ^ 1024) - 1024;
    // A negative scale, or one above the precision, has no safe match in every reader.
    if !(1..=38).contains(&precision) || !(0..=precision).contains(&scale) {
        return None;
    }
    Some((precision as u8, scale as i8))
}

fn output_field(field: &Field) -> Field {
    if let Some((p, s)) = decimal_of(field) {
        return field.clone().with_data_type(DataType::Decimal128(p, s));
    }
    let oid = field.metadata().get(TYPE_OID_METADATA);
    if oid.is_some_and(|oid| oid == "114" || oid == "3802") {
        let mut meta = field.metadata().clone();
        meta.insert("ARROW:extension:name".to_owned(), "arrow.json".to_owned());
        meta.insert("ARROW:extension:metadata".to_owned(), String::new());
        return field.clone().with_metadata(meta);
    }
    field.clone()
}

/// `text` (PostgreSQL's plain decimal) as the unscaled integer; `None` for `NaN` or a value the
/// declared precision and scale do not hold.
fn unscaled(text: &str, precision: u8, scale: i8) -> Option<i128> {
    let (negative, body) = match text.strip_prefix('-') {
        Some(body) => (true, body),
        None => (false, text),
    };
    let (int, frac) = body.split_once('.').unwrap_or((body, ""));
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    let pad = usize::try_from(scale).ok()?.checked_sub(frac.len())?;
    if int.is_empty() || !digits(int) || !digits(frac) {
        return None;
    }
    let value: i128 = format!("{int}{frac}{:0<pad$}", "").parse().ok()?;
    (value < 10_i128.checked_pow(u32::from(precision))?).then_some(if negative {
        -value
    } else {
        value
    })
}

/// The column as its output type, or [`EncodeError::Unrepresentable`] with its one-based number.
fn convert(array: &ArrayRef, to: &DataType, column: usize) -> Result<ArrayRef, EncodeError> {
    let refused = EncodeError::Unrepresentable(column + 1);
    match to {
        DataType::Decimal128(p, s) => {
            let values = array
                .as_string_opt::<i32>()
                .ok_or(EncodeError::Decode)?
                .iter()
                .map(|v| match v {
                    Some(v) => unscaled(v, *p, *s).map(Some).ok_or(refused),
                    None => Ok(None),
                })
                .collect::<Result<Vec<_>, _>>()?;
            let decimals = Decimal128Array::from(values)
                .with_precision_and_scale(*p, *s)
                .map_err(failed)?;
            return Ok(Arc::new(decimals));
        }
        // The driver's stand-ins for PostgreSQL's infinities are the type's extremes.
        DataType::Date32 => {
            let dates = array.as_primitive::<Date32Type>();
            if dates
                .iter()
                .flatten()
                .any(|d| d == i32::MIN || d == i32::MAX)
            {
                return Err(refused);
            }
        }
        DataType::Timestamp(TimeUnit::Microsecond, _) => {
            let stamps = array.as_primitive::<TimestampMicrosecondType>();
            if stamps
                .iter()
                .flatten()
                .any(|t| t == i64::MIN || t == i64::MAX)
            {
                return Err(refused);
            }
        }
        DataType::Time64(TimeUnit::Microsecond) => {
            let times = array.as_primitive::<Time64MicrosecondType>();
            if times.iter().flatten().any(|t| t >= DAY_MICROS) {
                return Err(refused);
            }
        }
        _ => {}
    }
    Ok(Arc::clone(array))
}

impl Columnar {
    pub fn new(parquet: bool) -> Self {
        Columnar {
            parquet,
            open: None,
            rows: 0,
        }
    }

    pub fn rows(&self) -> u64 {
        self.rows
    }

    fn open(&mut self, schema: &Schema) -> Result<&mut Open, EncodeError> {
        if schema.fields().is_empty() {
            return Err(EncodeError::NoColumns);
        }
        if self.open.is_none() {
            let fields: Vec<Field> = schema.fields().iter().map(|f| output_field(f)).collect();
            let schema = Arc::new(Schema::new(fields));
            let writer = if self.parquet {
                let props = WriterProperties::builder()
                    .set_compression(Compression::ZSTD(ZstdLevel::default()))
                    .build();
                let w = ArrowWriter::try_new(Vec::new(), Arc::clone(&schema), Some(props));
                Writer::Parquet(Box::new(w.map_err(failed)?))
            } else {
                let w = FileWriter::try_new(Vec::new(), &schema);
                Writer::Arrow(Box::new(w.map_err(failed)?))
            };
            self.open = Some(Open { writer, schema });
        }
        self.open.as_mut().ok_or(EncodeError::UnsupportedType)
    }

    pub fn encode(&mut self, batch: &RecordBatch) -> Result<Vec<u8>, EncodeError> {
        let open = self.open(&batch.schema())?;
        let columns = batch
            .columns()
            .iter()
            .zip(open.schema.fields())
            .enumerate()
            .map(|(i, (array, field))| convert(array, field.data_type(), i))
            .collect::<Result<Vec<_>, _>>()?;
        let options = RecordBatchOptions::new().with_row_count(Some(batch.num_rows()));
        let out = RecordBatch::try_new_with_options(Arc::clone(&open.schema), columns, &options)
            .map_err(failed)?;
        let bytes = match &mut open.writer {
            Writer::Parquet(w) => {
                w.write(&out).map_err(failed)?;
                if w.in_progress_size() >= ROW_GROUP_BYTES {
                    w.flush().map_err(failed)?;
                }
                w.sync().map_err(failed)?;
                std::mem::take(w.inner_mut())
            }
            Writer::Arrow(w) => {
                w.write(&out).map_err(failed)?;
                std::mem::take(w.get_mut())
            }
        };
        self.rows += batch.num_rows() as u64;
        Ok(bytes)
    }

    /// The end of the file (its footer); `schema` makes one for a result without rows.
    pub fn finish(&mut self, schema: &Schema) -> Result<Vec<u8>, EncodeError> {
        self.open(schema)?;
        Ok(match self.open.take().map(|o| o.writer) {
            Some(Writer::Parquet(w)) => w.into_inner().map_err(failed)?,
            Some(Writer::Arrow(mut w)) => {
                w.finish().map_err(failed)?;
                std::mem::take(w.get_mut())
            }
            None => Vec::new(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_decimal_keeps_every_digit_and_refuses_what_it_cannot_hold() {
        assert_eq!(unscaled("-12.30", 5, 2), Some(-1230));
        assert_eq!(unscaled("0", 5, 2), Some(0));
        let max = "9".repeat(38);
        assert_eq!(unscaled(&max, 38, 0), max.parse().ok());
        for bad in ["NaN", "Infinity", "1.234", "1000.00", ""] {
            assert_eq!(unscaled(bad, 5, 2), None, "{bad}");
        }
    }

    #[test]
    fn a_result_without_columns_is_refused_in_both_formats() {
        for parquet in [true, false] {
            let end = Columnar::new(parquet).finish(&Schema::empty());
            assert_eq!(end, Err(EncodeError::NoColumns));
        }
    }

    #[test]
    fn only_a_declared_numeric_that_fits_is_a_decimal() {
        let numeric = |typmod: Option<i32>| {
            let mut meta = std::collections::HashMap::from([(
                TYPE_OID_METADATA.to_owned(),
                "1700".to_owned(),
            )]);
            if let Some(t) = typmod {
                meta.insert(TYPE_MODIFIER_METADATA.to_owned(), t.to_string());
            }
            decimal_of(&Field::new("n", DataType::Utf8, true).with_metadata(meta))
        };
        let typmod = |p: i32, s: i32| Some(((p << 16) | (s & 0x7ff)) + 4);
        assert_eq!(numeric(typmod(12, 2)), Some((12, 2)));
        assert_eq!(numeric(typmod(38, 38)), Some((38, 38)));
        assert_eq!(numeric(None), None);
        assert_eq!(numeric(typmod(39, 0)), None);
        assert_eq!(numeric(typmod(5, -2)), None);
        assert_eq!(numeric(typmod(2, 5)), None);
    }
}
