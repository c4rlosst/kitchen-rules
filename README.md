# Kitchen Rules

First-person pickleball in the browser. Play against bots, or with up to three friends online, with voice chat.

**Play:** https://c4rlosst.github.io/kitchen-rules/

## Play with friends

1. Click **Host a match**, then **Copy invite link** and send it to your friends.
2. Friends open the link and click **Join**.
3. Turn on voice chat if you want to talk (press **V** in a match to mute).
4. Tick **Play doubles** for 2 vs 2, then **Start match**. Bots fill empty spots.

The host's browser runs the match, so if the host leaves, the match ends.

## Story mode

Climb a 15-level ladder against bots, from neighborhood parks (DUPR 2.5) through club ladders, DUPR open play and pickleball events up to the pro tour (DUPR 7.0). Every level is a first-to-11 match, win by 2. The bots get faster, steadier, quicker to react and bolder with the lines as you climb, and doubles levels give you a partner bot. Clear a level to unlock the next; a bigger win earns more stars. Progress is saved in your browser. All players in story mode are fictional.

## Scoring

Traditional side-out scoring, as in the USA Pickleball rules: only the serving team scores, the score is
called as *serving score – receiving score – server number*, both doubles partners serve before a side out
(except the first serve of the game, called 0-0-2), and the first team to 11 wins by 2.

## Controls

| Action | Input |
|---|---|
| Move | W A S D |
| Run / slow steps | Shift / Ctrl |
| Look and aim | Mouse (the crosshair marks where the ball should land) |
| Dink | Tap left button |
| Drive | Hold left button, let go as the ball arrives |
| Speed-up or smash | Right button (instant power hit) |
| Lob | Look at the sky, then hit |
| Pause / menu | Esc or P |

## How it works

Plain HTML and JavaScript with [three.js](https://threejs.org/) for 3D. Online play connects browsers
directly with [PeerJS](https://peerjs.com/): the host's browser relays everyone's position, and voice
goes player to player. No server of your own is needed.
