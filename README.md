# Fufa-Proof · Shaadi Night

**A seating planner and a real-time 3D simulator for a winter wedding in North India.**
Built for WeMakeDevs × AWS Builder Center *Winter Hacks* (Dec 17–20, 2026), on the *Shaadi Seating Solver* brief:

> Seat 400 guests at a winter wedding. Give grandparents a spot away from the draught, leave space for
> wheelchairs, and keep those two uncles at separate tables.
> **The hard part:** finding a workable seating plan when everyone wants the same warm tables, then adjusting
> it when a family RSVPs at the last minute.

Fufa-Proof plans the night (who sits where, where the heaters go), then **plays the whole night out in 3D**:
7 PM to 1 AM, 400-odd guests, arrival waves, the baraat at 10:25 PM, gas cylinders running out, and the
9 PM phone call: *"Sharma ji ke 6 log aa rahe hain, 2 bujurg bhi."* You can watch the same night with and
without the plan, and run hundreds of nights to see which plan holds up.

No LLM anywhere. The engine is deterministic: the same seed gives the same night, in the browser and in Lambda.

---

## What it does

| Brief | How Fufa-Proof handles it |
|---|---|
| 400 guests | 110 families on the card list (≈450 invited, ≈408 come), 52 round tables of 8 = 416 seats, 24 spare chairs |
| Grandparents away from the draught | Real wind direction (Open-Meteo forecast) → draught exposure per spot, wind chill, kanaat side walls, heater warmth. Bujurg cold-minutes is the main metric |
| Space for wheelchairs | A wheelchair takes a chair's place **plus** the space beside it, and rolls only on carpeted aisles (not wet winter grass). A wrong table means getting stuck |
| Two uncles at separate tables | Hard rule: feuding families never within 8 m (same table included). If they end up close anyway (self-seating), a *bahas* breaks out and nearby moods drop |
| Everyone wants the same warm tables | In the simulation guests **seat themselves**: first come takes the warm table. Bujurg who arrive later find it gone. The planner fixes this with heater placement + "Reserved" boards |
| Last-minute RSVP | At 9 PM six people call. **Min-churn re-plan** fits them by moving at most one or two families (or asking the tent house for one more table). A naive full re-plan moves ~35 families, and can leave one or two families with no table at all (the app says so in its log). In the simulation every move costs the organiser a walk and the family some mood |

### Results (20 simulated nights, same arrivals for every setup)

| Per night (average) | Without a plan (self-seating) | Plan + naive re-plan | **Plan + min-churn** |
|---|---|---|---|
| Bujurg-minutes in the cold | 2,647 | 508 | **424** |
| Bujurg with 30+ cold minutes | 20.1 | 0.8 | **0** |
| Mausa ji arguments | 4.3 | 0.3 | **0** |
| Wheelchair stuck | 1.0 | 0 | **0** |
| People standing (person-minutes) | **12** | 246 | 69 |
| Families asked to move | 0 | 47 | **0** |

Run it yourself: `npm run compare`.

**The honest trade-off:** reserved boards hold some seats for families that are late or never come, so a few
more people stand for a while than with pure first-come seating (69 vs 12 person-minutes). In exchange, bujurg
spend about 80% less time in the cold, and there are no feuds and no stuck wheelchairs. Boards expire at
9:30 PM for ladkiwale and after the varmala for the baraat, and spare chairs are staged where overflow is likely,
to keep that cost small.

### Seat them yourself (interactive)

The plan is a starting point; you are the organiser.

- **Khaas mehmaan:** Fufa ji, Bua ji, Dada ji and Dadi ji, Nana ji and Nani ji, the two Mausa ji, Samdhi ji and Samdhan ji, and Dulhe ke Dada ji, each with a live status: not arrived (and which board), at the buffet, at Table 14 with 2 standing, and so on. A search box finds any family.
- **Pick, then place:** choose a family (from the list, or click any guest on the lawn). Every table gets a ring: green (good), yellow (fine), red (cold or a problem), grey (not possible). Hover a table for the reasons: how warm it will be, free seats, a Mausa ji too close, too far from the stage for izzat, DJ noise, Fufa ji getting angry if moved for nothing.
- **Adla-badli:** if a table is full, the game finds the smallest family that can swap places with yours, and says who before you click.
- **What a click does:** before the night, it moves the "Reserved" board (kept for every new night, with a button to undo all). A family walking in turns towards the new table. A seated family has to be fetched by the organiser, which costs time and mood. Fufa ji is happier at a table closer to the stage (or warmer without being further back), and angry (+35) if you move him for nothing.
- Rules still hold: a wheelchair never goes off the carpet, and a family never goes to a table without room.

### Two looks: Gulabi din and Genda raat

A toggle at the top switches the decoration without restarting the night (the clock, the plan and your
changes stay):

- **Gulabi din:** a palace-courtyard look in ivory and blush: marble floor, pink aisles with gold borders,
  candles, a mandap with a white-and-pink flower dome, guests in pastel lehengas, kurtas and nehru jackets.
- **Genda raat:** the classic UP marriage lawn at night: green lawn, red and maroon carpets, striped kanaat,
  marigold strings and mandap, a checkered dance floor, guests in jewel tones.

Guests are drawn from code as slim figures (faceless, braided hair, flared lehengas, safas for the baraat).
They walk with swinging arms and legs, sit down when they reach their chair, and bujurg stoop a little.

---

## How it works

