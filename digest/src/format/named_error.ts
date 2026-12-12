/**
 * named_error.ts
 * 種類の名前（ValueError、KeyError など）を持つエラー。
 *
 * ログや要約・採点の失敗理由にはエラーの種類の名前を載せてきたので、その名前をそのまま name に持たせる。
 */

export class NamedError extends Error {
  constructor(name: string, message = "") {
    super(message);
    this.name = name;
  }
}
