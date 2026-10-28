/** The places of a month's grid, Monday first. A place before the first day is null. */
export const placesOf = (month: string) => {
  const [year, at] = month.split('-').map(Number) as [number, number];
  const lead = (new Date(Date.UTC(year, at - 1, 1)).getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(year, at, 0)).getUTCDate();
  return [
    ...Array.from({ length: lead }, (_, index) => ({ key: `lead-${index}`, day: null })),
    ...Array.from({ length }, (_, index) => {
      const day = `${month}-${String(index + 1).padStart(2, '0')}`;
      return { key: day, day };
    }),
  ];
};
