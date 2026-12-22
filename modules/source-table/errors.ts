// 法规信源后台接口的错误形状：400 由 statusCode 识别，409 由 code = "conflict" 识别（adminHandler 的约定）。
export function badRequest(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 400 });
}

export function conflict(message: string): Error {
  return Object.assign(new Error(message), { code: "conflict" });
}
