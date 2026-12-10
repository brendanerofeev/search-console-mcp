import { decimalUsd } from "./receipt-format.js";

export type KeywordVolumeFacts = {
  keyword: string;
  searchVolume: number | null;
  competitionLabel: string | null;
  competitionIndex: number | null;
  competitionIndexRaw: number | null;
  lowBidUsd: string | null;
  highBidUsd: string | null;
  cpcUsd: string | null;
  monthly: Array<{ year: number; month: number; volume: number | null }> | null;
};
export type BacklinkSummaryFacts = {
  target: string;
  rank: number | null;
  backlinks: number;
  referringDomains: number;
  referringMainDomains: number | null;
  brokenBacklinks: number | null;
  spamScore: number | null;
};
export type ReferringDomainFacts = {
  domain: string;
  target: string;
  rank: number | null;
  backlinks: number | null;
  dofollowBacklinks: number | null;
  firstSeen: string | null;
  lastSeen: string | null;
  spamScore: number | null;
};
export type IntersectionFacts = {
  domain: string;
  rank: number | null;
  competitorsLinked: number;
  backlinks: number | null;
  spamScore: number | null;
};

type ObjectValue = Record<string, unknown>;
const own = (value: ObjectValue, key: string) =>
  Object.prototype.hasOwnProperty.call(value, key);
function invalid(field: string): never {
  throw new Error(`Invalid DataForSEO ${field}`);
}
function object(value: unknown, field: string): ObjectValue {
  if (
    value === null || typeof value !== "object" || Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) invalid(`${field}: expected object`);
  return value as ObjectValue;
}
function text(value: unknown, field: string): string {
  if (
    typeof value !== "string" || value.includes("\u0000") ||
    /[\uD800-\uDFFF]/.test(value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""))
  ) invalid(`${field}: expected PostgreSQL-safe text`);
  return value;
}
function integer(value: unknown, field: string, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max)
    invalid(`${field}: expected nonnegative safe integer <= ${max}`);
  return value;
}
function optionalInteger(value: unknown, field: string, max = Number.MAX_SAFE_INTEGER): number | null {
  return value === undefined || value === null ? null : integer(value, field, max);
}
function keyword(value: unknown): string {
  const result = text(value, "keyword").trim().replace(/\s+/g, " ").toLowerCase();
  if (!result) invalid("blank keyword");
  return result;
}
/** Hosts only: do not silently turn a URL/path into a referring domain. */
function domain(value: unknown): string {
  const result = text(value, "domain").trim().toLowerCase();
  if (
    result.length > 253 || !result ||
    !result.split(".").every((label) =>
      label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))
  ) invalid("domain: expected DNS hostname");
  return result;
}
function results(envelope: unknown): unknown[] {
  const root = object(envelope, "envelope");
  if (root.status_code !== 20000) invalid("outer status");
  if (!Array.isArray(root.tasks) || root.tasks.length !== 1)
    invalid("tasks: expected exactly one task");
  const task = object(root.tasks[0], "task");
  if (task.status_code !== 20000) invalid("task status");
  if (!Array.isArray(task.result)) invalid("result: expected array");
  return task.result;
}
function singleResult(envelope: unknown): ObjectValue {
  const rows = results(envelope);
  if (rows.length !== 1) invalid("result: expected exactly one object");
  return object(rows[0], "result[0]");
}
function itemsOf(result: ObjectValue): unknown[] {
  const items = result.items;
  if (items === null && result.items_count === 0) return [];
  if (!Array.isArray(items)) invalid("items: expected explicit array or certified null");
  if (own(result, "items_count") && integer(result.items_count, "items_count") !== items.length)
    invalid("items_count: does not match items");
  return items;
}

/** Check the calendar and time lexically; never round or timezone-convert source text. */
function timestamp(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  const source = text(value, field);
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?: ?(Z|[+-]\d{2}:\d{2}))?)?$/.exec(source);
  if (!m) invalid(`${field}: expected date or timestamp`);
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1])
    invalid(`${field}: invalid calendar date`);
  if (m[4] !== undefined && (Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6]) > 59))
    invalid(`${field}: invalid clock time`);
  if (m[7] && m[7] !== "Z" && (Number(m[7].slice(1, 3)) > 23 || Number(m[7].slice(4)) > 59))
    invalid(`${field}: invalid timezone`);
  return source;
}

/** Bind exact raw tokens to the supplied envelope, not to another response's row indexes. */
function sameJson(a: unknown, b: unknown, depth = 0): boolean {
  if (depth > 100) invalid("response nesting limit");
  if (a === b) return true;
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i], depth + 1));
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object" && !Array.isArray(b)) {
    const aa = object(a, "raw body"), bb = object(b, "envelope");
    const keys = Object.keys(aa);
    return keys.length === Object.keys(bb).length && keys.every((k) => own(bb, k) && sameJson(aa[k], bb[k], depth + 1));
  }
  return false;
}

