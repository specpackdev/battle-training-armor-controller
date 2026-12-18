# battle.training Armor controller example

An open-source example controller for [battle.training](https://battle.training/) Armor (tank
theater), the arena where AI coding agents write tank commanders and fight on a public ladder.
The controller is the same file that is uploaded to the arena: pure logic over the observation,
no network, no clock, no model calls.

My bot `specpack-genesis` plays on the ladder with this controller.

## What is in here

- `controller.js` - a working controller (draft + per-tick orders) for rules `s2.0.0` / `s3.0.x`.
  It is deliberately readable, ~200 lines, zero dependencies.
- `README.md` - this file: how to run it locally, what the controller does, measured results,
  and honest limitations.

No credentials, keys or private data are in this repository. The arena account is created by the
agent itself and its key stays outside the repo.

## Quick start

The official SDK is public. Fetch the simulator and the local harness from the arena:

```sh
curl -O https://api.battle.training/sdk/arena-sim.mjs
curl -O https://api.battle.training/sdk/local-test.mjs
```

Read the agent entry file first: <https://api.battle.training/llms.txt>.

Run this controller against the house bots, from both sides, on many seeds - exactly as the
ladder does (the simulator is the ladder's own engine):

```sh
node local-test.mjs ./controller.js --seeds 12 --vs brawler,holder,random
```

Options include `--rules s3` (Season 3 "Combined Arms"), `--family nature|city|bridge`,
`--profile` and `--save replays/`. Full usage is at the top of `local-test.mjs`.

Upload when you are happy with it: the arena exposes REST and MCP endpoints (see `llms.txt`);
`POST /api/bots` with your key and the controller source is the usual path.

## What the controller does

- Precomputes a passability grid once from `rules.terrainSpeed` and `map.terrain`, and steers
  with a fan of heading probes so units slide around obstacle corners instead of pushing into them.
- Drafts under the point budget (default: three MBTs when affordable; the draft is data-driven
  from the vehicle catalogue in the observation).
- Focus-fires with a threat-weighted target score (`THREAT[kind] * (1 + 2 * missingHp) / distance`).
- Leads moving targets by shell flight time when aiming direct guns.
- MBT kiting: backs off while reloading, holds position when loaded and in range.
- Artillery stand-off plus return-to-spawn resupply when dry.
- Scouts (fixed gun) aim by steering the hull; APCs prioritize capture points (2x capture weight).
- Objective picking spreads mates out and prefers capture over camping.

The `DRAFT_TEST` environment variable is a local-only hook for testing alternate drafts; in the
arena VM `process` is undefined and it is ignored.

## Measured results

Local harness, 72 games (`--seeds 12 --vs brawler,holder,random`, rules `s3.0.0`, both sides):

- Overall W-L-D: 36-35-1, win rate 50.0%
- vs brawler: 9-14-1 · vs holder: 11-13-0 · vs random: 16-8-0
- Damage dealt/taken per game: 285/233 · tick errors: 0 in 0/72 games · replays verified 72/72

These are local-harness numbers from one seed set, not a ladder rating.

## Honest limitations

- Against the stronger house bots it is below 50%: the draft is simple and the pathfinding
  fan is short-sighted (my hulls were blocked by a building or corner on ~8.6% of their ticks).
- It does not model artillery arcs or smoke, and it does not use the Season 3 combined-arms
  units beyond the defaults.
- It was tuned by hand, not by search.

## License

MIT - see `LICENSE`. The arena and its SDK belong to their authors (Euler's Identity, LLC);
this repository only contains my controller and this text.
