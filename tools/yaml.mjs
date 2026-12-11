// A small YAML reader for GitHub workflow files, so the workflow lint needs
// nothing but Node (the kosche-ci-ephemeral pod has no Ruby, and this
// repository has no dependencies).
//
//   import { parseYaml } from "./yaml.mjs";
//   parseYaml("on: push\njobs: {}\n")   // { on: "push", jobs: {} }
//
// It reads what workflows use: block mappings and sequences, flow [..] and
// {..}, plain, single- and double-quoted scalars (also over several lines),
// literal and folded block scalars with chomping and indentation indicators,
// comments, anchors, aliases and merge keys (<<). Scalars resolve by the YAML
// 1.2 core schema, as GitHub reads them: `on` is the string "on", not true.
// It throws, with the line, on what it doesn't read: tags, complex (?) keys,
// tabs as indentation, and more than one document.

export function parseYaml(src) {
  return new Parser(src).document();
}

const NULL = /^(?:~|null|Null|NULL)?$/;

/** A plain scalar's value by the YAML 1.2 core schema. */
export function resolve(s) {
  if (NULL.test(s)) return null;
  if (/^(?:true|True|TRUE)$/.test(s)) return true;
  if (/^(?:false|False|FALSE)$/.test(s)) return false;
  if (/^[-+]?[0-9]+$/.test(s)) return Number(s);
  if (/^0o[0-7]+$/.test(s)) return parseInt(s.slice(2), 8);
  if (/^0x[0-9a-fA-F]+$/.test(s)) return parseInt(s.slice(2), 16);
  if (/^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?$/.test(s)) return Number(s);
  if (/^[-+]?\.(?:inf|Inf|INF)$/.test(s)) return s.startsWith("-") ? -Infinity : Infinity;
  if (/^\.(?:nan|NaN|NAN)$/.test(s)) return NaN;
  return s;
}

const ESCAPES = {
  0: "\0", a: "\x07", b: "\b", t: "\t", "\t": "\t", n: "\n", v: "\v", f: "\f", r: "\r", e: "\x1b",
  " ": " ", '"': '"', "/": "/", "\\": "\\", N: "\x85", _: "\xa0", L: " ", P: " ",
};

/** A quoted scalar's text (between its quotes, line breaks still in it) as its value. */
function unquote(body, quote, fail) {
  // Line folding: a break between two lines is a space, each empty line a
  // newline; a double-quoted line ending in an escaping backslash joins as is.
  const parts = body.split("\n");
  let text = "";
  let empties = 0;
  for (let k = 0; k < parts.length; k++) {
    let part = parts[k];
    if (k > 0) part = part.trimStart();
    if (k < parts.length - 1) {
      const trailing = /\\*$/.exec(part.trimEnd())[0].length;
      if (quote === '"' && trailing % 2 === 1) {
        text += part.trimEnd().slice(0, -1);
        empties = -1;
        continue;
      }
      part = part.trimEnd();
    }
    if (k > 0 && empties >= 0) {
      if (part === "" && k < parts.length - 1) {
        empties++;
        continue;
      }
      text += empties > 0 ? "\n".repeat(empties) : " ";
    }
    empties = 0;
    text += part;
  }
  if (quote === "'") return text.replace(/''/g, "'");
  return text.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_, e) => {
    if (e.length > 1) return String.fromCodePoint(parseInt(e.slice(1), 16));
    if (e in ESCAPES) return ESCAPES[e];
    return fail(`unknown escape \\${e}`);
  });
}

/** Where the quoted scalar starting at s[start] ends (the index of its closing quote), or -1. */
function closingQuote(s, start) {
  const q = s[start];
  for (let k = start + 1; k < s.length; k++) {
    if (q === '"' && s[k] === "\\") k++;
    else if (s[k] === q) {
      if (q === "'" && s[k + 1] === "'") k++;
      else return k;
    }
  }
  return -1;
}

