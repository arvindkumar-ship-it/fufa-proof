// Weather for the night: hourly temperature and wind, 7 PM to 1 AM.
// In the cloud a Lambda fills this from the Open-Meteo forecast for the venue.
// Offline we use a fixture of typical December-night values for Bareilly
// (labelled as a fixture, not a forecast).

import type { HourWeather, Weather } from './types';

export const BAREILLY = { city: 'Bareilly', lat: 28.37, lon: 79.43 };

export function fixtureWeather(date = '2026-12-19'): Weather {
  const temps = [13.6, 12.4, 11.3, 10.2, 9.3, 8.6, 8.1];
  const winds = [6, 7, 9, 10, 10, 9, 8];
  const dirs = [300, 305, 310, 315, 315, 320, 320];
  const hours: HourWeather[] = temps.map((t, i) => ({
    hour: 19 + i,
    tempC: t,
    windKmh: winds[i],
    windFromDeg: dirs[i],
  }));
  return { city: BAREILLY.city, date, source: 'fixture', hours };
}

/** Build a Weather from an Open-Meteo hourly response (the same shape the Lambda returns). */
export function fromOpenMeteo(
  city: string,
  date: string,
  hourly: { time: string[]; temperature_2m: number[]; wind_speed_10m: number[]; wind_direction_10m: number[] },
): Weather {
  const hours: HourWeather[] = [];
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const nextDay = next.toISOString().slice(0, 10);
  for (let i = 0; i < hourly.time.length; i++) {
    const t = hourly.time[i];
    const day = t.slice(0, 10);
    const h = Number(t.slice(11, 13));
    let hour: number | null = null;
    if (day === date && h >= 19) hour = h;
    else if (day === nextDay && h <= 1) hour = 24 + h;
    if (hour === null) continue;
    hours.push({
      hour,
      tempC: hourly.temperature_2m[i],
      windKmh: hourly.wind_speed_10m[i],
      windFromDeg: hourly.wind_direction_10m[i],
    });
  }
  hours.sort((a, b) => a.hour - b.hour);
  if (hours.length < 7) return fixtureWeather(date);
  return { city, date, source: 'open-meteo', hours: hours.slice(0, 7) };
}

/** Interpolated weather at `minutes` after 7 PM. */
export function weatherAt(w: Weather, minutes: number): HourWeather {
  const h = 19 + minutes / 60;
  const hs = w.hours;
  if (h <= hs[0].hour) return hs[0];
  for (let i = 0; i + 1 < hs.length; i++) {
    const a = hs[i];
    const b = hs[i + 1];
    if (h >= a.hour && h <= b.hour) {
      const f = (h - a.hour) / (b.hour - a.hour);
      // Interpolate direction on the circle.
      let d = b.windFromDeg - a.windFromDeg;
      if (d > 180) d -= 360;
      if (d < -180) d += 360;
      return {
        hour: h,
        tempC: a.tempC + f * (b.tempC - a.tempC),
        windKmh: a.windKmh + f * (b.windKmh - a.windKmh),
        windFromDeg: (a.windFromDeg + f * d + 360) % 360,
      };
    }
  }
  return hs[hs.length - 1];
}

/**
 * Wind chill (the 2001 JAG/TI formula used by Environment Canada and the US NWS).
 * Defined for T <= 10 C and V >= 4.8 km/h; outside that range we return T.
 */
export function windChill(tempC: number, windKmh: number): number {
  if (tempC > 10 || windKmh < 4.8) return tempC;
  const v = Math.pow(windKmh, 0.16);
  return 13.12 + 0.6215 * tempC - 11.37 * v + 0.3965 * tempC * v;
}
