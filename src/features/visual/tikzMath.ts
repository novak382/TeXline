// The drawing inspector accepts arithmetic, never JavaScript. Expressions are
// parsed once per curve edit. The canvas and generated PGF share the same tree.
type Arithmetic = { at(value: number): number; pgf: string };
const functions = { sin: Math.sin, cos: Math.cos, tan: Math.tan, exp: Math.exp, log: Math.log, sqrt: Math.sqrt, abs: Math.abs };
const ops: Record<string, (a: number, b: number) => number> = {
  '+': (a,b) => a + b, '-': (a,b) => a - b, '*': (a,b) => a * b, '/': (a,b) => a / b, '^': (a,b) => a ** b,
};

export function parseCurveExpression(text: string, variable: 'x' | 't'): Arithmetic | undefined {
  if (text.length > 320) return;
  const tokens = text.match(/\d+\.?\d*|\.\d+|[A-Za-z]+|\S/g) ?? [];
  if (!tokens.length || tokens.length > 96) return;
  let i = 0;
  function expression(min: number): Arithmetic {
    const tok = tokens[i++];
    let value: Arithmetic;
    if (!tok) throw Error();
    if (tok === variable) value = { at: x => x, pgf: '(\\x)' };
    else if (tok.toLowerCase() === 'pi') value = { at: () => Math.PI, pgf: 'pi' };
    else if (/^[\d.]/.test(tok) && Number.isFinite(Number(tok))) value = { at: () => Number(tok), pgf: tok };
    else if (tok === '+' || tok === '-') {
      const arg = expression(3);
      value = tok === '+' ? arg : { at: x => -arg.at(x), pgf: `(-${arg.pgf})` };
    } else {
      if (tok !== '(' && (!Object.hasOwn(functions, tok) || tokens[i++] !== '(')) throw Error();
      const arg = expression(1);
      if (tokens[i++] !== ')') throw Error();
      if (tok === '(') value = arg;
      else {
        const fn = functions[tok as keyof typeof functions];
        const inner = /^(?:sin|cos|tan)$/.test(tok) ? `deg(${arg.pgf})` : arg.pgf;
        value = { at: x => fn(arg.at(x)), pgf: `${tok === 'log' ? 'ln' : tok}(${inner})` };
      }
    }
    for (;;) {
      const op = tokens[i];
      const prec = op === '^' ? 3 : op === '*' || op === '/' ? 2 : op === '+' || op === '-' ? 1 : 0;
      if (prec < min) return value;
      i++;
      const a = value, b = expression(prec + Number(op !== '^'));
      value = { at: x => ops[op](a.at(x), b.at(x)), pgf: `(${a.pgf}${op}${b.pgf})` };
    }
  }
  try {
    const result = expression(1);
    if (i === tokens.length) return result;
  } catch { /* incomplete expression while typing */ }
}

type Curve = { kind: string; expr?: string };
const parsed = new WeakMap<Curve, { key: string; pair: boolean; args: (Arithmetic | undefined)[] }>();
export function curveArguments(p: Curve) {
  const pair = p.kind === 'param';
  const key = p.expr ?? (pair ? '2*cos(t);sin(t)' : '0.25*x^2');
  const old = parsed.get(p);
  if (old?.key === key && old.pair === pair) return old.args;
  const parts = key.length <= 640 ? key.split(';') : [];
  const args = parts.length === (pair ? 2 : 1) ? parts.map(expr => parseCurveExpression(expr, pair ? 't' : 'x')) : [];
  parsed.set(p, { key, pair, args });
  return args;
}
