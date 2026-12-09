// story.js: the career ladder, from neighbourhood parks up to the pro tour (all players here are made up)
(() => {
const PK = window.PK;
PK.TIERS = [
  { name: 'Neighborhood Parks', blurb: 'Open courts, mismatched paddles, friendly trash talk.' },
  { name: 'Club Ladders', blurb: 'Regular members who actually know the two-bounce rule.' },
  { name: 'DUPR Open Play', blurb: 'Rated play: every opponent has a number next to their name.' },
  { name: 'Pickleball Events', blurb: 'Brackets, banners and a crowd by the fence.' },
  { name: 'The Pro Tour', blurb: 'Full-time players. No free points.' },
];
// d = difficulty from 0 (park regular) to 1 (tour champion); it sets how fast, accurate and clever the bots are
const prof = d => ({
  skill: 0.62 + 0.5 * d,            // foot speed and shot quality
  err: 0.24 - 0.228 * d,            // unforced-error rate
  react: 0.5 - 0.47 * d,            // seconds before they start moving to your shot
  smash: 0.35 + 0.62 * d,           // finishes high balls
  lob: 0.03 + 0.2 * d,              // lobs a player at the kitchen
  drop: 0.12 + 0.4 * d,             // soft game: drops and dinks
  spread: 1.4 + 1.65 * d,           // how close to the lines they dare to aim
});
const L = (tier, name, rating, dbl, names, partner, d) => ({ tier, name, rating, dbl, names, partner, d, opp: prof(d), par: prof(d * 0.82) });
PK.LEVELS = [
  L(0, 'Saturday Morning Park', 2.5, false, ['Uncle Dan'], 'Park Pal', 0.0),
  L(0, 'Rec Center Round Robin', 2.8, true, ['Grandma Pat', 'Coach Lou'], 'Jamie', 0.07),
  L(0, 'Park Champion', 3.0, false, ['Big Mike'], 'Park Pal', 0.14),
  L(1, 'Club Ladder: Rung 5', 3.3, false, ['Priya'], 'Club Mate', 0.21),
  L(1, 'Club Doubles Night', 3.6, true, ['Hank Hendry', 'Hazel Hendry'], 'Sam', 0.28),
  L(1, 'Club Final', 3.9, false, ['Coach Dre'], 'Club Mate', 0.35),
  L(2, 'DUPR Open Play 4.0', 4.2, false, ['Marcus Bell'], 'Rating Rival', 0.43),
  L(2, 'DUPR Mixer', 4.5, true, ['Elena Cruz', 'Tomas Reyes'], 'Noor', 0.51),
  L(2, 'DUPR 5.0 Challenge', 5.0, false, ['Shadow'], 'Rating Rival', 0.59),
  L(3, 'Regional Open: Round of 16', 5.2, true, ['The Okafor Duo', 'Ife Okafor'], 'Wren', 0.67),
  L(3, 'State Championship: Semifinal', 5.5, false, ['Lena Voss'], 'Bracket Buddy', 0.75),
  L(3, 'National Series Final', 5.8, true, ['Dax Mercer', 'Kit Mercer'], 'Quinn', 0.83),
  L(4, 'Pro Qualifier', 6.2, false, ['Jay Ortega'], 'Tour Hopeful', 0.89),
  L(4, 'Pro Tour Quarterfinal', 6.6, true, ['Mateo Vega', 'Luca Vega'], 'Rio', 0.95),
  L(4, 'Championship Final', 7.0, false, ['Ace Navarro'], 'Tour Hopeful', 1.0),
];
const TIPS = [
  'Look where you want the ball to land, then tap left click to dink. Let the serve bounce first.',
  'Hold left click and let go for a drive. The longer you hold, the harder it goes.',
  'Right click is an instant full-power hit. Use it when the ball is high or you are short on time.',
  'Stay behind the kitchen line while the ball is low. Volleys inside it are faults.',
  'Look up at the sky and hit to lob over a player crowding the net.',
  'Mix it up: dinks pull them forward, drives get past them.',
  'Aim for the corners. Rated players cover the middle with ease.',
  'Doubles: your partner covers their half. Do not chase everything.',
  'Stay patient. At 5.0 the steady player beats the flashy one.',
  'Smash high balls with right click and never give the free point back.',
  'Bracket play: every unforced error counts double.',
  'Return deep, then move up and take the net.',
  'Pros wait for your mistakes. Keep your errors low.',
  'Fast hands at the kitchen? Speed-up with a right click before they do.',
  'Last match. Everything you have got.',
];
PK.LEVELS.forEach((lv, i) => { lv.tip = TIPS[i]; });
// cosmetic rewards: clear every level of a tier to unlock its paddle edge colour
PK.PADDLES = [
  { name: 'Classic Blue', color: 0x1e6fe6, tier: -1 }, { name: 'Sunset Orange', color: 0xff7a2f, tier: 0 }, { name: 'Club Green', color: 0x22b573, tier: 1 },
  { name: 'Rated Violet', color: 0x8b6cff, tier: 2 }, { name: 'Trophy Red', color: 0xe5334a, tier: 3 }, { name: 'Pro Gold', color: 0xf2c230, tier: 4 },
];
const KEY = 'kr-story';
let data = { done: {} };
try { const j = JSON.parse(localStorage.getItem(KEY) || 'null'); if (j && typeof j.done === 'object') data = j; } catch (e) { /* storage off */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* storage off */ } };
PK.Story = {
  stars: i => (data.done[i] | 0),
  open: i => i === 0 || !!data.done[i - 1],
  clear(i, st) { data.done[i] = Math.max(data.done[i] | 0, st); save(); },
  dupr() { let r = 2.0; PK.LEVELS.forEach((lv, i) => { if (data.done[i]) r = Math.max(r, lv.rating); }); return r; },
  reset() { data = { done: {} }; save(); },
  paddleOpen: i => { const t = PK.PADDLES[i].tier; return t < 0 || PK.LEVELS.every((lv, k) => lv.tier !== t || data.done[k]); },
  paddle() { let i = 0; try { i = +localStorage.getItem('kr-paddle') || 0; } catch (e) { /* storage off */ } return PK.Story.paddleOpen(i) ? i : 0; },
  setPaddle(i) { try { localStorage.setItem('kr-paddle', String(i)); } catch (e) { /* storage off */ } },
};
})();
