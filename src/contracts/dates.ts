/**
 * Whether value is a real YYYY-MM-DD date. The API and the browser share this
 * check so they accept the same dates. Every year is read literally, which
 * `Date.UTC` does not do: it reads years 0 to 99 as 1900 to 1999.
 */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}
