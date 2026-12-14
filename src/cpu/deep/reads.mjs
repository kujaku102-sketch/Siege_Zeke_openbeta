// FROZEN COPY for the deep CPU (SZbattlefield cpus/deep.mjs with deep?k=2&top=3&own=2&opp=1): the weights and the reads of cpus/lookahead.mjs (weightsOf, simReadsOf, FULL_READS_WEIGHTS) at commit 2de4f5a,
// without the persona and the w_* options of the spec (this CPU has none). Do not edit and do not follow changes elsewhere: this CPU must play the same for ever.
//
// reads=full: the CPU reads a Sp, a card effect, a card executed from the registry, mounting and the other redeploys as moves, and the sim answers the windows a move opens before it hands the
// state out, the way the game's own CPU answers them (budget 0). What the CPU's evaluation adds to the default weights when it reads the effects of cards:
// a card a delayed effect will destroy is worth nothing, a [負荷] on a card counts, and the terms for what the control decks win with (狂気カウンター, [負荷] on the user, the trash) have a value.
import { DEFAULT_WEIGHTS } from './eval.mjs';

const FULL_READS_WEIGHTS = { doomedKeep: 0, loadAware: 1, madnessCards: 1, madness: 40, userLoad: 1, trash: 0.3 };

export const weights = Object.freeze({ ...DEFAULT_WEIGHTS, ...FULL_READS_WEIGHTS });
// what the sim reads for this CPU: handed to the trusted lookahead host, which opens the decision with it (nothing here depends on it)
export const simReads = Object.freeze({ mode: 'full', weights, budget: 0 });
