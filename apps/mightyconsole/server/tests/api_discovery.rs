//! Finding the spec behind a Swagger UI link (DOC-30 §3.2), on the pages each framework serves
//! (`lab/tools/labtools/api_pages`, versions in its README).

use std::collections::BTreeMap;
use std::sync::Mutex;

use mightyconsole_server::tools::api::discover::{
    Answer, ApiFoundVia, ApiTriedReason, Discovery, Fetch, FetchError, FoundSpec, MAX_FETCHES,
    Outcome, discover,
};
use url::Url;

macro_rules! captured {
    ($name:literal) => {
        include_str!(concat!("../../lab/tools/labtools/api_pages/", $name))
    };
}

const DIST: &str = captured!("dist-index.html");
const ORIGIN: &str = "https://api.example";

fn spec(title: &str) -> String {
    format!(
        r#"{{"openapi":"3.0.3","info":{{"title":"{title}","version":"1"}},"paths":{{"/a/{{id}}":{{"get":{{}}}}}}}}"#
    )
}

/// A site: path (or whole URL) to content type and body; `->` redirects. All else is 404, and
/// another host does not answer.
#[derive(Default)]
struct Site {
    pages: BTreeMap<String, (String, String)>,
    asked: Mutex<Vec<String>>,
}

impl Site {
    fn with(mut self, path: &str, kind: &str, body: impl Into<String>) -> Site {
        let url = if path.starts_with('/') {
            format!("{ORIGIN}{path}")
        } else {
            path.to_owned()
        };
        self.pages.insert(url, (kind.into(), body.into()));
        self
    }

    fn html(self, path: &str, body: &str) -> Site {
        self.with(path, "text/html; charset=utf-8", body)
    }

    fn js(self, path: &str, body: &str) -> Site {
        self.with(path, "application/javascript", body)
    }

    fn json(self, path: &str, body: impl Into<String>) -> Site {
        self.with(path, "application/json", body)
    }

    async fn find(&self, link: &str, definition: Option<&str>) -> Discovery {
        let link = Url::parse(ORIGIN).unwrap().join(link).unwrap();
        discover(self, &link, definition).await
    }

    async fn found(&self, link: &str) -> FoundSpec {
        spec_of(self.find(link, None).await)
    }
}

impl Fetch for Site {
    async fn get(&self, url: &Url) -> Result<Answer, FetchError> {
        self.asked.lock().unwrap().push(url.to_string());
        let mut at = url.clone();
        loop {
            match self.pages.get(at.as_str()) {
                Some((kind, to)) if kind == "->" => at = at.join(to).unwrap(),
                Some((kind, body)) => {
                    return Ok(Answer {
                        url: Some(at),
                        status: 200,
                        content_type: kind.clone(),
                        etag: Some("\"1\"".into()),
                        last_modified: None,
                        body: body.clone().into_bytes(),
                    });
                }
                None if at.as_str().starts_with(ORIGIN) => {
                    return Ok(Answer {
                        url: Some(at),
                        status: 404,
                        ..Answer::default()
                    });
                }
                None => return Err(FetchError::Unreachable("no route".into())),
            }
        }
    }
}

#[track_caller]
fn spec_of(got: Discovery) -> FoundSpec {
    match got.outcome {
        Outcome::Spec(found) => *found,
        other => panic!("{other:?}, tried {:#?}", got.tried),
    }
}

#[track_caller]
fn at(found: &FoundSpec, path: &str, via: ApiFoundVia) {
    assert_eq!(found.url.as_str(), format!("{ORIGIN}{path}"));
    assert_eq!(found.via, via);
}

#[tokio::test]
async fn the_link_is_the_spec_in_json_or_yaml() {
    let site = Site::default().json("/openapi.json", spec("one")).with(
        "/v3/api-docs.yaml",
        "application/vnd.oai.openapi",
        "openapi: 3.1.0\ninfo: {title: two}\n",
    );
    let found = site.found("/openapi.json#/tag/op").await;
    at(&found, "/openapi.json", ApiFoundVia::Link);
    assert_eq!(found.etag.as_deref(), Some("\"1\""));
    assert_eq!(found.document.index.endpoints[0].key, "GET /a/{}");
    let yaml = site.found("/v3/api-docs.yaml").await;
    assert_eq!(yaml.document.index.title, "two");
}

