import { readFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import JSZip from "jszip";

/**
 * Readers for the report files the export dialog downloads. They read only
 * what the browser tests check: a PDF's page objects and its Info title, and
 * a Word file's title and paragraph text. They are not general parsers.
 */

// "/Type /Page" but not "/Type /Pages", the page tree's root.
const PAGE_OBJECT = /\/Type\s*\/Page(?![A-Za-z])/g;
// The trailer's (or cross-reference stream's) pointer to the Info dictionary.
const INFO_REFERENCE = /\/Info\s+(\d+)\s+(\d+)\s+R/g;
const TITLE_KEY = /\/Title(?![A-Za-z])/;
// A value written as a pointer to another object, "31 0 R".
const OBJECT_REFERENCE = /^\s*(\d+)\s+(\d+)\s+R/;
// A literal string "(...)" or a hex string "<...>". The literal form stops at
// the first unescaped ")", which is enough for a writer that escapes every
// parenthesis, as the PDF libraries in use here do.
const STRING_VALUE = /^\s*(?:\(((?:\\[\s\S]|[^\\)])*)\)|<([\s0-9A-Fa-f]*)>)/;
// One escape in a literal string: octal code, line continuation, or a character.
const LITERAL_ESCAPE = /\\(?:([0-7]{1,3})|(\r\n|\r|\n)|([\s\S]))/g;
const WHITESPACE = /\s+/g;
const UTF16BE_BOM = String.fromCharCode(0xfe, 0xff);
const UTF8_BOM = String.fromCharCode(0xef, 0xbb, 0xbf);
const ESCAPED_CHARACTERS: Record<string, string> = {
	n: "\n",
	r: "\r",
	t: "\t",
	b: "\b",
	f: "\f",
};

// A compressed stream's body, between "stream" and "endstream".
const FLATE_STREAM =
	/\/FlateDecode[\s\S]*?>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g;
// A text-showing operator in a content stream: "[<..> 12 <..>] TJ" or "<..> Tj".
const SHOWN_TEXT =
	/\[((?:<[0-9A-Fa-f]*>|[^\]])*)\]\s*TJ|<([0-9A-Fa-f]*)>\s*Tj/g;
const HEX_PIECE = /<([0-9A-Fa-f]*)>/g;

const CORE_TITLE = /<dc:title(?:\s[^>]*)?>([^<]*)<\/dc:title>/;
const PARAGRAPH_END = /<\/w:p>/;
// A text run's text, "<w:t>" or "<w:t xml:space=...>", not "<w:tbl>" or "<w:tc>".
const RUN_TEXT = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g;
const XML_ENTITY = /&(?:#x([0-9A-Fa-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/g;
const NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
};

/** The bytes of a Playwright download. */
export async function readDownload(download: {
	path(): Promise<string>;
}): Promise<Buffer> {
	return readFile(await download.path());
}

/** How many page objects a PDF holds; `pdf` is the file read as Latin-1. */
export function countPdfPages(pdf: string): number {
	return pdf.match(PAGE_OBJECT)?.length ?? 0;
}

/**
 * The text drawn on a PDF's pages, whitespace collapsed. It inflates each
 * compressed stream and joins the strings its text operators show. The
 * exporter uses only the built-in Helvetica faces, so a shown string's bytes
 * are the text's own characters. Line wraps can split a phrase, so tests
 * should look for single words.
 */
export function pdfBodyText(pdf: string): string {
	const shown: string[] = [];
	for (const [, body = ""] of pdf.matchAll(FLATE_STREAM)) {
		const content = inflateStream(body);
		for (const [, array, single] of content.matchAll(SHOWN_TEXT)) {
			shown.push(shownString(array, single));
		}
	}
	return shown.join(" ").replace(WHITESPACE, " ").trim();
}

function inflateStream(body: string): string {
	try {
		return inflateSync(Buffer.from(body, "latin1")).toString("latin1");
	} catch {
		return "";
	}
}

function shownString(array?: string, single = ""): string {
	const pieces = array
		? [...array.matchAll(HEX_PIECE)].map(([, hex = ""]) => hex)
		: [single];
	return pieces
		.map((hex) => Buffer.from(hex, "hex").toString("latin1"))
		.join("");
}

/**
 * The Title in a PDF's Info dictionary, decoded to text. The title may be
 * written in the dictionary itself or in an object the dictionary points to.
 */
