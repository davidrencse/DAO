"""Refinement tests: ``dao/temporal.py`` against the Lean 4 interval model.

``spec/lean/DaoVerify/Intervals.lean`` proves that the verified definitions of
``merge``, ``subtract`` and the containment check are correct. These tests
close the gap between those definitions and the Python that actually runs:

* Property tests check the *statements* of the Lean theorems directly against
  the Python implementation on thousands of seeded random inputs, including
  the edge cases that matter for opening hours (touching blocks, one-minute
  gaps, nested and duplicate intervals, closures that split a block).
* A differential test feeds the same inputs to the executable Lean oracle
  (``spec/lean/.lake/build/bin/oracle``) and requires identical answers. It is
  skipped when the oracle has not been built; CI always builds it.

Instants are whole minutes after a fixed UTC epoch, so integer arithmetic in
Lean corresponds exactly to datetime arithmetic in Python.
"""

import random
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from dao.temporal import merge, subtract

EPOCH = datetime(2026, 12, 12, tzinfo=timezone.utc)
ORACLE = Path(__file__).resolve().parents[1] / 'spec' / 'lean' / '.lake' / 'build' / 'bin' / 'oracle'
CASES = 2000


def at(minute):
    return EPOCH + timedelta(minutes=minute)


def minute(instant):
    return int((instant - EPOCH).total_seconds() // 60)


def to_pairs(intervals):
    return [(minute(a), minute(b)) for a, b in intervals]


def to_datetimes(pairs):
    return [(at(a), at(b)) for a, b in pairs]


def covered(pairs, x):
    return any(a <= x < b for a, b in pairs)


def contained(pairs, start, end):
    """The decision used by ``is_open`` and ``LibCal.availability``."""
    return any(a <= start and end <= b for a, b in to_pairs(merge(to_datetimes(pairs))))


def random_intervals(rng, count, span=48, max_length=12):
    """Well-formed intervals on a small grid, so collisions and touching
    endpoints are frequent rather than rare."""
    result = []
    for _ in range(count):
        start = rng.randrange(0, span)
        result.append((start, start + rng.randrange(0, max_length)))
    return result


@pytest.fixture
def rng():
    return random.Random(20261212)


def test_merge_preserves_coverage_and_is_separated(rng):
    """Lean: ``covers_merge`` and ``separated_merge``."""
    for _ in range(CASES):
        pairs = random_intervals(rng, rng.randrange(0, 7))
        merged = to_pairs(merge(to_datetimes(pairs)))
        for x in range(-2, 64):
            assert covered(merged, x) == covered(pairs, x), (pairs, merged, x)
        assert all(a <= b for a, b in merged), merged
        assert all(left[1] < right[0] for left, right in zip(merged, merged[1:])), merged


def test_containment_check_is_sound_and_complete(rng):
    """Lean: ``containedIn_iff`` — true iff every instant of [s, e) is open."""
    for _ in range(CASES):
        pairs = random_intervals(rng, rng.randrange(0, 6))
        start = rng.randrange(0, 56)
        end = start + rng.randrange(1, 16)
        pointwise = all(covered(pairs, x) for x in range(start, end))
        assert contained(pairs, start, end) == pointwise, (pairs, start, end)


def test_touching_blocks_admit_a_spanning_booking_but_a_gap_does_not():
    """The two cases the containment theorem exists for."""
    assert contained([(60, 120), (120, 180)], 90, 150)
    assert not contained([(60, 120), (121, 180)], 90, 150)


def test_subtract_removes_exactly_the_closed_instants(rng):
    """Lean: ``covers_subtract``. The service subtracts from merged hours."""
    for _ in range(CASES):
        hours = random_intervals(rng, rng.randrange(0, 5))
        closures = random_intervals(rng, rng.randrange(0, 4), max_length=8)
        opened = to_pairs(subtract(merge(to_datetimes(hours)), to_datetimes(closures)))
        for x in range(-2, 64):
            assert covered(opened, x) == (covered(hours, x) and not covered(closures, x)), (hours, closures, x)


def oracle_queries(rng):
    """Random queries in the oracle's line protocol, with Python's answers."""
    for _ in range(CASES):
        pairs = random_intervals(rng, rng.randrange(0, 6))
        flat = ' '.join(f'{a} {b}' for a, b in pairs)
        merged = to_pairs(merge(to_datetimes(pairs)))
        yield f'M {flat}', ' '.join(f'{a} {b}' for a, b in merged)

        closures = random_intervals(rng, rng.randrange(0, 4), max_length=8)
        opened = to_pairs(subtract(merge(to_datetimes(pairs)), to_datetimes(closures)))
        closed = ' '.join(f'{a} {b}' for a, b in closures)
        yield f'S {len(merged)} {" ".join(f"{a} {b}" for a, b in merged)} {closed}', ' '.join(f'{a} {b}' for a, b in opened)

        start = rng.randrange(0, 56)
        end = start + rng.randrange(1, 16)
        yield f'C {start} {end} {flat}', str(contained(pairs, start, end)).lower()


@pytest.mark.skipif(not ORACLE.exists(), reason='Lean oracle not built; run spec/lean/check.sh')
def test_python_matches_the_verified_lean_definitions(rng):
    """Differential test: identical outputs from Python and the Lean model."""
    queries, expected = zip(*oracle_queries(rng))
    result = subprocess.run([str(ORACLE)], input='\n'.join(queries) + '\n', capture_output=True, text=True, timeout=120, check=True)
    answers = result.stdout.splitlines()
    assert len(answers) == len(queries)
    for query, python, lean in zip(queries, expected, answers):
        assert python == lean, f'{query!r}: python={python!r} lean={lean!r}'
