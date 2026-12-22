// 法规信源列表页的浏览器端偏好：记住上次的分组/筛选/搜索/排序/每页条数。
// URL 仍是当前视图的唯一来源；这里只负责在裸 /sources 进入时恢复，以及把显式 URL 状态写回浏览器。
import { readJson, writeRaw } from "../../../apps/web/app/lib/browser-storage.ts";
import { GROUP_KEYS, type SourceGroupKey } from "../groups.ts";

export const SOURCE_LIST_PREFS_KEY = "aihot-source-table-list";
export const SOURCE_LIST_PREFS_VERSION = 1;
export const ALL_VALUE = "all";
export const DEFAULT_GROUP: SourceGroupKey = "incabin";
export const DEFAULT_VEHICLE = "乘用车";
export const DEFAULT_MARKET = "cn";
export const DEFAULT_SORT = "updated";
export const DEFAULT_SIZE = 30;
export const ADVANCED_FILTER_KEYS = ["lifecycle", "cert", "business", "archived"] as const;
export type AdvancedFilterKey = (typeof ADVANCED_FILTER_KEYS)[number];

const VEHICLE_VALUES = [DEFAULT_VEHICLE, "商用车", ALL_VALUE] as const;
const MARKET_VALUES = [DEFAULT_MARKET, "overseas", ALL_VALUE] as const;
const INTERPRETATION_VALUES = ["", "ai", "human"] as const;
const SORT_VALUES = [DEFAULT_SORT, "published", "effective", "effectiveAsc"] as const;
const SIZE_VALUES = [15, DEFAULT_SIZE, 50] as const;
const KNOWN_LIST_PARAMS = new Set<string>([
  "group", "vehicle", "market", "interpretation", "q", ...ADVANCED_FILTER_KEYS, "sort", "size", "page",
]);
const MAX_Q_LENGTH = 200;
const MAX_FILTER_VALUES = 100;
const MAX_FILTER_VALUE_LENGTH = 100;

export interface SourceListState {
  group: SourceGroupKey;
  vehicle: string;
  market: string;
  interpretation: string;
  q: string;
  lifecycle: string[];
  cert: string[];
  business: string[];
  archived: string[];
  sort: string;
  size: number;
}

export const DEFAULT_SOURCE_LIST_STATE: SourceListState = {
  group: DEFAULT_GROUP,
  vehicle: DEFAULT_VEHICLE,
  market: DEFAULT_MARKET,
  interpretation: "",
  q: "",
  lifecycle: [],
  cert: [],
  business: [],
  archived: [],
  sort: DEFAULT_SORT,
  size: DEFAULT_SIZE,
};

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function normalizeSize(value: unknown): number {
  const size = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return (SIZE_VALUES as readonly number[]).includes(size) ? size : DEFAULT_SIZE;
}

function normalizeValues(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > MAX_FILTER_VALUE_LENGTH) continue;
    if (!out.includes(trimmed)) out.push(trimmed);
    if (out.length >= MAX_FILTER_VALUES) break;
  }
  return out;
}

export function normalizeSourceListState(input: unknown): SourceListState {
  const record = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const group = typeof record.group === "string" && (GROUP_KEYS as readonly string[]).includes(record.group)
    ? (record.group as SourceGroupKey)
    : DEFAULT_GROUP;
  return {
    group,
    vehicle: oneOf(record.vehicle, VEHICLE_VALUES, DEFAULT_VEHICLE),
    market: oneOf(record.market, MARKET_VALUES, DEFAULT_MARKET),
    interpretation: oneOf(record.interpretation, INTERPRETATION_VALUES, ""),
    q: typeof record.q === "string" ? record.q.slice(0, MAX_Q_LENGTH) : "",
    lifecycle: normalizeValues(record.lifecycle),
    cert: normalizeValues(record.cert),
    business: normalizeValues(record.business),
    archived: normalizeValues(record.archived),
    sort: oneOf(record.sort, SORT_VALUES, DEFAULT_SORT),
    size: normalizeSize(record.size),
  };
}

/** 把 URL 查询参数归一成列表状态；缺省、非法值回退默认，旧多值参数取第一个值。 */
export function stateFromSearchParams(searchParams: URLSearchParams): SourceListState {
  const input: Record<string, unknown> = {
    group: searchParams.get("group"),
    vehicle: searchParams.get("vehicle"),
    market: searchParams.get("market"),
    interpretation: searchParams.get("interpretation"),
    q: searchParams.get("q") ?? "",
    sort: searchParams.get("sort"),
    size: searchParams.get("size") ?? undefined,
  };
  for (const key of ADVANCED_FILTER_KEYS) input[key] = searchParams.getAll(key);
  return normalizeSourceListState(input);
}

/** 省略默认值的查询串；恢复与写回共用这一种规范形式。 */
export function listStateToSearchParams(state: SourceListState): URLSearchParams {
  const normalized = normalizeSourceListState(state);
  const sp = new URLSearchParams();
  if (normalized.group !== DEFAULT_GROUP) sp.set("group", normalized.group);
  if (normalized.vehicle !== DEFAULT_VEHICLE) sp.set("vehicle", normalized.vehicle);
  if (normalized.market !== DEFAULT_MARKET) sp.set("market", normalized.market);
  if (normalized.interpretation) sp.set("interpretation", normalized.interpretation);
  if (normalized.q) sp.set("q", normalized.q);
  for (const key of ADVANCED_FILTER_KEYS) for (const value of normalized[key]) sp.append(key, value);
  if (normalized.sort !== DEFAULT_SORT) sp.set("sort", normalized.sort);
  if (normalized.size !== DEFAULT_SIZE) sp.set("size", String(normalized.size));
  return sp;
}

export function isDefaultSourceListState(state: SourceListState): boolean {
  return listStateToSearchParams(state).toString() === "";
}

/** URL 带任何列表参数（含 page）都视为显式视图，不用本地偏好覆盖它。 */
export function hasExplicitListParams(searchParams: URLSearchParams): boolean {
  for (const key of searchParams.keys()) {
    if (KNOWN_LIST_PARAMS.has(key)) return true;
  }
  return false;
}

export function isKnownListParam(key: string): boolean {
  return KNOWN_LIST_PARAMS.has(key);
}

/** 读取上次保存的列表状态；无记录、JSON 损坏或版本不符时返回 null。 */
export function readSourceListState(): SourceListState | null {
  const raw = readJson(SOURCE_LIST_PREFS_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.version !== SOURCE_LIST_PREFS_VERSION) return null;
  return normalizeSourceListState(record);
}

/** 保存列表状态；浏览器禁用或写满存储时返回 false，页面仍可正常使用。 */
export function writeSourceListState(state: SourceListState): boolean {
  const normalized = normalizeSourceListState(state);
  return writeRaw(SOURCE_LIST_PREFS_KEY, JSON.stringify({ version: SOURCE_LIST_PREFS_VERSION, ...normalized }));
}