type BidField = "low_top_of_page_bid" | "high_top_of_page_bid" | "cpc";
type BidTokens = Map<number, Partial<Record<BidField, string>>>;
/** JSON.parse validates grammar. A structural path (string keys, numeric indexes)
 * retains money lexemes, rejects duplicate members, and cannot alias slash keys. */
function bidTokens(rawBody: Uint8Array, envelope: unknown): BidTokens {
  const source = new TextDecoder("utf-8", { fatal: true }).decode(rawBody);
  const parsed: unknown = JSON.parse(source);
  if (!sameJson(parsed, envelope)) invalid("raw body/envelope mismatch");
  const bids: BidTokens = new Map();
  let pos = 0;
  const space = () => { while (pos < source.length && /[ \t\r\n]/.test(source[pos])) pos++; };
  const stringToken = () => {
    const start = pos++;
    while (pos < source.length) {
      if (source[pos] === "\\") pos += 2;
      else if (source[pos++] === '"') break;
    }
    return source.slice(start, pos);
  };
  const scan = (path: Array<string | number>): void => {
    if (path.length > 100) invalid("response nesting limit");
    space();
    const start = pos;
    if (source[pos] === "{") {
      pos++;
      space();
      if (source[pos] === "}") { pos++; return; }
      const keys = new Set<string>();
      while (pos < source.length) {
        space();
        const key: string = JSON.parse(stringToken());
        if (keys.has(key)) invalid("duplicate JSON member");
        keys.add(key);
        space();
        pos++; // colon; grammar already validated
        scan([...path, key]);
        space();
        if (source[pos++] === "}") break;
      }
      return;
    }
    if (source[pos] === "[") {
      pos++;
      space();
      if (source[pos] === "]") { pos++; return; }
      let index = 0;
      while (pos < source.length) {
        scan([...path, index++]);
        space();
        if (source[pos++] === "]") break;
      }
      return;
    }
    if (source[pos] === '"') stringToken();
    else while (pos < source.length && !/[ \t\r\n,}\]]/.test(source[pos])) pos++;
    if (
      path.length === 5 && path[0] === "tasks" && path[1] === 0 &&
      path[2] === "result" && typeof path[3] === "number" &&
      (path[4] === "low_top_of_page_bid" || path[4] === "high_top_of_page_bid" || path[4] === "cpc")
    ) {
      const fields = bids.get(path[3]) ?? {};
      fields[path[4]] = source.slice(start, pos);
      bids.set(path[3], fields);
    }
  };
  scan([]);
  return bids;
}
function bid(row: ObjectValue, field: BidField, tokens: Partial<Record<BidField, string>>): string | null {
  if (row[field] === undefined || row[field] === null) return null;
  const token = tokens[field];
  if (typeof row[field] !== "number" || token === undefined || !/^-?\d/.test(token))
    invalid(`${field}: expected raw numeric token`);
  // Never stringify the parsed Number: its fractional precision is already lost.
  return decimalUsd(token);
}

export function parseKeywordVolumes(
  envelope: unknown, rawBody: Uint8Array, requested: string[],
): KeywordVolumeFacts[] {
  const rows = results(envelope);
  const tokens = bidTokens(rawBody, envelope);
  if (!Array.isArray(requested)) invalid("requested keywords");
  const allowed = new Set(requested.map(keyword));
  const seen = new Set<string>();
  return rows.map((value, i) => {
    const row = object(value, `result[${i}]`);
    const name = keyword(row.keyword);
    if (!allowed.has(name)) invalid("unexpected keyword");
    if (seen.has(name)) invalid("duplicate keyword");
    seen.add(name);
    const competition = optionalInteger(row.competition_index, "competition_index", 100);
    let monthly: KeywordVolumeFacts["monthly"] = null;
    if (row.monthly_searches !== undefined && row.monthly_searches !== null) {
      if (!Array.isArray(row.monthly_searches)) invalid("monthly_searches: expected array");
      monthly = row.monthly_searches.map((value) => {
        const month = object(value, "monthly_searches item");
        const year = integer(month.year, "year", 9999);
        const number = integer(month.month, "month", 12);
        if (year === 0 || number === 0) invalid("monthly_searches calendar");
        return { year, month: number, volume: optionalInteger(month.search_volume, "monthly search_volume") };
      });
    }
    return {
      keyword: name,
      searchVolume: optionalInteger(row.search_volume, "search_volume"),
      competitionLabel: row.competition === undefined || row.competition === null
        ? null : text(row.competition, "competition"),
      competitionIndex: competition === null ? null : competition / 100,
      competitionIndexRaw: competition,
      lowBidUsd: bid(row, "low_top_of_page_bid", tokens.get(i) ?? {}),
      highBidUsd: bid(row, "high_top_of_page_bid", tokens.get(i) ?? {}),
      cpcUsd: bid(row, "cpc", tokens.get(i) ?? {}),
      monthly,
    };
  });
}

