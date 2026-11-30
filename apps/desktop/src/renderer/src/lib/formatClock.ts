import {
  formatGroupRoomDateInTimeZone,
  groupRoomIntlLocale,
} from "../../../shared/group-room-locale";
import { readUiLocale } from "./uiLocale";

/**
 * Cursor-style message clock: time for today, weekday + time within the last
 * week, short date + time beyond that ("5:17 PM" / "Monday 5:17 PM" /
 * "Jun 3 5:17 PM"). `now` is injectable for tests. `locale` is a BCP-47 tag
 * for `Intl` (the group room passes `groupRoomIntlLocale(...)`) and makes the
 * whole clock that locale. Omitted: the app language (`<html lang>`). Neither
 * (tests, pre-boot): en-US weekday / month names, with
 * the system's hour cycle ("21:47" / "Friday 21:47" / "Oct 2 21:47" on a 24h
 * system, "9:47 PM" on a 12h one).
 */

/** Portable clock body: the host supplies local midnight and, optionally, a time zone/hour cycle. */
export function formatClockCore(
  ms: number | undefined,
  startOfTodayMs: number,
  locale: string | undefined,
  timeZone?: string,
  systemHourCycleOverride?: Intl.DateTimeFormatOptions["hourCycle"],
): string {
  if (!ms || !Number.isFinite(ms)) return "";
  const date = new Date(ms);
  const time = formatGroupRoomDateInTimeZone(
    date,
    { hour: "numeric", minute: "2-digit" },
    timeZone,
    locale,
    systemHourCycleOverride,
  );
  if (ms >= startOfTodayMs) {
    return time;
  }
  if (ms >= startOfTodayMs - 6 * 24 * 60 * 60 * 1000) {
    return `${formatGroupRoomDateInTimeZone(date, { weekday: "long" }, timeZone, locale)} ${time}`;
  }
  return `${formatGroupRoomDateInTimeZone(date, { month: "short", day: "numeric" }, timeZone, locale)} ${time}`;
}

export function formatClock(ms?: number, now: Date = new Date(), locale?: string): string {
  if (!ms || !Number.isFinite(ms)) return "";
  locale ??= groupRoomIntlLocale(readUiLocale());
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return formatClockCore(ms, startOfToday, locale);
}
