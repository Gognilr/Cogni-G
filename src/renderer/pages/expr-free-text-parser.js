'use strict';
/**
 * V5.3 W3 — 表达式自由文本语法糖：自研 tokenizer / 递归下降 parser。
 *
 * 定位：在 E2 结构化条件行编辑器之上，给用户一条“输入一行公式 → 解析为 E1 AST”的
 * 快捷通道。**这不是裸表达式直存**——解析产物必须先过本模块的结构校验，再回填到
 * page-rules-center.js 的结构化条件行编辑器由用户确认后才调用 saveExpressionRule
 * 落库；超出条件行表示能力时，仍须核对结构化语义预览并手动确认。后端 validateExprAst 仍是最终兜底。不要因为
 * 看到这里有一个单行文本框就以为违反了 UX 公约③（禁裸 JSON/裸表达式输入框），本模块
 * 的产物从不会被直接保存——删除这个免责声明前请先确认调用方仍遵守这条纪律。
 *
 * 安全红线（与 expression-rule-service.ts 一致，永久规则）：
 *   - 全文件不含 eval / Function / new Function，不做任何字符串转代码执行。
 *   - 只做纯函数式的字符扫描 + 递归下降解析 + AST 拼装，无动态执行面。
 *
 * 文法（优先级从低到高）：
 *   expr       := orExpr
 *   orExpr     := andExpr (('or' | '或' | '||') andExpr)*
 *   andExpr    := notExpr (('and' | '且' | '&&') notExpr)*
 *   notExpr    := ('not' | '非' | '!') notExpr | comparison
 *   comparison := arith ((> | >= | < | <= | == | !=) arith)?
 *   arith      := term (('+' | '-') term)*
 *   term       := unary (('*' | '/') unary)*
 *   unary      := '-' unary | power
 *   power      := primary ('^' power)?
 *   primary    := NUMBER | IDENT | IDENT '(' args ')' | '(' orExpr ')'
 *
 * token 白名单：数字（含小数/一元负号）、标识符（中英文/下划线，作字段引用）、
 * 算符 + - * / > >= < <= == != 且/或/非/and/or/not/&&/||/! 、括号。任何白名单外
 * 字符一律解析失败并给出人语错误 + 1-based 字符位置。
 *
 * 字段名解析：IDENT 先产出未消解的 {t:'ident', name} 节点，交 resolveIdents 按传入
 * 的字段选项（{code, name}[]，通常取自 dict.listFields）做 name/code 双向精确匹配：
 * 唯一命中 → {t:'field', code}；多义（同名不同 code）→ 暂停解析，返回候选清单交调用
 * 方弹出选择，选定后以 overrides[name]=code 的形式重新解析；零命中 → 报错。
 */
