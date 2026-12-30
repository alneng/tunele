import { DateTime } from "luxon";

const inZone = (timeZone: string) => DateTime.local().setZone(timeZone);

export function isValidTimeZone(timeZone: string): boolean {
  return inZone(timeZone).isValid;
}

/** Today's date in a valid `timeZone`, as "yyyy-MM-dd". */
export function localDateIn(timeZone: string): string {
  return inZone(timeZone).toFormat("yyyy-MM-dd");
}
