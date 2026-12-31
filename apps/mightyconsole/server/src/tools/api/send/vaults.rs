//! The references to a vault in a send (DOC-40 §5): `{{vault:corp/secret/data/pay#password}}` is
//! read before the request is built. What the person wrote, and what the API's editors share, is
//! read with the person's own login; the parts of the API's credential with the API's.

use std::collections::BTreeMap;

use super::*;
use crate::vaults::login::{Call, login_for, read};
use crate::vaults::{Login, MAX_REFERENCES, Reader, Reference};

fn invalid(field: &str, why: String) -> ToolError {
    ToolError::invalid(TOOL, field, why)
}

/// The places of `text` that name a vault, each as `{{vault:…}}` holds it, trimmed.
fn references(text: &str) -> impl Iterator<Item = &str> {
    variables::names(text).filter(|n| n.starts_with(variables::VAULT))
}

/// `text` with its references replaced by `values`, and nothing else: a sign-in part is text.
fn replaced_in(text: &str, values: &BTreeMap<String, String>) -> String {
    let (mut out, mut rest) = (String::with_capacity(text.len()), text);
    while let Some(open) = rest.find("{{") {
        let after = &rest[open + 2..];
        let Some(close) = after.find("}}") else {
            break;
        };
        let end = open + 2 + close + 2;
        out.push_str(&rest[..open]);
        match values.get(after[..close].trim()) {
            Some(value) => out.push_str(value),
            None => out.push_str(&rest[open..end]),
        }
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

/// The addresses the values of `draft` may go to, each confirmed on its own; the page names their
/// hosts. A GraphQL document may turn out a subscription once it is filled in, and a script
/// (`scripted`) may send a request below the base URL or make a GraphQL one of it.
fn addresses<'a>(
    draft: &ApiItemDraft,
    scripted: bool,
    env: &'a super::super::ApiEnvironmentTarget,
) -> Vec<&'a str> {
    let set = |url: &'a Option<String>| url.as_deref().map(str::trim).filter(|u| !u.is_empty());
    if super::grpc::is_grpc(draft) {
        return vec![set(&env.grpc_url).unwrap_or_default()];
    }
    let (base, graphql) = (env.base_url.trim(), set(&env.graphql_url));
    let is_graphql = draft.body.as_ref().is_some_and(|b| b.graphql.is_some());
    let mut out = match is_graphql && !scripted {
        true => vec![graphql.unwrap_or(base)],
        false => vec![base],
    };
    if scripted {
        out.extend(graphql);
    }
    if scripted || is_graphql {
        out.extend(set(&env.subscription_url));
    }
    out
}

/// What reads the references of a send.
pub(in super::super) struct Reading<'a> {
    pub hub: &'a Arc<Hub>,
    pub ctx: &'a Ctx,
    pub conn: &'a super::super::ApiConn,
    pub target: &'a security_types::TargetRef,
}

