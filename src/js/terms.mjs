// Plain-language meanings for the fault terms in the dataset.

/** short: a few words for labels. long: a sentence or two for anyone. */
export const MOVEMENTS = {
  Normal: {
    short: 'pulling apart',
    long: 'Ground stretches. The upper block slides down.',
  },
  Reverse: {
    short: 'pushing together',
    long: 'Ground squeezes. The upper block pushes up.',
  },
  Dextral: {
    short: 'sliding sideways, to the right',
    long: 'Sides slide past each other. The far side moves right.',
  },
  Sinistral: {
    short: 'sliding sideways, to the left',
    long: 'Sides slide past each other. The far side moves left.',
  },
  'Strike-Slip': { short: 'sliding sideways', long: 'Sides slide past each other.' },
  Subduction_Thrust: {
    short: 'one plate diving under another',
    long: 'One plate sinks under another. Can cause the largest quakes.',
  },
  'Blind Thrust': { short: 'hidden push-up fault', long: 'A squeeze fault hidden underground.' },
  Dextral_Transform: {
    short: 'plates sliding past, to the right',
    long: 'Two plates slide past. The far side moves right.',
  },
  Sinistral_Transform: {
    short: 'plates sliding past, to the left',
    long: 'Two plates slide past. The far side moves left.',
  },
  Spreading_Ridge: { short: 'plates moving apart', long: 'Plates pull apart.' },
  Anticline: { short: 'upward fold', long: 'Rock folded into an arch.' },
  Syncline: { short: 'downward fold', long: 'Rock folded into a trough.' },
  Oblique: { short: 'sliding at a slant', long: 'Sides move at a slant.' },
};

export const TERMS = {
  Movement: 'How the two sides move.',
  Dip: 'Slope angle. 90° is vertical.',
  'Dips toward': 'Direction the fault slopes down.',
  Rake: 'Slip direction: 0° or 180° sideways, 90° up, −90° down.',
  'Top of quake zone': 'Shallowest quake depth.',
  'Bottom of quake zone': 'Deepest quake depth.',
  'Net slip rate': 'Long-term speed of movement.',
  'Strike-slip rate': 'Sideways speed.',
  'Shortening rate': 'Squeezing speed.',
  'Vertical rate': 'Up or down speed.',
  'Downthrown side': 'The lower side.',
};

/** Hover text for the movement symbols in the 2D view. */
export const SYMBOLS = {
  toward: { title: '⊙ Toward you', text: 'This side slides toward you.' },
  away: { title: '⊗ Away from you', text: 'This side slides away from you.' },
  right: 'Right-lateral (Dextral).',
  left: 'Left-lateral (Sinistral).',
  upperUp: { title: 'Moves up', text: 'Reverse fault.' },
  upperDown: { title: 'Moves down', text: 'Normal fault.' },
  lowerDown: { title: 'Moves down', text: 'Reverse fault.' },
  lowerUp: { title: 'Moves up', text: 'Normal fault.' },
  note: 'Long-term movement, not one quake.',
};

/** Meanings that apply to a slip type, including combinations such as "Dextral-Normal". */
export function movementMeanings(slipType) {
  if (!slipType) return [];
  const names = MOVEMENTS[slipType] ? [slipType] : slipType.replace('Strike-Slip', 'Strike_Slip').split('-').map((n) => n.replace('Strike_Slip', 'Strike-Slip'));
  return names.filter((n) => MOVEMENTS[n]).map((name) => ({ term: name.replaceAll('_', ' '), ...MOVEMENTS[name] }));
}

/** A few plain words for a slip type, or null when unknown. */
export function plainMovement(slipType) {
  const found = movementMeanings(slipType);
  return found.length ? found.map((m) => m.short).join(' and ') : null;
}
