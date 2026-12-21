const malaysiaDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kuala_Lumpur',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

const campDates=['2026-12-23','2026-12-24','2026-12-25','2026-12-26'];

export function malaysiaDateValue(date = new Date()) {
  const { year, month, day } = Object.fromEntries(
    malaysiaDate.formatToParts(date).map(({ type, value }) => [type, Number(value)]),
  );
  return String(year).padStart(4,'0')+'-'+String(month).padStart(2,'0')+'-'+String(day).padStart(2,'0');
}

export const dateForCampDay = day => campDates[day-1]??null;
export const campDayFromDate = value => campDates.indexOf(value)+1||null;
export const campDayFor = (date = new Date()) => campDayFromDate(malaysiaDateValue(date));