```
engine/          TypeScript, no DOM. Runs in the browser and in Lambda.
  scenario.ts    synthetic card list (made-up names), lawn, tables, heater spots, feuds
  weather.ts     hourly weather (Open-Meteo or a fixture), wind chill
  thermal.ts     feels-like per spot: wind chill x draught exposure (edges, kanaat) + heater boost
  planner.ts     heuristic planner (greedy + local search, heaters and seats together) and min-churn re-plan
  sim.ts         the night, in 5-second ticks; rateTable / playerSeat for the player
  checker.ts     independent rule checker (does not use planner code)
solver/          Python, OR-Tools CP-SAT exact model (python3.12 zip Lambda, built by solver/Makefile)
lambdas/src/     Lambda handlers + shared pipeline code
infra/           SAM template + Step Functions definition
web/             Vite + Three.js 3D app (src/seating.ts: pick, rate and place families)
test/            engine tests (node:test)
scripts/         comparison and local pipeline runners
```

### Thermal model (a ranking model, not a physics simulation)
- **Wind chill:** the 2001 JAG/TI formula (Environment Canada / US NWS), defined for T ≤ 10 °C and wind ≥ 4.8 km/h. Above 10 °C we keep a draught penalty by taking the chill at 10 °C and adding back (T − 10). That extension is our assumption.
- **Draught exposure:** 0.35 in the middle of an open lawn, rising to 1 within 14 m of an open windward edge. A kanaat lets 30% of the wind through. The gate is always a gap.
- **Heater:** +7 °C at the heater, falling to 0 at 3.6 m (patio heater). Cylinders last 3.75–5.5 h, and swapping one takes 12 min.
- **Comfort lines (feels-like):** bujurg 11 °C, bachche 9 °C, adults 7 °C.

All of these are assumptions, written in `engine/thermal.ts` and `engine/sim.ts`, meant to be checked with a tent house.

### Planner
- **Heuristic (browser, ~100 ms):** choose heaters greedily for demand-weighted warmth, seat families greedily by priority (wheelchair, samdhi, Fufa ji, bujurg count), improve with moves and swaps. Then re-choose heaters for the seated demand and repeat (3 rounds).
- **CP-SAT (cloud):** one model for heater placement and seating together. Warmth is counted at two times (10:30 PM and 11:30 PM). It returns an optimality bound: on the demo wedding the bound shows the plan is within about 6% of the best possible under the model.
- **Robustness:** plans use expected head counts (pakka 97%, shayad 60%, mushkil not planned). They are then tested on many simulated nights with different arrivals, no-shows, extra people and gas failures.
- **Min-churn re-plan:** put the newcomers straight in, or move one or two families from a warm table to another table, including a spare table the tent house can set up. It picks the cheapest option. A seated family costs 60 to move, a family not yet arrived costs 2, and Fufa ji costs 400.

### AWS
```
Amplify (3D app)  ──>  HTTP API  ──>  api Lambda ──> DynamoDB (plans, weather cache)
                                         │
                                         └─> Step Functions (STANDARD)
                                               Prepare (Node: weather + heuristic + model data)
                                               Solve   (Python container: OR-Tools CP-SAT)   ── on failure: heuristic only
                                               Finalize (checker, Map items)
                                               SimulateNights  Map x 20 parallel: 10 nights x 3 setups per item
                                               Aggregate (pick the plan that wins in simulation) ──> DynamoDB
```
Without `VITE_API_URL`, the app plans and simulates fully in the browser.

A single solve is about 20 s on Lambda. Two hundred nights times three setups run in parallel in the Map state.

---

## Run it

```bash
npm install
npm run dev            # 3D app at http://localhost:5173
npm test               # engine tests + CP-SAT solver test (pip install ortools)
npm run compare        # 20 nights: no plan vs plan
npm run pipeline:local # the Step Functions flow, run locally with the real handlers
npm run fuzz           # 240 nights across seeds, heater budgets and kanaat setups; checks every invariant
```

### Deploy (no Docker needed; works from AWS CloudShell)
```bash
npm ci                 # esbuild is a dependency, SAM bundles the Node Lambdas with it
cd infra
sam build              # Node Lambdas via esbuild; the solver via solver/Makefile (Lambda wheels, no Docker)
sam deploy --guided    # region ap-south-1; note the ApiUrl output
```
Then in **AWS Amplify Hosting**, connect this repo (build spec: `amplify.yml`) and set the environment variable
`VITE_API_URL` to the `ApiUrl` output.

**No cold-start wait for visitors.** The site is static files on Amplify's CDN, so it never sleeps. The browser
plans and simulates on its own; the cloud run (Step Functions) starts in the background and its result appears
when ready, so a Lambda cold start (under a second for Node, a few seconds for the solver) never blocks the page.
The Map step runs 6 batches at a time, so a new account's Lambda concurrency limit leaves room for the API.

**Cost.** Everything is serverless and pay-per-use: no servers, no NAT gateway, no provisioned concurrency.
One cloud plan uses well under a hundred Step Functions transitions and about 30 Lambda calls. To remove it all:
`sam delete` and delete the Amplify app.

---

## Assumptions and data
- All guests and families are **synthetic** (fixed seed, a pool of common surnames). No real people.
- Weather comes from the Open-Meteo forecast for the venue city when the cloud API is on. Otherwise it is a fixture of typical December-night values for Bareilly, labelled as a fixture in the app.
- Late-night fog (*kohra*) in the 3D view is visual only.

## Credits
- [three.js](https://threejs.org) (MIT), [Google OR-Tools](https://developers.google.com/optimization) (Apache 2.0), [Open-Meteo](https://open-meteo.com) weather data (CC BY 4.0).
- All 3D models are built in code. No downloaded assets.

## AI tools used
- Claude (Anthropic): design discussion and code assistance.

## License
MIT