(function () {
  var MAX_NODES = 50;
  var MAX_DEPTH = 10;
  var MAX_TOKENS = 200;
  var MAX_TEXT_LENGTH = 4000;
  var ARITH_OPS = ['+', '-', '*', '/'];
  var CMP_OPS = ['>', '>=', '<', '<=', '==', '!='];
  var LOGIC_OPS = ['and', 'or'];
  var FN_ARITY = { pow: 2, exp: 1, ln: 1, sqrt: 1, abs: 1, min: 2, max: 2 };

  // 中文原文即 key；无 t() 时（如 Node 测试环境）直接回退中文，绝不暴露裸 key。
  function tr(zh, params) {
    if (typeof window !== 'undefined' && typeof window.t === 'function') return window.t(zh, params);
    if (typeof globalThis !== 'undefined' && typeof globalThis.t === 'function') return globalThis.t(zh, params);
    if (!params) return zh;
    var out = zh;
    Object.keys(params).forEach(function (k) {
      out = out.split('{' + k + '}').join(String(params[k]));
    });
    return out;
  }

  function ParseError(message) {
    this.message = message;
    this.name = 'ExprFreeTextParseError';
  }
  ParseError.prototype = Object.create(Error.prototype);

  // ─── tokenizer ──────────────────────────────────────────────────────────
  var KEYWORDS = { 'and': 'AND', 'or': 'OR', 'not': 'NOT', '且': 'AND', '或': 'OR', '非': 'NOT' };
  var FN_ALIASES = { '平方根': 'sqrt', '根号': 'sqrt', '绝对值': 'abs', '自然对数': 'ln' };

  function isIdentStart(ch) { return !!ch && /[A-Za-z_\u3400-\u9fff]/.test(ch); }
  function isIdentPart(ch) { return !!ch && /[A-Za-z0-9_\u3400-\u9fff]/.test(ch); }
  function isDigit(ch) { return ch >= '0' && ch <= '9'; }
  function logicChar(ch) { return ch === '且' || ch === '或' || ch === '非'; }
  function symbol(ch) {
    if (!ch) return ch;
    var point = ch.charCodeAt(0);
    if (point >= 0xff01 && point <= 0xff5e) return String.fromCharCode(point - 0xfee0);
    return ({'×':'*', '÷':'/', '−':'-'})[ch] || ch;
  }

  function tokenize(text, fieldOpts) {
    // Only exact caller-supplied aliases may contain adjacent logical words. Symbols in names
    // require [exact field name], so a real "A-B" field never silently overrides A minus B.
    var aliases = Array.from(new Set((fieldOpts || []).flatMap(function(field) {
      return [field.code, field.name].filter(function(name) {
        return typeof name === 'string' && isIdentStart(name[0]) &&
          Array.from(name).every(isIdentPart) && !Object.prototype.hasOwnProperty.call(KEYWORDS, name.toLowerCase()) &&
          !Object.prototype.hasOwnProperty.call(FN_ARITY, name) && !Object.prototype.hasOwnProperty.call(FN_ALIASES, name) &&
          name !== '次方' && name !== '次幂';
      });
    }))).sort(function(a, b) { return b.length - a.length; });
    var tokens = [];
    var i = 0;
    var n = text.length;
    while (i < n) {
      var ch = symbol(text[i]);
      if (/\s/.test(ch)) { i++; continue; }
      if (tokens.length >= MAX_TOKENS) {
        return { ok: false, error: tr('表达式过长（超过 {max} 个符号），请简化或拆分为多条规则', { max: MAX_TOKENS }), pos: i + 1 };
      }

      if (ch === '[') {
        var at = i++, fieldName = '', closed = false;
        while (i < n) {
          if (symbol(text[i]) === ']') {
            if (symbol(text[i + 1]) === ']') { fieldName += text[i]; i += 2; continue; }
            i++; closed = true; break;
          }
          fieldName += text[i++];
        }
        if (!closed || !fieldName) return {
          ok: false, error: tr('第 {pos} 个字符附近需要完整的方括号字段名', { pos: at + 1 }), pos: at + 1
        };
        tokens.push({ type: 'FIELD', value: fieldName, pos: at + 1 });
        continue;
      }

      if (isDigit(ch) || (ch === '.' && isDigit(symbol(text[i + 1])))) {
        var start = i, numeral = '';
        while (i < n && isDigit(symbol(text[i]))) numeral += symbol(text[i++]);
        if (symbol(text[i]) === '.') {
          numeral += '.'; i++;
          while (i < n && isDigit(symbol(text[i]))) numeral += symbol(text[i++]);
        }
        if (/^[eE]$/.test(symbol(text[i]))) {
          var exponent = i + 1;
          if (symbol(text[exponent]) === '+' || symbol(text[exponent]) === '-') exponent++;
          if (!isDigit(symbol(text[exponent]))) return {
            ok: false, error: tr('第 {pos} 个字符附近科学计数法的指数不完整', { pos: i + 1 }), pos: i + 1
          };
          while (i < exponent || isDigit(symbol(text[i]))) numeral += symbol(text[i++]);
        }
        tokens.push({ type: 'NUMBER', value: Number(numeral), pos: start + 1 });
        continue;
      }

      if (isIdentStart(text[i])) {
        var known = aliases.find(function(name) {
          if (!text.startsWith(name, i)) return false;
          var next = text[i + name.length];
          return !isIdentPart(next) || logicChar(next);
        });
        if (known) {
          tokens.push({ type: 'FIELD', value: known, pos: i + 1 }); i += known.length; continue;
        }
        if (logicChar(ch)) {
          tokens.push({ type: KEYWORDS[ch], pos: i + 1 }); i++; continue;
        }
        var start2 = i;
        i++;
        while (i < n && isIdentPart(text[i]) && !logicChar(text[i])) i++;
        var raw = text.slice(start2, i);
        if (raw === '次方' || raw === '次幂') { tokens.push({ type: 'CARET', pos: start2 + 1 }); continue; }
        var fnAlias = Object.prototype.hasOwnProperty.call(FN_ALIASES, raw) ? FN_ALIASES[raw] : null;
        if (fnAlias) raw = fnAlias;
        var kw = KEYWORDS[raw] || KEYWORDS[raw.toLowerCase()];
        if (kw) tokens.push({ type: kw, pos: start2 + 1 });
        else tokens.push({ type: 'IDENT', value: raw, pos: start2 + 1 });
        continue;
      }

      if (ch === '(') { tokens.push({ type: 'LPAREN', pos: i + 1 }); i++; continue; }
      if (ch === ')') { tokens.push({ type: 'RPAREN', pos: i + 1 }); i++; continue; }
      if (ch === '+') { tokens.push({ type: 'PLUS', pos: i + 1 }); i++; continue; }
      if (ch === '-') { tokens.push({ type: 'MINUS', pos: i + 1 }); i++; continue; }
      if (ch === '*') { tokens.push({ type: 'STAR', pos: i + 1 }); i++; continue; }
      if (ch === '/') { tokens.push({ type: 'SLASH', pos: i + 1 }); i++; continue; }
      if (ch === '^') { tokens.push({ type: 'CARET', pos: i + 1 }); i++; continue; }
      if (ch === ',') { tokens.push({ type: 'COMMA', pos: i + 1 }); i++; continue; }

      if (ch === '≥' || ch === '≤' || ch === '≠') {
        tokens.push({ type: 'CMP', op: ch === '≥' ? '>=' : ch === '≤' ? '<=' : '!=', pos: i + 1 }); i++; continue;
      }
      if (ch === '>') {
        if (symbol(text[i + 1]) === '=') { tokens.push({ type: 'CMP', op: '>=', pos: i + 1 }); i += 2; }
        else { tokens.push({ type: 'CMP', op: '>', pos: i + 1 }); i++; }
        continue;
      }
      if (ch === '<') {
        if (symbol(text[i + 1]) === '=') { tokens.push({ type: 'CMP', op: '<=', pos: i + 1 }); i += 2; }
        else { tokens.push({ type: 'CMP', op: '<', pos: i + 1 }); i++; }
        continue;
      }
      if (ch === '=') {
        if (symbol(text[i + 1]) === '=') { tokens.push({ type: 'CMP', op: '==', pos: i + 1 }); i += 2; continue; }
        return { ok: false, error: tr('第 {pos} 个字符「=」需写成「==」表示相等比较', { pos: i + 1 }), pos: i + 1 };
      }
      if (ch === '!') {
        if (symbol(text[i + 1]) === '=') { tokens.push({ type: 'CMP', op: '!=', pos: i + 1 }); i += 2; continue; }
        tokens.push({ type: 'NOT', pos: i + 1 }); i++; continue;
      }
      if (ch === '&' && symbol(text[i + 1]) === '&') { tokens.push({ type: 'AND', pos: i + 1 }); i += 2; continue; }
      if (ch === '|' && symbol(text[i + 1]) === '|') { tokens.push({ type: 'OR', pos: i + 1 }); i += 2; continue; }

      return { ok: false, error: tr('第 {pos} 个字符「{ch}」不是允许的符号', { pos: i + 1, ch: ch }), pos: i + 1 };
    }
    tokens.push({ type: 'EOF', pos: n + 1 });
    return { ok: true, tokens: tokens };
  }

  // ─── 递归下降 parser：产出未消解字段引用的 AST（field 位置为 {t:'ident', name}）──
  function parseTokens(tokens) {
    var pos = 0;
    function peek() { return tokens[pos]; }
    function advance() { return tokens[pos++]; }

    function parseOr() {
      var node = parseAnd();
      while (peek().type === 'OR') { advance(); node = { t: 'bin', op: 'or', l: node, r: parseAnd() }; }
      return node;
    }
    function parseAnd() {
      var node = parseNot();
      while (peek().type === 'AND') { advance(); node = { t: 'bin', op: 'and', l: node, r: parseNot() }; }
      return node;
    }
    function parseNot() {
      if (peek().type === 'NOT') { advance(); return { t: 'not', x: parseNot() }; }
      return parseComparison();
    }
    function parseComparison() {
      var l = parseArith();
      if (peek().type === 'CMP') {
        var op = advance().op;
        return { t: 'bin', op: op, l: l, r: parseArith() };
      }
      return l;
    }
    function parseArith() {
      var node = parseTerm();
      while (peek().type === 'PLUS' || peek().type === 'MINUS') {
        var op = advance().type === 'PLUS' ? '+' : '-';
        node = { t: 'bin', op: op, l: node, r: parseTerm() };
      }
      return node;
    }
    function parseTerm() {
      var node = parseUnary();
      while (peek().type === 'STAR' || peek().type === 'SLASH') {
        var op = advance().type === 'STAR' ? '*' : '/';
        node = { t: 'bin', op: op, l: node, r: parseUnary() };
      }
      return node;
    }
    function parseUnary() {
      if (peek().type === 'MINUS') {
        advance();
        var x = parseUnary();
        if (x.t === 'const') return { t: 'const', v: -x.v };
        return { t: 'bin', op: '-', l: { t: 'const', v: 0 }, r: x };
      }
      return parsePower();
    }
    function parsePower() {
      var node = parsePrimary();
      if (peek().type === 'CARET') {
        advance();
        node = { t: 'fn', name: 'pow', args: [node, parseUnary()] }; // 右结合，允许负指数
      }
      return node;
    }
    function parsePrimary() {
      var tok = peek();
      if (tok.type === 'NUMBER') { advance(); return { t: 'const', v: tok.value }; }
      if (tok.type === 'FIELD') { advance(); return { t: 'ident', name: tok.value }; }
      if (tok.type === 'IDENT') {
        advance();
        if (peek().type !== 'LPAREN') return { t: 'ident', name: tok.value };
        if (!Object.prototype.hasOwnProperty.call(FN_ARITY, tok.value)) {
          throw new ParseError(tr('不支持的函数：{name}', { name: tok.value }));
        }
        advance();
        var args = [];
        if (peek().type !== 'RPAREN') {
          args.push(parseOr());
          while (peek().type === 'COMMA') { advance(); args.push(parseOr()); }
        }
        if (peek().type !== 'RPAREN') throw new ParseError(tr('第 {pos} 个字符附近缺少函数右括号「)」', { pos: peek().pos }));
        advance();
        return { t: 'fn', name: tok.value, args: args };
      }
      if (tok.type === 'LPAREN') {
        advance();
        var node = parseOr();
        if (peek().type !== 'RPAREN') {
          throw new ParseError(tr('第 {pos} 个字符附近缺少右括号「)」，请检查括号是否配对', { pos: peek().pos }));
        }
        advance();
        return node;
      }
      throw new ParseError(tr('第 {pos} 个字符附近缺少字段名、数字或左括号，无法识别该表达式', { pos: tok.pos }));
    }

    try {
      var ast = parseOr();
      if (peek().type !== 'EOF') {
        throw new ParseError(tr('第 {pos} 个字符起有多余内容，请检查括号是否配对或删除多余部分', { pos: peek().pos }));
      }
      return { ok: true, ast: ast };
    } catch (e) {
      if (e instanceof ParseError) return { ok: false, error: e.message };
      throw e;
    }
  }

  // ─── 字段名解析（唯一/多义/零命中三态）──────────────────────────────────
  function matchField(name, fieldOpts) {
    var opts = fieldOpts || [];
    var seenCodes = Object.create(null);
    var candidates = [];
    for (var i = 0; i < opts.length; i++) {
      var f = opts[i] || {};
      if (f.code === name || f.name === name) {
        if (!seenCodes[f.code]) { seenCodes[f.code] = true; candidates.push({ code: f.code, name: f.name || f.code }); }
      }
    }
    if (candidates.length === 0) return { status: 'none' };
    if (candidates.length === 1) return { status: 'unique', code: candidates[0].code, name: candidates[0].name };
    return { status: 'ambiguous', candidates: candidates };
  }

  // ─── ident → field 消解；遇多义即暂停并返回候选（调用方选定后以 overrides 重解析）──
  function resolveIdents(ast, fieldOpts, overrides) {
    overrides = overrides || {};
    var ambiguous = null;
    var missing = null;
    function walk(node) {
      if (!node) return node;
      if (node.t === 'ident') {
        var m = matchField(node.name, fieldOpts);
        if (m.status === 'ambiguous' && Object.prototype.hasOwnProperty.call(overrides, node.name)) {
          var selected = m.candidates.find(function(candidate) { return candidate.code === overrides[node.name]; });
          if (selected) return { t: 'field', code: selected.code };
        }
        if (m.status === 'unique') return { t: 'field', code: m.code };
        if (m.status === 'ambiguous') {
          if (!ambiguous) ambiguous = { name: node.name, candidates: m.candidates };
          return node;
        }
        if (!missing) missing = node.name;
        return node;
      }
      if (node.t === 'not') return { t: 'not', x: walk(node.x) };
      if (node.t === 'bin') return { t: 'bin', op: node.op, l: walk(node.l), r: walk(node.r) };
      if (node.t === 'fn') return { t: 'fn', name: node.name, args: (node.args || []).map(walk) };
      return node;
    }
    var resolved = walk(ast);
    if (ambiguous) return { ok: false, stage: 'ambiguous', name: ambiguous.name, candidates: ambiguous.candidates };
    if (missing) return { ok: false, stage: 'missing', error: tr('找不到字段「{name}」，请检查名称是否正确', { name: missing }) };
    return { ok: true, ast: resolved };
  }

  // ─── 结构校验（镜像 expression-rule-service.ts 的 validateExprAst：节点数/深度/静态类型/根须布尔）──
  function validateStructure(ast, opts) {
    var expectedRoot = (opts && opts.root) || 'boolean';
    var count = 0;
    function infer(node, depth) {
      count++;
      if (count > MAX_NODES) throw new Error(tr('表达式节点数超过上限（>{max}）', { max: MAX_NODES }));
      if (depth > MAX_DEPTH) throw new Error(tr('表达式嵌套深度超过上限（>{max}）', { max: MAX_DEPTH }));
      if (!node || typeof node !== 'object') throw new Error(tr('表达式节点必须为对象'));
      switch (node.t) {
        case 'field': return 'number';
        case 'const':
          if (typeof node.v !== 'number' || !isFinite(node.v)) throw new Error(tr('数值必须为有限数字'));
          return 'number';
        case 'not': {
          var xt = infer(node.x, depth + 1);
          if (xt !== 'boolean') throw new Error(tr('「非」只能作用于布尔子表达式'));
          return 'boolean';
        }
        case 'fn': {
          if (!Object.prototype.hasOwnProperty.call(FN_ARITY, node.name)) throw new Error(tr('不支持的函数：{name}', { name: String(node.name) }));
          if (!Array.isArray(node.args)) throw new Error(tr('函数「{name}」的 args 必须为数组', { name: node.name }));
          if (node.args.length !== FN_ARITY[node.name]) throw new Error(tr('函数「{name}」必须有 {count} 个参数', { name: node.name, count: FN_ARITY[node.name] }));
          for (var i = 0; i < node.args.length; i++) {
            if (infer(node.args[i], depth + 1) !== 'number') throw new Error(tr('函数「{name}」的参数必须为数值表达式', { name: node.name }));
          }
          return 'number';
        }
        case 'bin': {
          var op = node.op;
          var lt = infer(node.l, depth + 1);
          var rt = infer(node.r, depth + 1);
          if (ARITH_OPS.indexOf(op) >= 0) {
            if (lt !== 'number' || rt !== 'number') throw new Error(tr('算术运算符「{op}」的操作数必须为数值', { op: op }));
            return 'number';
          }
          if (CMP_OPS.indexOf(op) >= 0) {
            if (lt !== 'number' || rt !== 'number') throw new Error(tr('比较运算符「{op}」的操作数必须为数值', { op: op }));
            return 'boolean';
          }
          if (LOGIC_OPS.indexOf(op) >= 0) {
            if (lt !== 'boolean' || rt !== 'boolean') throw new Error(tr('逻辑运算符「{op}」的操作数必须为布尔表达式', { op: op }));
            return 'boolean';
          }
          throw new Error(tr('不支持的运算符：{op}', { op: op }));
        }
        default:
          throw new Error(tr('未知的节点类型：{t}', { t: String(node.t) }));
      }
    }
    try {
      var rootType = infer(ast, 1);
      if (rootType !== expectedRoot) {
        throw new Error(expectedRoot === 'boolean'
          ? tr('公式整体必须是一个判断，顶层须为比较或逻辑运算（如 A > B 或 A > B 且 C < D）')
          : tr('公式整体必须是数值表达式'));
      }
      return { ok: true, node_count: count };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  // ─── 一站式入口：文本 → （消解后的）AST；multi-pass 由调用方通过 overrides 驱动 ──
  function parseExprFreeText(text, fieldOpts, overrides, opts) {
    if (typeof text !== 'string' || !text.trim()) {
      return { ok: false, stage: 'empty', error: tr('请先输入一行公式再解析') };
    }
    if (text.length > MAX_TEXT_LENGTH) {
      return { ok: false, stage: 'tokenize', error: tr('表达式过长（超过 {max} 个字符），请简化或拆分为多条规则', { max: MAX_TEXT_LENGTH }) };
    }
    var tk = tokenize(text, fieldOpts);
    if (!tk.ok) return { ok: false, stage: 'tokenize', error: tk.error, pos: tk.pos };
    // token 总数上限：递归下降的调用深度随 token 数受限，防止超深嵌套（如大量连续
    // 左括号）在 MAX_DEPTH 结构校验之前就在解析阶段爆栈（RangeError 不是 ParseError，
    // 会绕过人语错误通道）。MAX_NODES=50 的合法表达式远用不到 200 个 token。
    if (tk.tokens.length > MAX_TOKENS) {
      return { ok: false, stage: 'tokenize', error: tr('表达式过长（超过 {max} 个符号），请简化或拆分为多条规则', { max: MAX_TOKENS }) };
    }
    var pr = parseTokens(tk.tokens);
    if (!pr.ok) return { ok: false, stage: 'parse', error: pr.error };
    var rs = resolveIdents(pr.ast, fieldOpts, overrides);
    if (!rs.ok) return rs;
    var v = validateStructure(rs.ast, opts);
    if (!v.ok) return { ok: false, stage: 'validate', error: v.error };
    return { ok: true, ast: rs.ast };
  }

  var ExprFreeTextParser = {
    tokenize: tokenize,
    parseTokens: parseTokens,
    matchField: matchField,
    resolveIdents: resolveIdents,
    validateStructure: validateStructure,
    parseExprFreeText: parseExprFreeText,
    MAX_NODES: MAX_NODES,
    MAX_DEPTH: MAX_DEPTH,
    MAX_TOKENS: MAX_TOKENS
  };

  if (typeof window !== 'undefined') window.ExprFreeTextParser = ExprFreeTextParser;
  if (typeof module !== 'undefined' && module.exports) module.exports = ExprFreeTextParser;
})();
