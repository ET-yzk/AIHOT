// 英文版用的行业词：类别、标签、主题和公司的英文名。键是 taxonomy.ts、topics.json 里的中文写法或 key；
// 换行业时和它们一起改。网页英文页和英文的公开接口都读这里，没写到的词照原样显示。
import type { CATEGORIES } from "./taxonomy.ts";

type CategoryKey = (typeof CATEGORIES)[number]["key"];

/** 类别：筛选标签、分类 RSS 标题、日报栏目。 */
export const CATEGORY_EN: Record<CategoryKey, { label: string; feedLabel: string; section: string }> = {
  regulation: { label: "Regulation", feedLabel: "Regulation", section: "Regulation & standards" },
  standard: { label: "Standards", feedLabel: "Standards", section: "Regulation & standards" },
  vehicle: { label: "Vehicles", feedLabel: "New vehicles", section: "Vehicles" },
  technology: { label: "Technology", feedLabel: "Technology", section: "Technology" },
  ncap: { label: "NCAP", feedLabel: "NCAP", section: "Safety ratings" },
  customer: { label: "Owners", feedLabel: "Owner feedback", section: "Owner feedback" },
};

/** 标签：本站没有单独的英文短词，没写到的照原样显示中文。 */
export const TAG_EN: Record<string, string> = {};

/** 主题（topics.json 的 slug）：英文页暂时沿用中文名。 */
export const TOPIC_EN: Record<string, { name: string; definition: string }> = {};

/** 主题分组（topics.json 的 groups）。 */
export const TOPIC_GROUP_EN: Record<string, { name: string; blurb: string }> = {};

export const RELEASE_UNIT_EN = { one: "new model", many: "new models" };
