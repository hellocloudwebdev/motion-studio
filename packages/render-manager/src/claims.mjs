// Safe, zero-eval frame-range invariant assertions ("claims") for motion-render QA.
// Inspired by Phantom-Con-Artist/jatraa `src/film/draw/expect.ts` (MIT License).
//
// Example claims:
//   "title.bottom < caption.top - 20"
//   "abs(logo.cx - 540) < 4"
//   "hero.opacity == 1 and hero.w >= 200"
//   "title.top >= 250 && caption.bottom <= 1520"

const ALLOWED_FNS = Object.freeze({
  abs: x => Math.abs(x),
  min: (...xs) => Math.min(...xs),
  max: (...xs) => Math.max(...xs),
  floor: x => Math.floor(x),
  ceil: x => Math.ceil(x),
  round: x => Math.round(x)
});

function tokenize(input) {
  const tokens = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    const two = input.slice(i, i + 2);
    if (['<=', '>=', '==', '!=', '&&', '||'].includes(two)) {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }
    if ('<>+-*/(),'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(input[i + 1] || ''))) {
      let j = i;
      while (j < input.length && /[0-9.]/.test(input[j])) j += 1;
      const num = Number(input.slice(i, j));
      if (!Number.isFinite(num)) throw new Error(`Invalid number token at "${input.slice(i, j)}"`);
      tokens.push({ type: 'num', value: num });
      i = j;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i;
      while (j < input.length && /[a-zA-Z0-9_.-]/.test(input[j])) {
        // Stop before a minus sign unless it's part of a layer-id token followed by another identifier char (avoid splitting "a-b" subtraction!)
        if (input[j] === '-') break;
        j += 1;
      }
      const word = input.slice(i, j);
      if (word === 'and') tokens.push({ type: 'op', value: '&&' });
      else if (word === 'or') tokens.push({ type: 'op', value: '||' });
      else if (word === 'true') tokens.push({ type: 'num', value: 1 });
      else if (word === 'false') tokens.push({ type: 'num', value: 0 });
      else tokens.push({ type: 'id', value: word });
      i = j;
      continue;
    }
    throw new Error(`Unexpected character "${ch}" in claim: ${input}`);
  }
  return tokens;
}

/**
 * Compiles a claim string into a pure evaluation function `fn(context) => boolean | number`.
 * Never uses `eval` or `new Function`.
 */
export function compileClaimExpression(expression) {
  const tokens = tokenize(String(expression || '').trim());
  if (!tokens.length) throw new Error('Claim expression cannot be empty.');
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseOr() {
    let left = parseAnd();
    while (peek()?.type === 'op' && peek().value === '||') {
      consume();
      const right = parseAnd();
      const l = left, r = right;
      left = ctx => (l(ctx) || r(ctx) ? 1 : 0);
    }
    return left;
  }

  function parseAnd() {
    let left = parseComparison();
    while (peek()?.type === 'op' && peek().value === '&&') {
      consume();
      const right = parseComparison();
      const l = left, r = right;
      left = ctx => (l(ctx) && r(ctx) ? 1 : 0);
    }
    return left;
  }

  function parseComparison() {
    let left = parseAdd();
    const t = peek();
    if (t?.type === 'op' && ['<', '<=', '>', '>=', '==', '!='].includes(t.value)) {
      const op = consume().value;
      const right = parseAdd();
      const l = left, r = right;
      return ctx => {
        const a = l(ctx);
        const b = r(ctx);
        if (a === undefined || b === undefined) return NaN;
        switch (op) {
          case '<': return a < b ? 1 : 0;
          case '<=': return a <= b ? 1 : 0;
          case '>': return a > b ? 1 : 0;
          case '>=': return a >= b ? 1 : 0;
          case '==': return Math.abs(a - b) <= (ctx.__tolerance ?? 0.5) ? 1 : 0;
          case '!=': return Math.abs(a - b) > (ctx.__tolerance ?? 0.5) ? 1 : 0;
          default: return 0;
        }
      };
    }
    return left;
  }

  function parseAdd() {
    let left = parseMul();
    while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseMul();
      const l = left, r = right;
      left = op === '+' ? ctx => l(ctx) + r(ctx) : ctx => l(ctx) - r(ctx);
    }
    return left;
  }

  function parseMul() {
    let left = parseUnary();
    while (peek()?.type === 'op' && (peek().value === '*' || peek().value === '/')) {
      const op = consume().value;
      const right = parseUnary();
      const l = left, r = right;
      left = op === '*' ? ctx => l(ctx) * r(ctx) : ctx => l(ctx) / r(ctx);
    }
    return left;
  }

  function parseUnary() {
    if (peek()?.type === 'op' && peek().value === '-') {
      consume();
      const operand = parseUnary();
      return ctx => -operand(ctx);
    }
    if (peek()?.type === 'op' && peek().value === '+') {
      consume();
      return parseUnary();
    }
    return parsePrimary();
  }

  function resolveRef(name, ctx) {
    if (name in ctx) return ctx[name];
    const dot = name.indexOf('.');
    if (dot > 0) {
      const obj = name.slice(0, dot);
      const prop = name.slice(dot + 1);
      const entry = ctx.layers?.[obj] ?? ctx[obj];
      if (entry && typeof entry === 'object' && prop in entry) return entry[prop];
    }
    return undefined;
  }

  function parsePrimary() {
    const t = peek();
    if (!t) throw new Error(`Unexpected end of claim expression: ${expression}`);
    if (t.type === 'num') { consume(); return () => t.value; }
    if (t.type === 'op' && t.value === '(') {
      consume();
      const inner = parseOr();
      if (peek()?.value !== ')') throw new Error(`Missing closing ")" in claim: ${expression}`);
      consume();
      return inner;
    }
    if (t.type === 'id') {
      consume();
      if (peek()?.type === 'op' && peek().value === '(') {
        const fn = ALLOWED_FNS[t.value];
        if (!fn) throw new Error(`Unsupported function "${t.value}" in claim: ${expression}`);
        consume(); // '('
        const args = [];
        if (peek()?.value !== ')') {
          args.push(parseOr());
          while (peek()?.value === ',') {
            consume();
            args.push(parseOr());
          }
        }
        if (peek()?.value !== ')') throw new Error(`Missing ")" after ${t.value}() arguments in claim: ${expression}`);
        consume();
        return ctx => fn(...args.map(a => a(ctx)));
      }
      return ctx => resolveRef(t.value, ctx);
    }
    throw new Error(`Unexpected token "${t.value}" in claim: ${expression}`);
  }

  const fn = parseOr();
  if (pos < tokens.length) {
    throw new Error(`Unexpected trailing token "${tokens[pos].value}" in claim: ${expression}`);
  }
  return fn;
}

