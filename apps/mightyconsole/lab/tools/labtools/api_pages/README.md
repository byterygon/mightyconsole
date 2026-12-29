# Captured Swagger UI pages (TSK-264)

What each framework serves at its documentation page, captured on 2026-12-10 from a small app of
each (a "Payments API" with two endpoints). DOC-30 §3.2's discovery rules are tested against them
(`server/tests/api_discovery.rs`), and the lab's `api` stand-in (`../api_standin.py`, the routes profile) serves them. Only line endings
were normalised. No server here is run, and no script of a page is ever executed.

| Files | Framework | Page |
| --- | --- | --- |
| `dist-*` | swagger-ui-dist 5.36.0 (Apache-2.0) | `/index.html`; also springdoc's and, as shipped, the page of every static install |
| `fastapi-docs.html` | FastAPI 0.166.0 (MIT) | `/docs` |
| `nest-*` | @nestjs/swagger 12.1.3 (MIT) | `/docs`, sibling `/docs-json` |
| `springdoc-*` | springdoc-openapi 3.2.1 on Spring Boot 4.2.0 (Apache-2.0) | `/swagger-ui.html` → `/swagger-ui/index.html`, config at `/v3/api-docs/swagger-config` |
| `swashbuckle-*` | Swashbuckle.AspNetCore 11.0.1 (MIT) | `/swagger` → `/swagger/index.html`, spec at `/swagger/v1/swagger.json` |
| `swashbuckle6-index.js` | Swashbuckle.AspNetCore 6.9.0 (MIT) | the same page; its configuration is JSON inside a JavaScript string |

`invoices.wsdl` was not captured: it is the lab's own SOAP service (TSK-426, DOC-41 §6), which the
stand-in answers and the server's WSDL tests read.

springdoc's initializer names both Swagger's public petstore (`url`) and its own `configUrl`:
`configUrl` wins, as in Swagger UI.
