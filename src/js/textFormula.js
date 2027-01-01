import { parse } from "mathjs";
import GlobalVariables from "./globalvariables.js";

/**
 * A text input holds plain text or a formula: the name of an Input or
 * Constant, math with names (Width * 2), or quoted text joined to it
 * ("W: " + Width).
 *
 * mathjs reads most plain text as math too. "Battery Divider" is Battery times
 * Divider, "Battery #2" is Battery and a comment, and "50% Wool" is a
 * remainder. So text is only a formula if every word in it is a name it can
 * use, with one of these operators between them.
 */
const OPERATORS = new Set([
  "add",
  "subtract",
  "multiply",
  "divide",
  "pow",
  "unaryMinus",
  "unaryPlus",
]);

/** What mathjs knows a word as: "number" for pi, "function" for round. */
function mathType(word) {
  try {
    return typeof GlobalVariables.limitedEvaluate(word);
  } catch {
    return undefined;
  }
}

function isMath(node, path) {
  if (node.isSymbolNode) {
    return mathType(node.name) === (path === "fn" ? "function" : "number");
  }
  if (node.isOperatorNode) return OPERATORS.has(node.fn) && !node.implicit;
  return node.isConstantNode || node.isParenthesisNode || node.isFunctionNode;
}

/**
 * The names used by the formula in a text input, or none if it's plain text.
 * @param {string} text
 * @param {(name: string) => boolean} isName - Whether this is the name of an
 * Input or Constant that the text can use
 * @returns {string[]}
 */
export function namesInTextFormula(text, isName) {
  let formula;
  try {
    formula = parse(text);
  } catch {
    return [];
  }
  const names = new Set();
  let isFormula = !formula.comment;
  formula.traverse((node, path) => {
    if (!isFormula) return;
    if (node.isSymbolNode && path !== "fn" && isName(node.name)) {
      names.add(node.name);
    } else {
      isFormula = isMath(node, path);
    }
  });
  return isFormula ? [...names] : [];
}

/**
 * What the formula in a text input comes to, or the text itself if that isn't
 * a number or text (Width / 0).
 * @param {string} text
 * @param {Map<string, any>} values - The value of each name it uses
 * @returns {number|string}
 */
export function evaluateTextFormula(text, values) {
  const isQuoted = (node) =>
    node.isConstantNode && typeof node.value === "string";
  const evaluate = (node) => {
    // mathjs only adds numbers, so join quoted text here
    if (node.fn === "add" && node.filter(isQuoted).length > 0) {
      return node.args.map(evaluate).join("");
    }
    return GlobalVariables.limitedEvaluate(node.toString(), values);
  };
  try {
    const result = evaluate(parse(text));
    if (typeof result === "string" || Number.isFinite(result)) return result;
  } catch {
    // Not something mathjs can work out, such as Wood * 2
  }
  return text;
}
