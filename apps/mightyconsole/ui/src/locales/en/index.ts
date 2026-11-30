// English, compiled into the main chunk (DOC-26 §3.3): one file per area, an i18next namespace each.
import common from "./common.json";
import echo from "./echo.json";
import errors from "./errors.json";
import messaging from "./messaging.json";
import ui from "./ui.json";

export const EN = { common, echo, errors, messaging, ui };
