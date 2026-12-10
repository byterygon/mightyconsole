
window.onload = function() {
  // Build a system
  let options = {
  "swaggerDoc": {
    "openapi": "3.0.0",
    "paths": {
      "/accounts/{accountId}": {
        "get": {
          "operationId": "C_one",
          "parameters": [
            {
              "name": "accountId",
              "required": true,
              "in": "path",
              "schema": {
                "type": "string"
              }
            }
          ],
          "responses": {
            "200": {
              "description": ""
            }
          },
          "tags": [
            "C"
          ]
        }
      },
      "/accounts": {
        "post": {
          "operationId": "C_make",
          "parameters": [],
          "responses": {
            "201": {
              "description": ""
            }
          },
          "tags": [
            "C"
          ]
        }
      }
    },
    "info": {
      "title": "Payments API",
      "description": "",
      "version": "2.4.0",
      "contact": {}
    },
    "tags": [],
    "servers": [],
    "components": {
      "schemas": {}
    }
  },
  "customOptions": {}
};
  let url = options.swaggerUrl || window.location.origin
  let urls = options.swaggerUrls
  let customOptions = options.customOptions
  let spec1 = options.swaggerDoc
  let swaggerOptions = {
    spec: spec1,
    url: url,
    urls: urls,
    dom_id: '#swagger-ui',
    deepLinking: true,
    presets: [
      SwaggerUIBundle.presets.apis,
      SwaggerUIStandalonePreset
    ],
    plugins: [
      SwaggerUIBundle.plugins.DownloadUrl
    ],
    layout: "StandaloneLayout"
  }
  for (let attrname in customOptions) {
    swaggerOptions[attrname] = customOptions[attrname];
  }
  let ui = SwaggerUIBundle(swaggerOptions)

  if (customOptions.initOAuth) {
    ui.initOAuth(customOptions.initOAuth)
  }

  if (customOptions.authAction) {
    ui.authActions.authorize(customOptions.authAction)
  }
  
  window.ui = ui
}
