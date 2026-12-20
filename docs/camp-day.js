const malaysiaDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kuala_Lumpur',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

export function campDayFor(date = new Date()) {
  const { year, month, day } = Object.fromEntries(
    malaysiaDate.formatToParts(date).map(({ type, value }) => [type, Number(value)]),
  );
  if (year === 2026 && month === 12 && day >= 23 && day <= 26) {
    return day - 22;
  }
  return null;
}
