/**
 * number_format.ts
 * 数値を文字列に書く道具（小数の最短表記、桁を決めた小数、3桁ごとのカンマ）。
 *
 * 書き方は Python の repr(float)、f"{x:.Nf}"、f"{n:,}" と同じ。過去分の JSON やページ、
 * Step Summary に書き出してきた数値と同じ文字列を保つため、この書き方に合わせている。
 */

/** 値を一意に表せる最短の桁で小数を書く（2 → "2.0"、0.00001 → "1e-05"） */
export function formatFloat(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (x === Infinity) return "inf";
  if (x === -Infinity) return "-inf";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  const sign = x < 0 ? "-" : "";
  // toExponential() は値を一意に表せる最短の桁を返す
  const [mantissa = "", expText = "0"] = Math.abs(x).toExponential().split("e");
  const digits = mantissa.replace(".", "");
  const exp = Number(expText);
  if (exp < -4 || exp >= 16) {
    const m = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    return `${sign}${m}e${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
  }
  if (exp < 0) return `${sign}0.${"0".repeat(-exp - 1)}${digits}`;
  if (digits.length <= exp + 1) return `${sign}${digits}${"0".repeat(exp + 1 - digits.length)}.0`;
  return `${sign}${digits.slice(0, exp + 1)}.${digits.slice(exp + 1)}`;
}

/** double の値を「整数の仮数 × 2 の指数」に分ける（丸めを正確に計算するため） */
function decompose(x: number): { mant: bigint; exp: number } {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(x));
  const bits = view.getBigUint64(0);
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  return expBits === 0 ? { mant: frac, exp: -1074 } : { mant: frac | (1n << 52n), exp: expBits - 1075 };
}

/**
 * 小数点以下を digits 桁にして書く。
 * toFixed は真ん中ちょうどの値を大きいほうへ丸め、1e21 以上では指数表記になるため、
 * 二進の値をそのまま 10 進に直して偶数丸めする。
 */
export function formatFixed(x: number, digits: number): string {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x < 0 ? "-inf" : "inf";
  const negative = x < 0 || Object.is(x, -0);
  const { mant, exp } = decompose(x);
  const scaled = mant * 10n ** BigInt(digits);
  let q: bigint;
  if (exp >= 0) {
    q = scaled << BigInt(exp);
  } else {
    const denom = 1n << BigInt(-exp);
    q = scaled / denom;
    const twice = (scaled % denom) * 2n;
    if (twice > denom || (twice === denom && q % 2n === 1n)) q += 1n;
  }
  let s = q.toString();
  if (digits > 0) {
    s = s.padStart(digits + 1, "0");
    s = `${s.slice(0, -digits)}.${s.slice(-digits)}`;
  }
  return (negative ? "-" : "") + s;
}

/** 整数部に 3 桁ごとのカンマを入れる */
export function formatThousands(n: number): string {
  const [intPart, rest] = Number.isInteger(n) ? [BigInt(n).toString(), ""] : splitNumber(String(n));
  const sign = intPart.startsWith("-") ? "-" : "";
  const digits = sign ? intPart.slice(1) : intPart;
  return sign + digits.replace(/\B(?=(\d{3})+$)/g, ",") + rest;
}

function splitNumber(s: string): [string, string] {
  const m = s.match(/^(-?\d+)(.*)$/);
  return m ? [m[1]!, m[2]!] : [s, ""];
}
