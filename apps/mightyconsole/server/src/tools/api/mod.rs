//! The API client (DOC-30): an API is a profile with a link to its OpenAPI document, of which the
//! server keeps a copy everyone who sees the API reads.

pub mod changes;
pub mod discover;
pub mod document;
pub mod page;
mod swagger2;
