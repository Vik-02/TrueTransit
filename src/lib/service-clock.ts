const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const clockFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** Seconds after local midnight and weekday (0 = Sunday) in Charlottesville for an epoch time. */
export function serviceClock(epochMs: number): { secondsOfDay: number; dayOfWeek: number } {
  const parts = Object.fromEntries(clockFormat.formatToParts(new Date(epochMs)).map((p) => [p.type, p.value]));
  const ms = epochMs % 1000;
  return {
    secondsOfDay: Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second) + (ms > 0 ? ms / 1000 : 0),
    dayOfWeek: WEEKDAYS.indexOf(parts.weekday),
  };
}