#[tokio::test]
async fn the_static_dist_page() {
    let set = captured!("dist-swagger-initializer.js").replace(
        "https://petstore.swagger.io/v2/swagger.json",
        "specs/payments.yaml",
    );
    let site = Site::default()
        .html("/docs/index.html", DIST)
        .js("/docs/swagger-initializer.js", &set)
        .with("/docs/specs/payments.yaml", "text/yaml", "openapi: 3.0.0\n");
    let found = site.found("/docs/index.html").await;
    at(&found, "/docs/specs/payments.yaml", ApiFoundVia::Page);
    // The library's own files are never fetched.
    assert!(
        !site
            .asked
            .lock()
            .unwrap()
            .iter()
            .any(|u| u.contains("bundle"))
    );

    // As shipped it names Swagger's petstore, on the internet: one failed try, then the usual
    // paths.
    let site = Site::default()
        .html("/docs/index.html", DIST)
        .js(
            "/docs/swagger-initializer.js",
            captured!("dist-swagger-initializer.js"),
        )
        .json("/openapi.json", spec("found"));
    let got = site.find("/docs/index.html", None).await;
    let petstore = got
        .tried
        .iter()
        .find(|t| t.url.contains("petstore"))
        .unwrap();
    assert_eq!(petstore.reason, ApiTriedReason::Unreachable);
    at(&spec_of(got), "/openapi.json", ApiFoundVia::WellKnown);
}

#[tokio::test]
async fn fastapi() {
    let site = Site::default()
        .html("/docs", captured!("fastapi-docs.html"))
        .json("/openapi.json", spec("fast"));
    at(
        &site.found("/docs").await,
        "/openapi.json",
        ApiFoundVia::Page,
    );
    assert_eq!(site.asked.lock().unwrap().len(), 2, "nothing on the CDN");
}

#[tokio::test]
async fn springdoc_single_and_groups() {
    let site = |config: &str| {
        Site::default()
            .with("/swagger-ui.html", "->", "/swagger-ui/index.html")
            .html("/swagger-ui/index.html", DIST)
            .js(
                "/swagger-ui/swagger-initializer.js",
                captured!("springdoc-swagger-initializer.js"),
            )
            .json("/v3/api-docs/swagger-config", config)
            .json("/v3/api-docs", spec("all"))
            .json("/v3/api-docs/payments-admin", spec("admin"))
            .json("/v3/api-docs/payments-public", spec("public"))
    };
    let single = site(captured!("springdoc-swagger-config.json"));
    // Its initializer names the petstore too: `configUrl` wins, as in Swagger UI.
    at(
        &single.found("/swagger-ui.html").await,
        "/v3/api-docs",
        ApiFoundVia::Config,
    );
    assert!(
        !single
            .asked
            .lock()
            .unwrap()
            .iter()
            .any(|u| u.contains("petstore"))
    );

    let groups = site(captured!("springdoc-swagger-config-groups.json"));
    let Outcome::Definitions(listed) = groups.find("/swagger-ui.html", None).await.outcome else {
        panic!("the person picks one");
    };
    let names: Vec<&str> = listed.iter().map(|d| d.name.as_str()).collect();
    assert_eq!(names, ["payments-admin", "payments-public"]);
    assert_eq!(
        listed[1].url,
        format!("{ORIGIN}/v3/api-docs/payments-public")
    );
    let picked = spec_of(
        groups
            .find("/swagger-ui.html", Some("payments-public"))
            .await,
    );
    assert_eq!(picked.document.index.title, "public");
    assert_eq!(picked.definition.as_deref(), Some("payments-public"));
    // One that is not listed any more is never replaced by another spec of the host.
    let gone = groups.find("/swagger-ui.html", Some("old")).await;
    assert!(matches!(gone.outcome, Outcome::Definitions(d) if d.len() == 2));
}

#[tokio::test]
async fn swashbuckle_one_and_several() {
    for script in [
        captured!("swashbuckle-index.js"),
        captured!("swashbuckle6-index.js"),
    ] {
        let site = Site::default()
            .with("/swagger", "->", "/swagger/index.html")
            .html("/swagger/index.html", captured!("swashbuckle-index.html"))
            .js("/swagger/index.js", script)
            .json("/swagger/v1/swagger.json", spec("v1"));
        at(
            &site.found("/swagger").await,
            "/swagger/v1/swagger.json",
            ApiFoundVia::Page,
        );
    }
    let two = Site::default()
        .html("/swagger/index.html", captured!("swashbuckle-index.html"))
        .js("/swagger/index.js", captured!("swashbuckle-index-two.js"))
        .json("/swagger/v1/swagger.json", spec("v1"))
        .json("/swagger/v2/swagger.json", spec("v2"));
    let got = two.find("/swagger/index.html", None).await;
    assert!(matches!(got.outcome, Outcome::Definitions(d) if d.len() == 2));
    let v2 = spec_of(two.find("/swagger/index.html", Some("Payments v2")).await);
    assert_eq!(v2.document.index.title, "v2");
}

