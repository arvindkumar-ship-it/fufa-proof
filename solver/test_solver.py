"""Small hand-made instance: checks every hard rule and that bujurg get the warm table."""

from solver import solve


def tiny():
    # 3 tables in a row, 4 m apart; one heater spot that warms only table 0.
    return {
        "families": [
            {"id": 1, "need": 4, "wheelchair": False, "warmValue": 800},  # 2 bujurg
            {"id": 2, "need": 4, "wheelchair": False, "warmValue": 160},
            {"id": 3, "need": 5, "wheelchair": True, "warmValue": 200},   # wheelchair: 4 people + 1
            {"id": 4, "need": 3, "wheelchair": False, "warmValue": 120},  # feuds with 2
        ],
        "tables": [
            {"id": 0, "cap": 8, "accessible": False},
            {"id": 1, "cap": 8, "accessible": True},
            {"id": 2, "cap": 8, "accessible": False},
        ],
        "static": [[0, 0, 0]] * 4,
        "heaters": [0],
        "boost": [[60], [0], [0]],
        "needBoost": [20, 20, 20],
        "needBoostLate": [40, 40, 40],
        "heaterBudget": 1,
        "feuds": [[1, 3]],
        "closeTables": [[0, 0], [1, 1], [2, 2], [0, 1], [1, 0], [1, 2], [2, 1]],
        "hint": {"assign": {}, "heaters": []},
        "timeLimitSec": 5,
        "workers": 2,
    }


def test_rules_and_warmth():
    out = solve(tiny())
    a = {int(k): v for k, v in out["assign"].items()}
    assert out["status"] in ("OPTIMAL", "FEASIBLE")
    assert out["heaters"] == [0]
    assert a[1] == 0, "bujurg family should get the heated table"
    assert a[3] == 1, "wheelchair only at the accessible table"
    # feud: families 2 and 4 (indices 1 and 3) never at the same or adjacent tables
    if 2 in a and 4 in a:
        assert abs(a[2] - a[4]) > 1
    loads = {}
    need = {1: 4, 2: 4, 3: 5, 4: 3}
    for f, t in a.items():
        loads[t] = loads.get(t, 0) + need[f]
    assert all(v <= 8 for v in loads.values())


if __name__ == "__main__":
    test_rules_and_warmth()
    print("solver test ok")
