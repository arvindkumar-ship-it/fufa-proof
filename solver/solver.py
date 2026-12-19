"""Fufa-Proof seating solver (Google OR-Tools CP-SAT).

One model decides both questions at once: where the K heaters go, and which
table each family gets.

Hard rules
  * every expected family gets at most one table (seating everyone is rewarded heavily)
  * table capacity (a wheelchair takes two places)
  * wheelchair families only at tables on a carpeted aisle
  * feuding families never at tables closer than 8 m (same table included)
  * at most K heaters

Objective (maximise)
  * 1000 per family seated
  * warmth: a family at a warm table earns its warm value (bujurg count heavily)
  * static terms per (family, table): izzat near the stage, side of the lawn, DJ noise

A table is "warm" only if the heaters chosen near it add enough degrees to lift
it over the bujurg comfort line (linear in the heater choices). There are two
times: 10:30 PM and 11:30 PM, each worth half the warm value.
"""

from __future__ import annotations

import json
import sys
import time

from ortools.sat.python import cp_model

SEAT_BONUS = 1000


def solve(inp: dict) -> dict:
    t0 = time.time()
    fams = inp["families"]
    tables = inp["tables"]
    F, T = len(fams), len(tables)
    H = len(inp["heaters"])
    m = cp_model.CpModel()

    x = [[m.NewBoolVar(f"x{f}_{t}") for t in range(T)] for f in range(F)]
    y = [m.NewBoolVar(f"h{h}") for h in range(H)]
    # Two warmth levels: over the comfort line at 10:30 PM, and still over it at
    # 11:30 PM (the night keeps getting colder after the baraat arrives).
    need_levels = [inp["needBoost"], inp.get("needBoostLate", inp["needBoost"])]
    L = len(need_levels)
    warm = [[m.NewBoolVar(f"w{l}_{t}") for t in range(T)] for l in range(L)]
    xw = [[[m.NewBoolVar(f"xw{l}_{f}_{t}") for t in range(T)] for f in range(F)] for l in range(L)]

    for f in range(F):
        m.Add(sum(x[f]) <= 1)
        for t in range(T):
            if fams[f]["wheelchair"] and not tables[t]["accessible"]:
                m.Add(x[f][t] == 0)
            # xw = x AND warm (only the upper bounds are needed when maximising).
            for l in range(L):
                m.AddImplication(xw[l][f][t], x[f][t])
                m.AddImplication(xw[l][f][t], warm[l][t])

    for t in range(T):
        m.Add(sum(fams[f]["need"] * x[f][t] for f in range(F)) <= tables[t]["cap"])
        for l in range(L):
            need = need_levels[l][t]
            if need > 0:
                m.Add(sum(inp["boost"][t][h] * y[h] for h in range(H)) >= need * warm[l][t])

    m.Add(sum(y) <= inp["heaterBudget"])

    for a, b in inp["feuds"]:
        for t1, t2 in inp["closeTables"]:
            m.Add(x[a][t1] + x[b][t2] <= 1)

    m.Maximize(
        sum(SEAT_BONUS * x[f][t] + inp["static"][f][t] * x[f][t] for f in range(F) for t in range(T))
        + sum((fams[f]["warmValue"] // L) * xw[l][f][t] for l in range(L) for f in range(F) for t in range(T))
    )

    # Warm start from the browser heuristic's plan.
    hint = inp.get("hint") or {}
    tid_index = {tb["id"]: i for i, tb in enumerate(tables)}
    hinted = {int(k): v for k, v in (hint.get("assign") or {}).items()}
    for f in range(F):
        ht = hinted.get(fams[f]["id"])
        for t in range(T):
            m.AddHint(x[f][t], 1 if ht is not None and tid_index.get(ht) == t else 0)
    hs = set(hint.get("heaters") or [])
    for h in range(H):
        m.AddHint(y[h], 1 if inp["heaters"][h] in hs else 0)
    # Complete the hint (warm tables and warm seats), so CP-SAT can use it as a whole solution.
    hinted_heat = [h for h in range(H) if inp["heaters"][h] in hs]
    for l in range(L):
        for t in range(T):
            w = sum(inp["boost"][t][h] for h in hinted_heat) >= need_levels[l][t]
            m.AddHint(warm[l][t], 1 if w else 0)
            for f in range(F):
                ht = hinted.get(fams[f]["id"])
                m.AddHint(xw[l][f][t], 1 if (w and ht is not None and tid_index.get(ht) == t) else 0)

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = float(inp.get("timeLimitSec", 20))
    solver.parameters.num_workers = int(inp.get("workers", 8))
    solver.parameters.random_seed = 42
    status = solver.Solve(m)
    name = solver.StatusName(status)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return {"status": name, "assign": {}, "heaters": [], "objective": 0, "bound": 0, "wallMs": int((time.time() - t0) * 1000)}

    assign = {}
    for f in range(F):
        for t in range(T):
            if solver.Value(x[f][t]):
                assign[str(fams[f]["id"])] = tables[t]["id"]
    heaters = [inp["heaters"][h] for h in range(H) if solver.Value(y[h])]
    return {
        "status": name,
        "assign": assign,
        "heaters": heaters,
        "objective": solver.ObjectiveValue(),
        "bound": solver.BestObjectiveBound(),
        "wallMs": int((time.time() - t0) * 1000),
    }


if __name__ == "__main__":
    data = json.load(open(sys.argv[1])) if len(sys.argv) > 1 else json.load(sys.stdin)
    print(json.dumps(solve(data)))
