// Jalali (Persian solar hijri) <-> Gregorian dates, by the common arithmetic
// algorithm (exact for 1178-1633 AP, which covers anyone setting reminders).

const G_DAYS = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];

export function toJalali(gy: number, gm: number, gd: number): { y: number; m: number; d: number } {
	const gy2 = gm > 2 ? gy + 1 : gy;
	let days =
		355666 + 365 * gy + Math.floor((gy2 + 3) / 4) - Math.floor((gy2 + 99) / 100) + Math.floor((gy2 + 399) / 400) + gd + G_DAYS[gm - 1]!;
	let jy = -1595 + 33 * Math.floor(days / 12053);
	days %= 12053;
	jy += 4 * Math.floor(days / 1461);
	days %= 1461;
	if (days > 365) {
		jy += Math.floor((days - 1) / 365);
		days = (days - 1) % 365;
	}
	const jm = days < 186 ? 1 + Math.floor(days / 31) : 7 + Math.floor((days - 186) / 30);
	const jd = 1 + (days < 186 ? days % 31 : (days - 186) % 30);
	return { y: jy, m: jm, d: jd };
}

export function toGregorian(jy: number, jm: number, jd: number): { y: number; m: number; d: number } {
	jy += 1595;
	let days =
		-355668 + 365 * jy + Math.floor(jy / 33) * 8 + Math.floor(((jy % 33) + 3) / 4) + jd + (jm < 7 ? (jm - 1) * 31 : (jm - 7) * 30 + 186);
	let gy = 400 * Math.floor(days / 146097);
	days %= 146097;
	if (days > 36524) {
		gy += 100 * Math.floor(--days / 36524);
		days %= 36524;
		if (days >= 365) days++;
	}
	gy += 4 * Math.floor(days / 1461);
	days %= 1461;
	if (days > 365) {
		gy += Math.floor((days - 1) / 365);
		days = (days - 1) % 365;
	}
	let gd = days + 1;
	const leap = (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0;
	const month = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
	let gm = 0;
	for (gm = 1; gm <= 12 && gd > month[gm]!; gm++) gd -= month[gm]!;
	return { y: gy, m: gm, d: gd };
}

export function jalaliMonthDays(jy: number, jm: number): number {
	if (jm <= 6) return 31;
	if (jm <= 11) return 30;
	// Esfand has 30 days in a leap year: when 1 Farvardin of next year is 30 days after 1 Esfand.
	const a = toGregorian(jy, 12, 1);
	const b = toGregorian(jy + 1, 1, 1);
	return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86_400_000);
}

export const JALALI_MONTHS_FA = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];