#[tokio::test]
async fn nestjs_by_its_sibling_or_the_document_in_its_script() {
    let site = || {
        Site::default()
            .html("/docs", captured!("nest-docs.html"))
            .js(
                "/docs/swagger-ui-init.js",
                captured!("nest-swagger-ui-init.js"),
            )
    };
    let sibling = site().json("/docs-json", spec("sibling"));
    at(
        &sibling.found("/docs").await,
        "/docs-json",
        ApiFoundVia::Page,
    );
    let inline = site();
    let found = inline.found("/docs").await;
    at(&found, "/docs/swagger-ui-init.js", ApiFoundVia::Inline);
    assert_eq!(found.document.index.title, "Payments API");
    // A sync reads that script again.
    let again = inline.found("/docs/swagger-ui-init.js").await;
    assert_eq!(again.document, found.document);
}

#[tokio::test]
async fn the_link_names_the_spec_or_its_configuration() {
    let site = Site::default()
        .html("/ui/index.html", DIST)
        .json("/specs/a.json", spec("a"))
        .json("/config.json", r#"{"url":"/specs/a.json"}"#);
    for (link, via) in [
        ("/ui/index.html?url=/specs/a.json", ApiFoundVia::Query),
        (
            "/ui/index.html?configUrl=%2Fconfig.json",
            ApiFoundVia::Config,
        ),
    ] {
        at(&site.found(link).await, "/specs/a.json", via);
    }
}

#[tokio::test]
async fn nothing_found_says_what_was_tried() {
    let site = Site::default()
        .html("/docs", "<html><script>track({ id: 1 })</script></html>")
        .html("/api-docs", "<html></html>");
    let got = site.find("/docs", None).await;
    assert!(matches!(got.outcome, Outcome::Nothing));
    let tried: Vec<(&str, ApiTriedReason, Option<u16>)> = got
        .tried
        .iter()
        .map(|t| (t.url.strip_prefix(ORIGIN).unwrap(), t.reason, t.status))
        .collect();
    use ApiTriedReason::{NotASpec, NothingNamed, Status};
    assert_eq!(
        tried,
        [
            ("/docs", NothingNamed, None),
            ("/openapi.json", Status, Some(404)),
            ("/swagger.json", Status, Some(404)),
            ("/v3/api-docs", Status, Some(404)),
            ("/swagger/v1/swagger.json", Status, Some(404)),
            ("/docs-json", Status, Some(404)),
            ("/api-docs", NotASpec, None),
            ("/v2/api-docs", Status, Some(404)),
        ]
    );
    assert_eq!(got.fetches, 8);
}

#[tokio::test]
async fn a_host_that_does_not_answer_is_asked_once() {
    let got = Site::default()
        .find("https://down.example/docs", None)
        .await;
    assert_eq!(got.tried.len(), 1);
    assert_eq!(got.tried[0].detail.as_deref(), Some("no route"));
}

#[tokio::test]
async fn a_page_cannot_make_it_fetch_without_end() {
    let scripts: String = (0..50)
        .map(|n| format!("<script src='/s{n}.js'></script>"))
        .collect();
    let mut site = Site::default().html("/docs", &scripts);
    for n in 0..50 {
        site = site.js(
            &format!("/s{n}.js"),
            &format!("ui({{ url: '/no{n}.json' }})"),
        );
    }
    let got = site.find("/docs", None).await;
    assert_eq!(got.fetches, MAX_FETCHES);
    assert_eq!(site.asked.lock().unwrap().len(), MAX_FETCHES);

    // Nor fetch another kind of address, a script of another site, or with a login in it.
    let odd = Site::default().html(
        "/docs",
        "<script src='https://cdn.example/x.js'></script><script>a({ url: 'file:///etc/passwd' })</script><script>a({ url: 'https://u:p@api.example/x' })</script>",
    );
    odd.find("/docs", None).await;
    let asked = odd.asked.lock().unwrap().join(" ");
    assert!(!asked.contains("cdn") && !asked.contains("passwd") && !asked.contains("u:p"));
}
