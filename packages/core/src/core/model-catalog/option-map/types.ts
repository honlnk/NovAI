// 移植自 ZCode 仓库 packages/model-option-map/src/types.ts（Apache-2.0，版权 Z.AI Co., Ltd）。
// 本仓库获取日期 2026-11-30，目录修订号 44。
// 改动：仅把 import 的 .js 扩展名去掉以适配 Bundler 解析；其余逐字保留。

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | readonly JsonValue[];

export interface JsonObject {
  readonly [key: string]: JsonValue;
}

export type RestrictedCelValue = string | number;
export type ModelOptionName = "reasoningLevel" | "maxOutputTokens";

export interface RestrictedCelProgram {
  readonly source: string;
  evaluate(input: RestrictedCelValue): JsonValue;
}

export interface ModelOptionMapProgram {
  readonly source: string;
  evaluate(input: RestrictedCelValue): JsonObject;
}

export class RestrictedCelError extends Error {
  readonly offset: number;

  constructor(message: string, offset: number) {
    super(`${message} at offset ${offset}`);
    this.name = "RestrictedCelError";
    this.offset = offset;
  }
}

export class ModelOptionMapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelOptionMapError";
  }
}
