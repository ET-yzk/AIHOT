// Business group constants shared by the read layer and the pages. Kept free of server imports so
// the browser bundle never pulls in the database driver.
/** 页面的业务分组标签：固定五个，ALL 表示不限制业务分组。 */
export const GROUP_LABELS = {
  incabin: "InCabin",
  exterior: "舱外影像",
  infosec: "信息安全",
  functional: "功能安全",
  all: "ALL",
} as const;
export type SourceGroupKey = keyof typeof GROUP_LABELS;
export const GROUP_KEYS: SourceGroupKey[] = ["incabin", "exterior", "infosec", "functional", "all"];
/** 每个分组对应的业务分类取值；只用于查询，不显示在标签名称上。 */
export const GROUP_CATEGORIES: Record<Exclude<SourceGroupKey, "all">, string[]> = {
  incabin: ["DMS", "OMS"],
  exterior: ["AVM", "哨兵"],
  infosec: ["信息安全", "脱敏"],
  functional: ["功能安全"],
};

export function normaliseGroup(value: string | undefined): SourceGroupKey {
  return value === "incabin" || value === "exterior" || value === "infosec" || value === "functional" || value === "all" ? value : "all";
}
