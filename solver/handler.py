"""Lambda entry point for the CP-SAT solver (python3.12 zip function)."""

from solver import solve


def handler(event, _context):
    out = solve(event["solverInput"])
    return {**event, "solverOutput": out, "solverInput": None}
