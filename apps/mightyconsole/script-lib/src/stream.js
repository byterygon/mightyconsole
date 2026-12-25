// csv-parse, xml2js's sax and cheerio name Node's streams, and none of their calls here reads one.
import events from "events/";
export class Stream extends events {}
export class Readable extends Stream {}
export class Writable extends Stream {}
export class Transform extends Stream {}
export class StringDecoder {}
export const finished = undefined;
export default Stream;
