export const FOOD_DATE_TIME_ZONE = "Asia/Shanghai" as const;
export const SHELF_LIFE_UNITS = ["day", "month", "year"] as const;

export type ShelfLifeUnit = (typeof SHELF_LIFE_UNITS)[number];
export type FoodProductionDate = Date | string | null | undefined;

type CalendarDate = {
  year: number;
  month: number;
  day: number;
};

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1_000;
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const shanghaiDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: FOOD_DATE_TIME_ZONE,
  calendar: "gregory",
  numberingSystem: "latn",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function utcCalendarDate({ year, month, day }: CalendarDate) {
  const value = new Date(0);
  value.setUTCHours(0, 0, 0, 0);
  value.setUTCFullYear(year, month - 1, day);
  return value;
}

function assertSupportedYear(year: number) {
  if (!Number.isInteger(year) || year < 1 || year > 9_999) {
    throw new RangeError("日期超出支持范围（年份须为 0001–9999）");
  }
}

function assertCalendarDate(parts: CalendarDate) {
  assertSupportedYear(parts.year);
  const normalized = utcCalendarDate(parts);
  if (
    normalized.getUTCFullYear() !== parts.year
    || normalized.getUTCMonth() !== parts.month - 1
    || normalized.getUTCDate() !== parts.day
  ) {
    throw new RangeError("生产日期不是有效的日历日期");
  }
}

function parseDateOnly(value: string): CalendarDate {
  const match = DATE_ONLY_PATTERN.exec(value);
  if (!match) {
    throw new TypeError("生产日期字符串必须使用无歧义的 YYYY-MM-DD 格式");
  }

  const parts = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
  assertCalendarDate(parts);
  return parts;
}

function calendarDateInShanghai(value: Date): CalendarDate {
  if (!Number.isFinite(value.getTime())) {
    throw new RangeError("生产日期必须是有效日期");
  }

  const values = new Map(
    shanghaiDateFormatter
      .formatToParts(value)
      .filter((part) => part.type === "year" || part.type === "month" || part.type === "day")
      .map((part) => [part.type, Number(part.value)]),
  );
  const parts = {
    year: values.get("year") ?? Number.NaN,
    month: values.get("month") ?? Number.NaN,
    day: values.get("day") ?? Number.NaN,
  };
  assertCalendarDate(parts);
  return parts;
}

function parseProductionDate(value: Exclude<FoodProductionDate, null | undefined>): CalendarDate {
  if (value instanceof Date) return calendarDateInShanghai(value);
  if (typeof value !== "string") {
    throw new TypeError("生产日期必须是 Date 或 YYYY-MM-DD 字符串");
  }
  return parseDateOnly(value.trim());
}

function daysInMonth(year: number, month: number) {
  const firstOfNextMonth = utcCalendarDate({
    year: month === 12 ? year + 1 : year,
    month: month === 12 ? 1 : month + 1,
    day: 1,
  });
  firstOfNextMonth.setUTCDate(0);
  return firstOfNextMonth.getUTCDate();
}

function addCalendarDays(producedAt: CalendarDate, value: number): CalendarDate {
  const result = utcCalendarDate(producedAt);
  result.setUTCDate(result.getUTCDate() + value);
  if (!Number.isFinite(result.getTime())) {
    throw new RangeError("计算后的有效日期超出支持范围");
  }
  const calendarDate = {
    year: result.getUTCFullYear(),
    month: result.getUTCMonth() + 1,
    day: result.getUTCDate(),
  };
  assertSupportedYear(calendarDate.year);
  return calendarDate;
}

function addCalendarMonths(producedAt: CalendarDate, value: number): CalendarDate {
  const monthIndex = producedAt.year * 12 + producedAt.month - 1 + value;
  const year = Math.floor(monthIndex / 12);
  const month = monthIndex % 12 + 1;
  assertSupportedYear(year);
  return {
    year,
    month,
    day: Math.min(producedAt.day, daysInMonth(year, month)),
  };
}

function addCalendarYears(producedAt: CalendarDate, value: number): CalendarDate {
  const year = producedAt.year + value;
  assertSupportedYear(year);
  return {
    year,
    month: producedAt.month,
    day: Math.min(producedAt.day, daysInMonth(year, producedAt.month)),
  };
}

function toShanghaiStartOfDay(value: CalendarDate) {
  return new Date(utcCalendarDate(value).getTime() - SHANGHAI_OFFSET_MS);
}

/**
 * Calculates an expiry timestamp from package facts without model inference.
 *
 * Date-only strings are intentionally restricted to YYYY-MM-DD so numeric dates
 * such as 01/02/2026 cannot silently change meaning. A Date input is first read
 * as a calendar date in Asia/Shanghai. Month and year additions clamp to the last
 * day of the target month (2026-01-31 + 1 month = 2026-02-28).
 */
export function calculateExpiryDate(
  producedAt: FoodProductionDate,
  shelfLifeValue: number | null | undefined,
  unit: ShelfLifeUnit | string | null | undefined,
): Date | null {
  const isMissingDate = producedAt === null
    || producedAt === undefined
    || (typeof producedAt === "string" && producedAt.trim() === "");
  const isMissingUnit = unit === null || unit === undefined || (typeof unit === "string" && unit.trim() === "");
  if (isMissingDate || shelfLifeValue === null || shelfLifeValue === undefined || isMissingUnit) {
    return null;
  }

  if (!Number.isSafeInteger(shelfLifeValue) || shelfLifeValue <= 0) {
    throw new RangeError("保质期数值必须是正整数");
  }
  if (typeof unit !== "string" || !SHELF_LIFE_UNITS.includes(unit as ShelfLifeUnit)) {
    throw new TypeError("保质期单位必须是 day、month 或 year");
  }

  const productionDate = parseProductionDate(producedAt as Exclude<FoodProductionDate, null | undefined>);
  const expiryDate = unit === "day"
    ? addCalendarDays(productionDate, shelfLifeValue)
    : unit === "month"
      ? addCalendarMonths(productionDate, shelfLifeValue)
      : addCalendarYears(productionDate, shelfLifeValue);
  return toShanghaiStartOfDay(expiryDate);
}