function echoedTarget(envelope:unknown,row:ObjectValue,target:string):void {
  const root=object(envelope,'envelope');
  const task=object((root.tasks as unknown[])[0],'task');
  const data=task.data==null?null:object(task.data,'task data');
  for(const source of [row,data])if(source?.target!=null&&domain(source.target)!==domain(target))invalid('provider echoed conflicting queried target');
}
export function parseBacklinkSummary(envelope: unknown, target: string): BacklinkSummaryFacts {
  const row = singleResult(envelope);
  echoedTarget(envelope,row,target);
  return {
    target: domain(target),
    rank: optionalInteger(row.rank, "rank", 1000),
    backlinks: integer(row.backlinks, "backlinks"),
    referringDomains: integer(row.referring_domains, "referring_domains"),
    referringMainDomains: optionalInteger(row.referring_main_domains, "referring_main_domains"),
    brokenBacklinks: optionalInteger(row.broken_backlinks, "broken_backlinks"),
    spamScore: optionalInteger(row.backlinks_spam_score, "backlinks_spam_score", 100),
  };
}

export function parseReferringDomains(envelope: unknown, target: string): ReferringDomainFacts[] {
  const result=singleResult(envelope);
  echoedTarget(envelope,result,target);
  const rows = itemsOf(result);
  const canonicalTarget = domain(target);
  const seen = new Set<string>();
  return rows.map((value) => {
    const row = object(value, "referring domain item");
    const name = domain(row.domain);
    if (seen.has(name)) invalid("duplicate referring domain");
    seen.add(name);
    const proper = optionalInteger(row.dofollow_backlinks, "dofollow_backlinks");
    const fallback = optionalInteger(row.dofollow, "dofollow");
    if (proper !== null && fallback !== null && proper !== fallback)
      invalid("conflicting dofollow counts");
    return {
      domain: name,
      target: canonicalTarget,
      rank: optionalInteger(row.rank, "rank", 1000),
      backlinks: optionalInteger(row.backlinks, "backlinks"),
      dofollowBacklinks: own(row, "dofollow_backlinks") ? proper : fallback,
      firstSeen: timestamp(row.first_seen, "first_seen"),
      lastSeen: timestamp(row.last_seen, "last_seen"),
      spamScore: optionalInteger(row.backlinks_spam_score, "backlinks_spam_score", 100),
    };
  });
}

export function parseDomainIntersection(envelope: unknown,scope:{targets?:Record<string,string>;excludeTargets?:string[];limit?:number}={}): { total: number | null; items: IntersectionFacts[] } {
  const result = singleResult(envelope);
  const rows = itemsOf(result);
  const task=object((object(envelope,'envelope').tasks as unknown[])[0],'task');
  const data=task.data==null?null:object(task.data,'task data');
  if(scope.limit!=null&&rows.length>scope.limit)invalid('returned items exceed requested limit');
  if(data?.limit!=null&&scope.limit!=null&&data.limit!==scope.limit)invalid('provider echoed conflicting request limit');
  if(data?.targets!=null&&scope.targets){
    const echoed=object(data.targets,'echoed target map');
    if(Object.keys(echoed).length!==Object.keys(scope.targets).length||Object.entries(echoed).some(([key,value])=>!Object.hasOwn(scope.targets!,key)||domain(value)!==domain(scope.targets![key])))invalid('provider echoed conflicting target map');
  }
  if(data?.exclude_targets!=null&&scope.excludeTargets){
    if(!Array.isArray(data.exclude_targets)||JSON.stringify(data.exclude_targets.map(domain).sort())!==JSON.stringify(scope.excludeTargets.map(domain).sort()))invalid('provider echoed conflicting exclusions');
  }
  const total = optionalInteger(result.total_count, "total_count");
  if (total !== null && total < rows.length) invalid("total_count: less than returned items");
  const seen = new Set<string>();
  const items = rows.map((value): IntersectionFacts => {
    const row = object(value, "intersection item");
    const perTarget = object(row.domain_intersection, "domain_intersection");
    const keys = Object.keys(perTarget);
    if (!keys.length) invalid("empty domain_intersection");
    let name: string | null = null;
    let sum = 0, complete = true;
    let rank: number | null = null, spamScore: number | null = null;
    for (const key of keys) {
      text(key, "domain_intersection key");
      if(scope.targets&&!Object.hasOwn(scope.targets,key))invalid('unrequested intersection target key');
      const entry = object(perTarget[key], "domain_intersection entry");
      const referring = domain(entry.target);
      if (name !== null && referring !== name) invalid("inconsistent per-target referring domains");
      name = referring;
      const count = optionalInteger(entry.backlinks, "backlinks");
      if (count === null) complete = false;
      else sum = integer(sum + count, "summed backlinks");
      const r = optionalInteger(entry.rank, "rank", 1000);
      const s = optionalInteger(entry.backlinks_spam_score, "backlinks_spam_score", 100);
      if (r !== null) rank = rank === null ? r : Math.min(rank, r);
      if (s !== null) spamScore = spamScore === null ? s : Math.min(spamScore, s);
    }
    if (name === null) invalid("missing referring domain");
    if (seen.has(name)) invalid("duplicate intersection domain");
    seen.add(name);
    return { domain: name, rank, competitorsLinked: keys.length, backlinks: complete ? sum : null, spamScore };
  });
  return { total, items };
}
