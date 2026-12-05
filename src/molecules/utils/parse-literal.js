/**
 * Parse a JavaScript literal without running it.
 *
 * Code atom headers (the legacy `const Inputs = [...]` block and the
 * defaults in a TypeScript `run(...)` signature) are read on the main
 * thread whenever a project is opened, including projects and library
 * molecules written by other people. Evaluating that text would run
 * arbitrary code with access to the page (and the GitHub token), so this
 * parser accepts only plain data:
 *
 *   - arrays and objects (keys may be identifiers, strings or numbers)
 *   - strings in single, double or backtick quotes (backticks without `${`)
 *   - numbers, with an optional leading + or -
 *   - true, false, null, undefined
 *   - comments and trailing commas
 *
 * Anything else (calls, identifiers, operators, getters, spreads) throws.
 *
 * @param {string} text
 * @returns {*} the parsed value
 * @throws {Error} on anything that is not a plain literal
 */
export function parseLiteral(text) {
  if (typeof text !== "string") throw new Error("Expected a string");
  let i = 0;
  const n = text.length;

  const fail = (msg) => {
    throw new Error(`${msg} at position ${i}`);
  };

  const skip = () => {
    while (i < n) {
      const c = text[i];
      if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "﻿" || c === " ") {
        i++;
      } else if (c === "/" && text[i + 1] === "/") {
        while (i < n && text[i] !== "\n") i++;
      } else if (c === "/" && text[i + 1] === "*") {
        const end = text.indexOf("*/", i + 2);
        if (end === -1) fail("Unterminated comment");
        i = end + 2;
      } else {
        break;
      }
    }
  };

  const parseString = () => {
    const quote = text[i++];
    let out = "";
    while (i < n) {
      const c = text[i++];
      if (c === quote) return out;
      if (quote === "`" && c === "$" && text[i] === "{") fail("Template expressions are not allowed");
      if (c === "\\") {
        const e = text[i++];
        if (e === undefined) break;
        if (e === "n") out += "\n";
        else if (e === "t") out += "\t";
        else if (e === "r") out += "\r";
        else if (e === "b") out += "\b";
        else if (e === "f") out += "\f";
        else if (e === "v") out += "\v";
        else if (e === "0" && !/[0-9]/.test(text[i] ?? "")) out += "\0";
        else if (e === "x") {
          const hex = text.slice(i, i + 2);
          if (!/^[0-9a-fA-F]{2}$/.test(hex)) fail("Invalid \\x escape");
          out += String.fromCharCode(parseInt(hex, 16));
          i += 2;
        } else if (e === "u") {
          let code;
          if (text[i] === "{") {
            const end = text.indexOf("}", i);
            const hex = end === -1 ? "" : text.slice(i + 1, end);
            if (!/^[0-9a-fA-F]{1,6}$/.test(hex)) fail("Invalid \\u escape");
            code = parseInt(hex, 16);
            if (code > 0x10ffff) fail("Invalid \\u escape");
            i = end + 1;
          } else {
            const hex = text.slice(i, i + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("Invalid \\u escape");
            code = parseInt(hex, 16);
            i += 4;
          }
          out += String.fromCodePoint(code);
        } else if (e === "\r") {
          if (text[i] === "\n") i++; // line continuation
        } else if (e === "\n" || e === " " || e === " ") {
          // line continuation
        } else out += e;
      } else if ((c === "\n" || c === "\r") && quote !== "`") {
        fail("Unterminated string");
      } else {
        out += c;
      }
    }
    fail("Unterminated string");
  };

  const NUMBER =
    /^[+-]?(?:0[xX][0-9a-fA-F](?:_?[0-9a-fA-F])*|0[oO][0-7](?:_?[0-7])*|0[bB][01](?:_?[01])*|(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?|Infinity)/;

  const parseNumber = () => {
    const m = NUMBER.exec(text.slice(i));
    if (!m) fail("Unexpected token");
    i += m[0].length;
    let s = m[0].replace(/_/g, "");
    let sign = 1;
    if (s[0] === "-" || s[0] === "+") {
      if (s[0] === "-") sign = -1;
      s = s.slice(1);
    }
    return sign * Number(s);
  };

  const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*/;

  const parseKey = () => {
    const c = text[i];
    if (c === '"' || c === "'") return parseString();
    if (c === "`") fail("Template literals cannot be object keys");
    if (c === "[") fail("Computed keys are not allowed");
    const id = IDENT.exec(text.slice(i));
    if (id) {
      i += id[0].length;
      return id[0];
    }
    if (/[0-9.]/.test(c ?? "")) return String(parseNumber());
    fail("Expected a property name");
  };

  let depth = 0;

  const parseValue = () => {
    skip();
    const c = text[i];
    if (c === "[") {
      if (++depth > 100) fail("Nested too deeply");
      i++;
      const arr = [];
      skip();
      while (text[i] !== "]") {
        if (text[i] === ",") fail("Array holes are not allowed");
        arr.push(parseValue());
        skip();
        if (text[i] === ",") {
          i++;
          skip();
        } else if (text[i] !== "]") fail("Expected , or ]");
      }
      i++;
      depth--;
      return arr;
    }
    if (c === "{") {
      if (++depth > 100) fail("Nested too deeply");
      i++;
      // A null prototype means a "__proto__" key is just data.
      const obj = Object.create(null);
      skip();
      while (text[i] !== "}") {
        const key = parseKey();
        skip();
        if (text[i] !== ":") fail("Expected :");
        i++;
        obj[key] = parseValue();
        skip();
        if (text[i] === ",") {
          i++;
          skip();
        } else if (text[i] !== "}") fail("Expected , or }");
      }
      i++;
      depth--;
      // Hand back an ordinary object, defining keys so "__proto__" stays data.
      const plain = {};
      for (const k of Object.keys(obj)) {
        Object.defineProperty(plain, k, {
          value: obj[k],
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return plain;
    }
    if (c === '"' || c === "'" || c === "`") return parseString();
    const id = IDENT.exec(text.slice(i));
    if (id && id[0] !== "Infinity") {
      i += id[0].length;
      if (id[0] === "true") return true;
      if (id[0] === "false") return false;
      if (id[0] === "null") return null;
      if (id[0] === "undefined") return undefined;
      if (id[0] === "NaN") return NaN;
      i -= id[0].length;
      fail(`"${id[0]}" is not a literal`);
    }
    if (c === undefined) fail("Unexpected end of input");
    return parseNumber();
  };

  // Allow the whole value to be wrapped in parentheses, as in `([1, 2])`.
  skip();
  let parens = 0;
  while (text[i] === "(") {
    i++;
    parens++;
    skip();
  }
  const value = parseValue();
  for (; parens > 0; parens--) {
    skip();
    if (text[i] !== ")") fail("Expected )");
    i++;
  }
  skip();
  if (text[i] === ";") {
    i++;
    skip();
  }
  if (i !== n) fail("Unexpected text after the value");
  return value;
}
