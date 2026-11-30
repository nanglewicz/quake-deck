// Wording for the simple Underground View: whole sentences, in the user's distance unit.
import { KM_PER_MILE } from './core.mjs';
import { distanceText } from './plain.mjs';

/** Kilometers in one of the user's units. */
export const kmPer = (unit) => (unit === 'mi' ? KM_PER_MILE : 1);

/** A yearly speed in mm, in inches for miles users and centimeters otherwise. */
export function speedText(mm, unit) {
  if (unit === 'mi') {
    const inches = mm / 25.4;
    if (inches < 0.1) return 'less than a tenth of an inch a year';
    const value = +inches.toFixed(1);
    return `about ${value} ${value === 1 ? 'inch' : 'inches'} a year`;
  }
  if (mm < 1) return 'less than 1 mm a year';
  return mm < 10 ? `about ${Math.round(mm)} mm a year` : `about ${Math.round(mm / 10)} cm a year`;
}

/** The sentence above the picture. close is null when the fault's shape underground is unknown. */
export function summaryText(shown, close) {
  if (!shown) return 'No earthquakes in this picture for the time you chose.';
  const count = `${shown.toLocaleString('en-US')} earthquake${shown === 1 ? '' : 's'} in this picture.`;
  if (close === null) return count;
  if (shown === 1) return `${count} It was ${close ? '' : 'not '}close to the fault.`;
  if (!close) return `${count} None were close to the fault.`;
  return `${count} ${close === shown ? 'All' : close.toLocaleString('en-US')} ${close === 1 ? 'was' : 'were'} close to the fault.`;
}

/** What is worth knowing about a fault, leaving out whatever is not recorded. */
export function faultFacts({ meanings, speed, bottom, plates, length = null }, unit) {
  const facts = [];
  if (meanings.length) facts.push(...meanings);
  else facts.push('How its two sides move is not recorded.');
  if (length !== null) facts.push(`Its mapped line is about ${distanceText(length, unit)} long.`);
  if (speed !== null) facts.push(`Over the long term it moves ${speedText(speed, unit)}.`);
  if (bottom !== null) facts.push(`Its earthquakes are expected down to about ${distanceText(bottom, unit)} underground.`);
  if (plates) facts.push(`It lies where the ${plates[0]} Plate meets the ${plates[1]} Plate.`);
  return facts;
}