impl Reading<'_> {
    /// Reads `wanted` with `reader`'s login, one after the other; the first failure ends it.
    // shortcut: twenty slow answers add up to 200 s, read side by side when that happens.
    async fn all(
        &self,
        reader: &Reader,
        wanted: Vec<(String, Reference, Login)>,
    ) -> Result<BTreeMap<String, String>, ToolError> {
        let call = Call {
            hub: self.hub,
            ctx: self.ctx,
            target: self.target,
            profile: &self.conn.profile_id,
        };
        let mut out = BTreeMap::new();
        for (name, at, login) in wanted {
            let value = read(&call, reader, &login, &at).await.map_err(|e| {
                let names = vec![at.vault.clone(), at.path.clone(), at.key.clone()];
                let code = match (reader, e.code()) {
                    (Reader::Api(_), "login") => "apiLogin",
                    (_, code) => code,
                };
                invalid(&format!("vaults.{code}"), e.message(&at)).about(names)
            })?;
            out.insert(name, value.to_string());
        }
        Ok(out)
    }

    /// `names` with the login each is read with. Nothing is contacted yet.
    async fn with_logins(
        &self,
        reader: &Reader,
        names: Vec<String>,
    ) -> Result<Vec<(String, Reference, Login)>, ToolError> {
        if names.len() > MAX_REFERENCES {
            let why = format!("at most {MAX_REFERENCES} values from a vault in one send");
            return Err(invalid("vaults", why));
        }
        let mut out = Vec::new();
        for name in names {
            let at = Reference::parse(&name)
                .ok_or_else(|| invalid("vaults", variables::not_a_reference(&name)))?;
            let login = login_for(self.hub, reader, &at).await?;
            out.push((name, at, login));
        }
        Ok(out)
    }

    /// Reads what `drafts` name in a request, a variable or a method of the person's into `mine`.
    /// One that a shared variable or a sample names is asked about the first time on a connection
    /// (`accepted`: the ones the person now confirms). With each draft: whether scripts run
    /// before it.
    pub async fn values(
        &self,
        drafts: &[(&ApiItemDraft, bool)],
        env: &super::super::ApiEnvironmentTarget,
        accepted: &[String],
        mine: &mut Mine,
    ) -> Result<(), ToolError> {
        let me = Reader::Person(self.ctx.principal().id.clone());
        let mut found = Vec::new();
        let mut open: Vec<String> = Vec::new();
        for &(draft, scripted) in drafts {
            let wanted = used(draft, mine).wanted;
            let addresses = addresses(draft, scripted, env);
            let places = |name: &str| {
                let place = |address: &&str| ((*address).to_owned(), name.to_owned());
                addresses.iter().map(place).collect::<Vec<_>>()
            };
            for (name, _) in wanted.iter().filter(|(_, shared)| **shared) {
                let known = places(name)
                    .iter()
                    .all(|p| self.conn.accepted().contains(p));
                if !known && !accepted.contains(name) && !open.contains(name) {
                    open.push(name.clone());
                }
            }
            let confirmed: Vec<_> = wanted
                .iter()
                .filter(|(name, shared)| **shared && accepted.contains(name))
                .flat_map(|(name, _)| places(name))
                .collect();
            found.extend(self.with_logins(&me, wanted.into_keys().collect()).await?);
            self.conn.accepted().extend(confirmed);
        }
        if !open.is_empty() {
            let why = format!("not confirmed: {}", open.join(", "));
            return Err(invalid("acceptedReferences", why).about(open));
        }
        found.sort_by(|a, b| a.0.cmp(&b.0));
        found.dedup_by(|a, b| a.0 == b.0);
        if found.is_empty() {
            return Ok(());
        }
        let read = self.all(&me, found).await?;
        mine.hidden.extend(read.values().cloned());
        Arc::make_mut(&mut mine.vaults).extend(read);
        Ok(())
    }

    /// Puts what the parts of the scheme `name` refer to in their place: mine read with my login,
    /// the API's with the API's, and only the ones the send would use.
    pub async fn parts(
        &self,
        name: &str,
        env: &mut super::super::ApiEnvironmentTarget,
        mine: &mut Mine,
    ) -> Result<(), ToolError> {
        let scheme = mine.scheme(name, mine.spec.as_deref());
        let own = scheme.is_some_and(|(_, own)| own);
        let prefix = format!("{name}.");
        let of = |key: &str| key == name || key.starts_with(&prefix);
        let has = |key: &str| mine.schemes.get(key).is_some_and(|v| !v.is_empty());
        let mixes = matches!(
            scheme,
            Some((
                ApiExtraScheme::Oauth2AuthorizationCode(_) | ApiExtraScheme::Oauth2DeviceCode(_),
                _
            ))
        );
        // Whether the credential is mine, as `prepare` and a login request decide it.
        let is_mine = match scheme {
            _ if env.logins.contains_key(name) => mine.schemes.keys().any(|k| of(k) && has(k)),
            Some((s, _)) => has(&format!("{name}.{}", s.main_part())),
            None => has(name),
        };
        let theirs = |key: &str| !own && of(key) && if mixes { !has(key) } else { !is_mine };
        let wanted = |parts: &BTreeMap<String, String>, of: &dyn Fn(&str) -> bool| {
            let texts = parts.iter().filter(|(k, _)| of(k));
            let names = texts.flat_map(|(_, v)| references(v)).map(str::to_owned);
            names
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .collect::<Vec<_>>()
        };
        let api = Reader::Api(self.conn.profile_id.clone());
        let me = Reader::Person(self.ctx.principal().id.clone());
        let from_api = wanted(&env.schemes, &theirs);
        let from_me = wanted(
            if own {
                &mine.own_schemes
            } else {
                &mine.schemes
            },
            &of,
        );
        for (reader, names) in [(api, from_api), (me, from_me)] {
            if names.is_empty() {
                continue;
            }
            let found = self.with_logins(&reader, names).await?;
            let read = self.all(&reader, found).await?;
            mine.hidden.extend(read.values().cloned());
            let parts = match (&reader, own) {
                (Reader::Api(_), _) => &mut env.schemes,
                (_, true) => &mut mine.own_schemes,
                (_, false) => &mut mine.schemes,
            };
            for (_, text) in parts.iter_mut().filter(|(k, _)| of(k)) {
                *text = replaced_in(text, &read);
            }
        }
        Ok(())
    }
}