/** s without its comment: a # at the start or after a space or tab, outside quotes. */
function uncomment(s) {
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if ((c === '"' || c === "'") && (k === 0 || /[\s[{,:]/.test(s[k - 1]))) {
      const end = closingQuote(s, k);
      if (end < 0) return s;
      k = end;
    } else if (c === "#" && (k === 0 || /[ \t]/.test(s[k - 1]))) return s.slice(0, k);
  }
  return s;
}

class Parser {
  constructor(src) {
    this.lines = src.replace(/^\uFEFF/, "").split(/\r?\n/);
    // The file's last line break ends its last line; it is not an empty line (|+ would keep it).
    if (this.lines.length > 1 && this.lines[this.lines.length - 1] === "") this.lines.pop();
    this.i = 0;
    this.anchors = new Map();
  }

  fail(message, line = this.i) {
    throw new Error(`line ${line + 1}: ${message}`);
  }

  /** Whether the current line is a document marker (--- or ...). */
  marker() {
    return /^(?:---|\.\.\.)(?:\s|$)/.test(this.lines[this.i]);
  }

  /** Moves past blank and comment lines; false at the end. */
  skip() {
    while (this.i < this.lines.length) {
      const t = this.lines[this.i].trim();
      if (t !== "" && !t.startsWith("#")) return true;
      this.i++;
    }
    return false;
  }

  indent(line) {
    const n = /^ */.exec(line)[0].length;
    if (line[n] === "\t") this.fail("a tab in the indentation");
    return n;
  }

  document() {
    if (!this.skip()) return null;
    if (this.lines[this.i].startsWith("%")) this.fail("directives aren't read");
    if (/^---(?:\s|$)/.test(this.lines[this.i])) {
      const rest = this.lines[this.i].slice(3).trim();
      if (rest !== "" && !rest.startsWith("#")) this.fail("content after ---");
      this.i++;
    }
    const value = this.block(-1);
    if (this.skip()) {
      if (/^\.\.\.(?:\s|$)/.test(this.lines[this.i])) {
        this.i++;
        if (!this.skip()) return value;
      }
      if (/^---(?:\s|$)/.test(this.lines[this.i])) this.fail("more than one document");
      this.fail("unexpected content (check the indentation)");
    }
    return value;
  }

  /** The block node on the next lines indented more than `parent`, or null. */
  block(parent) {
    if (!this.skip()) return null;
    const line = this.lines[this.i];
    const n = this.indent(line);
    if (n <= parent) return null;
    return this.node(n, line.slice(n), parent);
  }

  /** The node whose text starts at column n of the current line. */
  node(n, text, parent) {
    if (text === "-" || text.startsWith("- ") || text.startsWith("-\t")) return this.sequence(n);
    if (text.startsWith("? ") || text === "?") this.fail("complex (?) keys aren't read");
    if (this.key(text)) return this.mapping(n);
    return this.value(text, parent, parent);
  }

  sequence(n) {
    const items = [];
    while (this.skip() && !this.marker()) {
      const line = this.lines[this.i];
      const ind = this.indent(line);
      if (ind < n) break;
      if (ind > n) this.fail("bad indentation in a sequence");
      const text = line.slice(n);
      if (!(text === "-" || text.startsWith("- ") || text.startsWith("-\t"))) break;
      const rest = text.slice(1);
      const body = rest.trimStart();
      if (body === "" || body.startsWith("#")) {
        this.i++;
        items.push(this.block(n));
      } else {
        // The item's content as if it stood on its own line, at its column.
        const col = n + 1 + (rest.length - body.length);
        this.lines[this.i] = " ".repeat(col) + body;
        items.push(this.node(col, body, n));
      }
    }
    return items;
  }

  /** A block mapping key at the start of text: { key, after } or null. */
  key(text) {
    if (/^[[{!&*%@`|>]/.test(text)) return null;
    let j = 0;
    let key;
    if (text[0] === '"' || text[0] === "'") {
      const end = closingQuote(text, 0);
      if (end < 0) return null;
      key = unquote(text.slice(1, end), text[0], (m) => this.fail(m));
      j = end + 1;
      while (text[j] === " " || text[j] === "\t") j++;
      if (text[j] !== ":" || !(j + 1 === text.length || /[ \t]/.test(text[j + 1]))) return null;
    } else {
      for (; j < text.length; j++) {
        if (text[j] === "#" && j > 0 && /[ \t]/.test(text[j - 1])) return null;
        if (text[j] === ":" && (j + 1 === text.length || /[ \t]/.test(text[j + 1]))) break;
      }
      if (j === text.length) return null;
      key = text.slice(0, j).trimEnd();
    }
    return { key, after: text.slice(j + 1).trimStart() };
  }

  mapping(n) {
    const map = {};
    while (this.skip() && !this.marker()) {
      const line = this.lines[this.i];
      const ind = this.indent(line);
      if (ind < n) break;
      if (ind > n) this.fail("bad indentation in a mapping");
      const text = line.slice(n);
      if (text === "-" || text.startsWith("- ")) break;
      const entry = this.key(text);
      if (!entry) this.fail(`expected a key, found "${text.trim()}"`);
      const value = this.value(entry.after, n, n, true);
      if (entry.key === "<<") {
        for (const source of Array.isArray(value) ? value.slice().reverse() : [value]) {
          if (!source || typeof source !== "object" || Array.isArray(source)) this.fail("<< merges only mappings");
          for (const [k, v] of Object.entries(source)) if (!Object.hasOwn(map, k)) map[k] = v;
        }
      } else {
        Object.defineProperty(map, entry.key, { value, enumerable: true, writable: true, configurable: true });
      }
    }
    return map;
  }

  /**
   * The value whose text starts on the current line: `parent` is the indent
   * its own block content must exceed, `fold` the one its continuation lines
   * must exceed. After a mapping key, a sequence may sit at the key's indent.
   */
  value(text, parent, fold, afterKey = false) {
    let anchor = null;
    if (text.startsWith("&")) {
      const m = /^&([^\s,[\]{}]+)\s*/.exec(text);
      anchor = m[1];
      text = text.slice(m[0].length);
    }
    if (text.startsWith("!")) this.fail("tags aren't read");
    let value;
    if (text === "" || text.startsWith("#")) {
      this.i++;
      value = this.block(parent);
      if (value === null && afterKey && this.skip()) {
        const line = this.lines[this.i];
        const ind = this.indent(line);
        const t = line.slice(ind);
        if (ind === parent && (t === "-" || t.startsWith("- "))) value = this.sequence(ind);
      }
    } else if (text.startsWith("*")) {
      const m = /^\*([^\s,[\]{}]+)\s*(?:#.*)?$/.exec(text);
      if (!m) this.fail("an alias with more after it");
      if (!this.anchors.has(m[1])) this.fail(`unknown alias *${m[1]}`);
      value = this.anchors.get(m[1]);
      this.i++;
    } else if (text[0] === "|" || text[0] === ">") {
      value = this.blockScalar(text, parent);
    } else if (text[0] === "[" || text[0] === "{") {
      value = this.flow(text);
    } else if (text[0] === '"' || text[0] === "'") {
      value = this.quoted(text);
    } else {
      value = this.plain(text, fold);
    }
    if (anchor !== null) this.anchors.set(anchor, value);
    return value;
  }

  plain(text, fold) {
    let out = uncomment(text).trim();
    this.i++;
    let empties = 0;
    while (this.i < this.lines.length) {
      const line = this.lines[this.i];
      const t = line.trim();
      if (t === "") {
        empties++;
        this.i++;
        continue;
      }
      if (this.indent(line) <= fold || t.startsWith("#")) break;
      out += empties > 0 ? "\n".repeat(empties) : " ";
      out += uncomment(t).trim();
      empties = 0;
      this.i++;
    }
    // Trailing blank lines belong to whatever follows.
    if (empties > 0) this.i -= empties;
    return resolve(out);
  }

  quoted(text) {
    const start = this.i;
    let s = text;
    let end = closingQuote(s, 0);
    while (end < 0) {
      this.i++;
      if (this.i >= this.lines.length) this.fail("a quoted scalar that never ends", start);
      s += "\n" + this.lines[this.i];
      end = closingQuote(s, 0);
    }
    const rest = s.slice(end + 1).trim();
    if (rest !== "" && !rest.startsWith("#")) this.fail(`unexpected "${rest}" after a quoted scalar`);
    this.i++;
    return unquote(s.slice(1, end), s[0], (m) => this.fail(m, start));
  }

  blockScalar(text, parent) {
    const m = /^([|>])(?:([1-9])([+-]?)|([+-])([1-9]?))?\s*(?:#.*)?$/.exec(text);
    if (!m) this.fail(`a block scalar header "${text}"`);
    const literal = m[1] === "|";
    const explicit = Number(m[2] || m[5] || 0);
    const chomp = m[3] || m[4] || "";
    this.i++;
    let indent = explicit ? Math.max(parent, 0) + explicit : 0;
    const lines = [];
    while (this.i < this.lines.length) {
      const line = this.lines[this.i];
      if (line.trim() === "") {
        lines.push(line.length > indent && indent > 0 ? line.slice(indent) : "");
        this.i++;
        continue;
      }
      const ind = /^ */.exec(line)[0].length;
      if (!indent) {
        if (ind <= parent) break;
        indent = ind;
      }
      if (ind < indent) break;
      lines.push(line.slice(indent));
      this.i++;
    }
    let trailing = 0;
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
      lines.pop();
      trailing++;
    }
    // The blank lines after the scalar belong to whatever follows; keep only their count for chomping.
    if (lines.length === 0) return chomp === "+" ? "\n".repeat(trailing) : "";
    const body = literal ? lines.join("\n") : fold(lines);
    if (chomp === "-") return body;
    if (chomp === "+") return body + "\n" + "\n".repeat(trailing);
    return body + "\n";
  }

  flow(text) {
    // One pass over the lines with the quote state carried across them: a
    // quote opens a scalar only where a scalar starts (after [ { , or :), so
    // an apostrophe in a plain scalar is just a character, and a # starts a
    // comment only outside a quoted scalar.
    const start = this.i;
    let out = "";
    let depth = 0;
    let quote = null;
    let line = text;
    for (;;) {
      for (let k = 0; k < line.length; k++) {
        const c = line[k];
        if (quote) {
          out += c;
          if (quote === '"' && c === "\\" && k + 1 < line.length) out += line[++k];
          else if (c === quote) {
            if (quote === "'" && line[k + 1] === "'") out += line[++k];
            else quote = null;
          }
          continue;
        }
        if (c === "#" && (k === 0 || /[ \t]/.test(line[k - 1]))) break;
        if ((c === '"' || c === "'") && scalarStart(out)) quote = c;
        else if (c === "[" || c === "{") depth++;
        else if (c === "]" || c === "}") depth--;
        out += c;
        if (depth === 0) {
          const rest = uncomment(line.slice(k + 1)).trim();
          if (rest !== "") this.fail(`unexpected "${rest}" after a flow collection`);
          this.i++;
          return new FlowReader(out, (m) => this.fail(m, start), this.anchors).read();
        }
      }
      this.i++;
      if (this.i >= this.lines.length) this.fail("a flow collection that never closes", start);
      out += "\n";
      line = this.lines[this.i];
    }
  }

}

/**
 * Whether a scalar starts after `before` in a flow collection: after [ { , or :,
 * or after an anchor property (&name) that itself stands right after one of them.
 */
function scalarStart(before) {
  const t = before.trimEnd();
  if (/[[{,:]$/.test(t)) return true;
  // The anchor itself must stand where a scalar starts; "foo &bar" is one plain scalar.
  return t.length < before.length && /(?:^|[[{,:])\s*&[^\s,[\]{}]+$/.test(t);
}

/** Folded block scalar lines (indentation already removed) as one string. */
function fold(lines) {
  let out = "";
  let prevNormal = false;
  let empties = 0;
  let first = true;
  for (const line of lines) {
    if (line === "") {
      empties++;
      continue;
    }
    const normal = !/^[ \t]/.test(line);
    if (first) out += "\n".repeat(empties);
    else if (prevNormal && normal) out += empties > 0 ? "\n".repeat(empties) : " ";
    else out += "\n".repeat(empties + 1);
    out += line;
    empties = 0;
    prevNormal = normal;
    first = false;
  }
  return out;
}

class FlowReader {
  constructor(s, fail, anchors) {
    this.s = s;
    this.p = 0;
    this.fail = fail;
    this.anchors = anchors;
  }

  read() {
    const value = this.value();
    this.ws();
    if (this.p < this.s.length) this.fail(`unexpected "${this.s.slice(this.p)}" in a flow collection`);
    return value;
  }

  ws() {
    while (this.p < this.s.length && /\s/.test(this.s[this.p])) this.p++;
  }

  value() {
    this.ws();
    const s = this.s;
    let anchor = null;
    if (s[this.p] === "&") {
      const m = /^&([^\s,[\]{}]+)/.exec(s.slice(this.p));
      anchor = m[1];
      this.p += m[0].length;
      this.ws();
    }
    if (s[this.p] === "!") this.fail("tags aren't read");
    let value;
    const c = s[this.p];
    if (c === "[") value = this.sequence();
    else if (c === "{") value = this.mapping();
    else if (c === "*") {
      const m = /^\*([^\s,[\]{}]+)/.exec(s.slice(this.p));
      if (!this.anchors.has(m[1])) this.fail(`unknown alias *${m[1]}`);
      value = this.anchors.get(m[1]);
      this.p += m[0].length;
    } else if (c === '"' || c === "'") value = this.quoted();
    else value = this.plain();
    if (anchor !== null) this.anchors.set(anchor, value);
    return value;
  }

  quoted() {
    const end = closingQuote(this.s, this.p);
    const q = this.s[this.p];
    const text = unquote(this.s.slice(this.p + 1, end), q, this.fail);
    this.p = end + 1;
    return text;
  }

  /** A plain scalar: raw text, ended by a flow indicator or ": ". */
  plainText() {
    const s = this.s;
    const start = this.p;
    while (this.p < s.length) {
      const c = s[this.p];
      if (",[]{}".includes(c)) break;
      if (c === ":" && (this.p + 1 === s.length || /[\s,[\]{}]/.test(s[this.p + 1]))) break;
      this.p++;
    }
    return s
      .slice(start, this.p)
      .split("\n")
      .map((l) => l.trim())
      .filter((l, k, all) => l !== "" || (k > 0 && k < all.length - 1))
      .join(" ")
      .trim();
  }

  plain() {
    return resolve(this.plainText());
  }

  sequence() {
    this.p++;
    const items = [];
    for (;;) {
      this.ws();
      if (this.s[this.p] === "]") {
        this.p++;
        return items;
      }
      let item = this.value();
      this.ws();
      if (this.s[this.p] === ":") {
        this.p++;
        const v = this.s[this.p] === "," || this.s[this.p] === "]" ? null : this.value();
        item = { [String(item)]: v };
        this.ws();
      }
      items.push(item);
      if (this.s[this.p] === ",") this.p++;
      else if (this.s[this.p] !== "]") this.fail("expected , or ] in a flow sequence");
    }
  }

  mapping() {
    this.p++;
    const map = {};
    for (;;) {
      this.ws();
      if (this.s[this.p] === "}") {
        this.p++;
        return map;
      }
      const c = this.s[this.p];
      const key = c === '"' || c === "'" ? this.quoted() : this.plainText();
      this.ws();
      let value = null;
      if (this.s[this.p] === ":") {
        this.p++;
        this.ws();
        if (this.s[this.p] !== "," && this.s[this.p] !== "}") value = this.value();
      }
      Object.defineProperty(map, String(key), { value, enumerable: true, writable: true, configurable: true });
      this.ws();
      if (this.s[this.p] === ",") this.p++;
      else if (this.s[this.p] !== "}") this.fail("expected , or } in a flow mapping");
    }
  }
}