/**
 * Evaluates a list of claim objects against frame snapshots of measured layer boxes.
 * Each frame snapshot: `{ frame, timeSeconds, width, height, layers: { [id]: { left, top, right, bottom, cx, cy, w, h, opacity } } }`.
 */
export function evaluateClaims(claims = [], frameSnapshots = []) {
  const results = claims.map(raw => {
    const claim = typeof raw === 'string' ? { that: raw } : raw;
    const expr = compileClaimExpression(claim.that);
    const fromSec = Number.isFinite(claim.from) ? claim.from : -Infinity;
    const toSec = Number.isFinite(claim.to) ? claim.to : Infinity;
    const atSec = Number.isFinite(claim.at) ? claim.at : null;
    const tolerance = Number.isFinite(claim.within) ? claim.within : 0.5;

    let checkedFrames = 0;
    let passedFrames = 0;
    let skippedFrames = 0;
    let firstFail = null;

    for (const snap of frameSnapshots) {
      if (atSec !== null) {
        if (Math.abs(snap.timeSeconds - atSec) > 0.05) continue;
      } else if (snap.timeSeconds < fromSec || snap.timeSeconds > toSec) {
        continue;
      }
      const val = expr({
        film: { width: snap.width, height: snap.height },
        T: snap.timeSeconds,
        layers: snap.layers || {},
        __tolerance: tolerance
      });
      if (Number.isNaN(val)) {
        skippedFrames += 1;
        continue;
      }
      checkedFrames += 1;
      if (val) {
        passedFrames += 1;
      } else if (!firstFail) {
        firstFail = { frame: snap.frame, timeSeconds: Number(snap.timeSeconds.toFixed(3)) };
      }
    }

    const ok = checkedFrames > 0 && firstFail === null;
    return {
      that: claim.that,
      ok,
      checkedFrames,
      passedFrames,
      skippedFrames,
      firstFail,
      message: checkedFrames === 0
        ? `No sampled frames matched the requested range or layer IDs for "${claim.that}".`
        : ok
          ? `True on all ${checkedFrames} checked frame(s).`
          : `Failed first at frame ${firstFail.frame} (${firstFail.timeSeconds}s); passed ${passedFrames}/${checkedFrames}.`
    };
  });

  return {
    ok: results.every(r => r.ok),
    claimCount: results.length,
    passedCount: results.filter(r => r.ok).length,
    failedCount: results.filter(r => !r.ok).length,
    results
  };
}
