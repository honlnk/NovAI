// 移植自 ZCode 仓库 packages/model-option-map/src/option-maps.ts（Apache-2.0，版权 Z.AI Co., Ltd）。
// 本仓库获取日期 2026-11-30，目录修订号 44。
// 改动：仅把 import 的 .js 扩展名去掉以适配 Bundler 解析；其余逐字保留。

import { compileModelOptionMap } from "./compiler";
import { applyOrderedJsonMergePatches, type NamedJsonMergePatch } from "./merge-patch";
import { ModelOptionMapError, type JsonObject, type ModelOptionMapProgram } from "./types";

export interface ModelOptionMapSpecs {
  readonly reasoningLevel: { readonly map: string };
  readonly maxOutputTokens: { readonly map: string };
}

export interface ModelOptionValues {
  readonly reasoningLevel: string;
  readonly maxOutputTokens: number;
}

export interface CompiledModelOptionMaps {
  apply(body: JsonObject, values: ModelOptionValues): JsonObject;
}

/** Model 创建时编译一次；每个请求只绑定本轮冻结的 Option value。 */
export function compileModelOptionMaps(specs: ModelOptionMapSpecs): CompiledModelOptionMaps {
  const reasoningLevel = compileModelOptionMap(specs.reasoningLevel.map, "reasoningLevel");
  const maxOutputTokens = compileModelOptionMap(specs.maxOutputTokens.map, "maxOutputTokens");
  return Object.freeze({
    apply(body: JsonObject, values: ModelOptionValues): JsonObject {
      const patches: NamedJsonMergePatch[] = [];
      if (values.reasoningLevel === undefined) {
        throw new ModelOptionMapError("reasoningLevel requires an effective value");
      }
      patches.push(optionPatch("reasoningLevel", reasoningLevel, values.reasoningLevel));
      patches.push(optionPatch("maxOutputTokens", maxOutputTokens, values.maxOutputTokens));
      return applyOrderedJsonMergePatches(body, patches);
    },
  });
}

function optionPatch(
  option: string,
  program: ModelOptionMapProgram,
  value: string | number,
): NamedJsonMergePatch {
  return { option, patch: program.evaluate(value) };
}