export function pdfInfoTitle(pdf: string): string {
	const info = pdfInfoDictionary(pdf);
	const key = TITLE_KEY.exec(info);
	if (!key) {
		throw new Error("The PDF's Info dictionary has no Title");
	}
	const value = info.slice(key.index + key[0].length);
	const reference = OBJECT_REFERENCE.exec(value);
	return decodePdfString(
		reference ? pdfObject(pdf, reference[1], reference[2]) : value
	);
}

function pdfInfoDictionary(pdf: string): string {
	const reference = [...pdf.matchAll(INFO_REFERENCE)].at(-1);
	if (!reference) {
		throw new Error("The PDF's trailer names no Info dictionary");
	}
	return pdfObject(pdf, reference[1], reference[2]);
}

/** What lies between "<number> <generation> obj" and "endobj". */
function pdfObject(pdf: string, objectNumber = "", generation = ""): string {
	const object = new RegExp(
		`(?:^|\\s)${objectNumber}\\s+${generation}\\s+obj\\b([\\s\\S]*?)\\bendobj`
	).exec(pdf);
	if (!object) {
		throw new Error(`The PDF has no object ${objectNumber} ${generation}`);
	}
	return object[1] ?? "";
}

/** Decodes the PDF string, literal or hex, at the start of `value`. */
function decodePdfString(value: string): string {
	const string = STRING_VALUE.exec(value);
	if (!string) {
		throw new Error("The PDF's Title is not a string");
	}
	const [, literal, hex] = string;
	const bytes =
		literal === undefined
			? hexStringBytes(hex ?? "")
			: literal.replace(LITERAL_ESCAPE, unescapeLiteral);
	return decodePdfText(bytes);
}

function unescapeLiteral(
	_escape: string,
	octal?: string,
	lineBreak?: string,
	character = ""
): string {
	if (octal !== undefined) {
		return String.fromCharCode(Number.parseInt(octal, 8) % 256);
	}
	if (lineBreak !== undefined) {
		return "";
	}
	return ESCAPED_CHARACTERS[character] ?? character;
}

function hexStringBytes(hex: string): string {
	const digits = hex.replace(WHITESPACE, "");
	const even = digits.length % 2 === 0 ? digits : `${digits}0`;
	return Buffer.from(even, "hex").toString("latin1");
}

/**
 * PDF text strings are UTF-16BE behind a byte-order mark, UTF-8 behind one
 * (PDF 2.0), or otherwise PDFDocEncoding, which agrees with Latin-1 for every
 * character the tests' case names use. Each decoder drops its mark.
 */
function decodePdfText(bytes: string): string {
	const raw = Buffer.from(bytes, "latin1");
	if (bytes.startsWith(UTF16BE_BOM)) {
		return new TextDecoder("utf-16be").decode(raw);
	}
	if (bytes.startsWith(UTF8_BOM)) {
		return new TextDecoder("utf-8").decode(raw);
	}
	return bytes;
}

export interface WordFile {
	/** Each paragraph's text, its runs joined, one paragraph per line. */
	text: string;
	/** The title in the core document properties. */
	title: string;
}

/** Opens a .docx and reads its title and paragraph text. */
export async function readWordFile(file: Buffer): Promise<WordFile> {
	const zip = await JSZip.loadAsync(file);
	const core = await zipEntryText(zip, "docProps/core.xml");
	const document = await zipEntryText(zip, "word/document.xml");
	return {
		title: unescapeXml(CORE_TITLE.exec(core)?.[1] ?? ""),
		text: document.split(PARAGRAPH_END).map(paragraphText).join("\n"),
	};
}

async function zipEntryText(zip: JSZip, name: string): Promise<string> {
	const entry = zip.file(name);
	if (!entry) {
		throw new Error(`The Word file has no ${name}`);
	}
	return await entry.async("string");
}

function paragraphText(paragraphXml: string): string {
	return [...paragraphXml.matchAll(RUN_TEXT)]
		.map(([, text]) => unescapeXml(text ?? ""))
		.join("");
}

function unescapeXml(xml: string): string {
	return xml.replace(XML_ENTITY, unescapeEntity);
}

function unescapeEntity(
	_entity: string,
	hex?: string,
	decimal?: string,
	name = ""
): string {
	if (hex !== undefined) {
		return String.fromCodePoint(Number.parseInt(hex, 16));
	}
	if (decimal !== undefined) {
		return String.fromCodePoint(Number.parseInt(decimal, 10));
	}
	return NAMED_ENTITIES[name] ?? name;
}
